import env from '../../../config/env.js';
import ApiError from '../../../utils/ApiError.js';
import { assertProviderShape } from '../provider.contract.js';
import mockProvider from './mock.provider.js';
import razorpayProvider from './razorpay.provider.js';
import cashfreeProvider from './cashfree.provider.js';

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
 * ---------------------------------------------------------------------------
 * ON `razorpay.provider.js`
 * ---------------------------------------------------------------------------
 * This directory used to say there was deliberately no half-written Razorpay
 * module in it, because an unfinished integration that looks finished is how a
 * system ends up confirming orders nobody paid for.
 *
 * That principle has not been abandoned — it has been given teeth. The adapter
 * now exists and is complete, but it has never exchanged a byte with Razorpay,
 * and `config/productionSafety.js` REFUSES TO BOOT production on it until
 * `PROVIDER_SANDBOX_VERIFIED` contains `payment`. A human sets that after
 * watching the adapter work against the sandbox.
 *
 * So the danger the old comment described — a module that looks finished being
 * pointed at a live key — is now a boot failure rather than a convention.
 */

const REGISTRY = new Map(
  [mockProvider, razorpayProvider, cashfreeProvider].map((provider) => [
    provider.name,
    assertProviderShape(provider),
  ]),
);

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
