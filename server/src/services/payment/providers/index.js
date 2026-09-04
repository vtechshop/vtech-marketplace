import env from '../../../config/env.js';
import ApiError from '../../../utils/ApiError.js';
import { assertProviderShape } from '../provider.contract.js';
import mockProvider from './mock.provider.js';

/**
 * The provider registry.
 *
 * One place decides which gateway is in play, and it decides from the
 * environment — never from a request. A client that could name its own provider
 * could name one whose `verifyPayment` always says yes.
 *
 * ADDING A REAL GATEWAY
 * ---------------------
 *   1. Write `providers/<name>.provider.js` implementing provider.contract.js.
 *   2. Register it in the map below.
 *   3. Set PAYMENT_PROVIDER=<name> plus that gateway's credentials in the
 *      environment, and add them to config/env.js.
 *
 * No business logic changes. That is the point of the abstraction.
 *
 * There is deliberately no half-written Razorpay or Stripe module in this
 * directory. An unfinished integration that looks finished is how a system ends
 * up confirming orders nobody paid for; when a real gateway is contracted, it
 * gets written against real credentials and real sandbox responses.
 */

const REGISTRY = new Map([[mockProvider.name, assertProviderShape(mockProvider)]]);

/** Provider names this build can actually talk to. */
export function availableProviders() {
  return [...REGISTRY.keys()];
}

/**
 * Resolve the configured provider.
 *
 * The mock is refused in production even if someone sets the variable, because
 * the failure mode — orders confirming against signatures this process signed
 * itself — is silent and financial.
 */
export function getProvider(name = env.PAYMENT_PROVIDER) {
  const provider = REGISTRY.get(name);

  if (!provider) {
    throw ApiError.internal(
      `Payment provider "${name}" is not registered. Available: ${availableProviders().join(', ') || 'none'}.`,
    );
  }

  if (env.isProduction && provider.name === 'mock') {
    throw ApiError.internal(
      'The mock payment provider cannot be used in production. Configure a real PAYMENT_PROVIDER.',
    );
  }

  return provider;
}

export default { getProvider, availableProviders };
