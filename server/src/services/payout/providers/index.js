import env from '../../../config/env.js';
import ApiError from '../../../utils/ApiError.js';
import { assertProviderShape } from '../provider.contract.js';
import mockPayoutProvider from './mock.provider.js';
import razorpayxProvider from './razorpayx.provider.js';

/**
 * The payout provider registry.
 *
 * One place decides which rail moves money, and it decides from the
 * ENVIRONMENT — never from a request, a setting, or a database row. A payout
 * provider named by anything an administrator can edit would mean an account
 * compromise could point payouts at a provider whose `transfer()` always says
 * SUCCEEDED. That is why the fee rate lives in `PlatformSetting` and this does
 * not: policy is configurable, rails are infrastructure.
 *
 * ADDING A REAL RAIL
 * ------------------
 *   1. Write `providers/<name>.provider.js` against provider.contract.js.
 *   2. Register it in the map below.
 *   3. Set PAYOUT_PROVIDER=<name> plus that rail's credentials in the
 *      environment, and declare them in config/env.js.
 *
 * No business logic changes.
 *
 * ---------------------------------------------------------------------------
 * ON `razorpayx.provider.js`
 * ---------------------------------------------------------------------------
 * This directory used to say there was deliberately no half-written rail
 * sitting here, because an unfinished payout integration that LOOKS finished is
 * how a marketplace tells thirty sellers they were paid and sends nothing.
 *
 * That is still true, so the principle was given teeth rather than dropped. The
 * RazorpayX adapter is complete but has never exchanged a byte with the rail,
 * and `config/productionSafety.js` REFUSES TO BOOT production on it until
 * `PROVIDER_SANDBOX_VERIFIED` contains `payout`.
 *
 * Of the three rails this applies to, this is the one where it matters most.
 * An unverified payment adapter fails visibly — nobody can check out. An
 * unverified payout adapter can fail while claiming success, and the people who
 * would notice are the sellers waiting for money.
 */

const REGISTRY = new Map(
  [mockPayoutProvider, razorpayxProvider].map((provider) => [
    provider.name,
    assertProviderShape(provider),
  ]),
);

export function availablePayoutProviders() {
  return [...REGISTRY.keys()];
}

/**
 * Resolve the configured rail.
 *
 * THE MOCK IS REFUSED IN PRODUCTION, unconditionally.
 *
 * This is the single hardest guard in Phase K, and it is deliberately not
 * overridable — no `ALLOW_MOCK_PAYOUTS` escape hatch, because that flag would
 * eventually be set. Payments have the same rule for the same reason, but the
 * consequence here is worse: a mock payment fails to take money in, while a
 * mock payout claims to have sent money out. The first is noticed within
 * minutes by a customer; the second is noticed weeks later by a seller who
 * never received anything, after our records have said PAID the whole time.
 *
 * Throwing here means production without a configured rail cannot pay anybody
 * — which is correct. A payout system that is not wired up should refuse to
 * operate, loudly, rather than pretend.
 */
export function getPayoutProvider(name = env.PAYOUT_PROVIDER) {
  const provider = REGISTRY.get(name);

  if (!provider) {
    throw ApiError.serviceUnavailable(
      `Payout provider "${name}" is not registered. Available: ${availablePayoutProviders().join(', ') || 'none'}.`,
    );
  }

  if (env.isProduction && provider.name === 'mock') {
    throw ApiError.serviceUnavailable(
      'The mock payout provider cannot be used in production. Configure a real PAYOUT_PROVIDER ' +
        'before any payout is attempted.',
    );
  }

  return provider;
}

/**
 * Can this deployment actually pay anybody?
 *
 * Used by the admin console and the health surface so an operator learns that
 * payouts are unconfigured from a dashboard, rather than from the first seller
 * who tries to request one.
 */
export function payoutsConfigured() {
  try {
    getPayoutProvider();
    return true;
  } catch {
    return false;
  }
}

export default { getPayoutProvider, availablePayoutProviders, payoutsConfigured };
