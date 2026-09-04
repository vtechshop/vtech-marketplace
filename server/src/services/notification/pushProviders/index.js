import env from '../../../config/env.js';
import logger from '../../../config/logger.js';
import { assertPushProvider } from '../push.contract.js';
import mockPushProvider from './mock.provider.js';
import expoPushProvider from './expo.provider.js';

/**
 * ==========================================================================
 *  PUSH PROVIDER REGISTRY  (Phase P C6)
 * ==========================================================================
 *
 * One place that decides which transport carries a push, and the one place
 * that refuses the mock in production.
 *
 * Deliberately the same shape as `notification/providers/index.js` for email:
 * a registry, a name from the environment, and a mock that cannot ship.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS RETURNS null RATHER THAN THROWING
 * ---------------------------------------------------------------------------
 * The same reasoning as email, and it is the important design decision here.
 *
 * A deployment with no push provider must still take orders. Push is an
 * ENHANCEMENT: the in-app notification is always created and always readable,
 * and email goes out if it is configured. So an unconfigured push transport
 * marks its deliveries SKIPPED and the business operation is untouched.
 *
 * Payouts throw, because money must not move on a stand-in. A missing
 * notification transport must never be able to fail an order.
 */

const REGISTRY = new Map([
  [mockPushProvider.name, mockPushProvider],
  [expoPushProvider.name, expoPushProvider],
]);

/**
 * Can this deployment actually deliver a push?
 *
 * Separate from `getPushProvider` because the answer changes what the system
 * should DO rather than being an error — a delivery is recorded as SKIPPED,
 * honestly, rather than pretended.
 */
export function pushConfigured() {
  if (env.isProduction && env.PUSH_PROVIDER === 'mock') return false;
  if (!REGISTRY.has(env.PUSH_PROVIDER)) return false;

  // A real provider that has no credential cannot deliver. Saying so here is
  // what keeps `SKIPPED` honest instead of producing a run of failures.
  if (env.PUSH_PROVIDER !== 'mock' && !env.PUSH_PROVIDER_SECRET) return false;

  return true;
}

/**
 * Resolve the configured transport.
 *
 * THE MOCK IS REFUSED IN PRODUCTION, unconditionally and with no override.
 */
export function getPushProvider(name = env.PUSH_PROVIDER) {
  if (env.isProduction && name === 'mock') {
    logger.error(
      'The mock push provider cannot be used in production. Push delivery is disabled ' +
        'until a real PUSH_PROVIDER is configured. Notifications remain available in-app.',
    );
    return null;
  }

  const provider = REGISTRY.get(name);

  if (!provider) {
    logger.error('Unknown PUSH_PROVIDER; push delivery is disabled', { requested: name });
    return null;
  }

  if (name !== 'mock' && !env.PUSH_PROVIDER_SECRET) {
    logger.error(
      'PUSH_PROVIDER_SECRET is not set. Push delivery is disabled until it is configured.',
    );
    return null;
  }

  return assertPushProvider(provider);
}

export function availablePushProviders() {
  return [...REGISTRY.keys()];
}

export default { getPushProvider, pushConfigured, availablePushProviders };
