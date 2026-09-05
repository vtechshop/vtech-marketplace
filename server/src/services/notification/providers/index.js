import env from '../../../config/env.js';
import logger from '../../../config/logger.js';
import { assertProviderShape } from '../provider.contract.js';
import mockEmailProvider from './mock.provider.js';
import resendProvider from './resend.provider.js';

/**
 * The email provider registry.
 *
 * One place decides which transport carries email, and it decides from the
 * ENVIRONMENT — never from a request and never from `PlatformSetting`. An email
 * provider named by anything an administrator can edit would let a compromised
 * console redirect every notification through a transport of the attacker's
 * choosing, complete with our sender identity (L18).
 *
 * ADDING A REAL TRANSPORT
 * -----------------------
 *   1. Write `providers/<name>.provider.js` against provider.contract.js.
 *   2. Register it in the map below.
 *   3. Set EMAIL_PROVIDER=<name> plus its credentials in the environment, and
 *      declare them in config/env.js.
 *
 * No business logic changes.
 *
 * ---------------------------------------------------------------------------
 * ON `resend.provider.js`
 * ---------------------------------------------------------------------------
 * This directory used to say there was deliberately no half-written transport
 * in it, because an unfinished integration that looks finished is how a
 * platform stops telling anybody anything and nobody notices for a week.
 *
 * The principle stands; it has been given teeth instead of a comment. The
 * Resend adapter is complete but has never exchanged a byte with Resend, and
 * `config/productionSafety.js` REFUSES TO BOOT production on it until
 * `PROVIDER_SANDBOX_VERIFIED` contains `email`.
 */

const REGISTRY = new Map(
  [mockEmailProvider, resendProvider].map((provider) => [
    provider.name,
    assertProviderShape(provider),
  ]),
);

export function availableEmailProviders() {
  return [...REGISTRY.keys()];
}

/**
 * Is email configured at all?
 *
 * Separate from `getEmailProvider` because the answer changes what the system
 * should DO rather than being an error: an unconfigured deployment still
 * creates notifications and still shows them in-app, it just marks email
 * deliveries as skipped rather than pretending (L60).
 */
export function emailConfigured() {
  if (!env.EMAIL_FROM) return false;
  if (env.isProduction && env.EMAIL_PROVIDER === 'mock') return false;
  return REGISTRY.has(env.EMAIL_PROVIDER);
}

/**
 * Resolve the configured transport.
 *
 * THE MOCK IS REFUSED IN PRODUCTION, unconditionally and with no override.
 *
 * Returns `null` rather than throwing when email is not configured. That is the
 * important difference from the payout registry: a payout with no rail must
 * refuse loudly because money is involved, whereas a notification with no
 * transport should still exist in-app and record honestly that email did not go
 * out. Throwing here would turn a missing SMTP setting into a broken order
 * flow, which is exactly the coupling this phase exists to prevent.
 */
export function getEmailProvider(name = env.EMAIL_PROVIDER) {
  if (env.isProduction && name === 'mock') {
    // Loud, once per call, because a production deployment reaching this line
    // is one that believes it is sending email and is not.
    logger.error(
      'The mock email provider cannot be used in production. Email delivery is disabled ' +
        'until a real EMAIL_PROVIDER is configured. Notifications remain available in-app.',
    );
    return null;
  }

  if (!env.EMAIL_FROM) {
    logger.warn('EMAIL_FROM is not configured — email delivery is disabled.');
    return null;
  }

  const provider = REGISTRY.get(name);

  if (!provider) {
    logger.error('Email provider is not registered', {
      requested: name,
      available: availableEmailProviders(),
    });
    return null;
  }

  return provider;
}

export default { getEmailProvider, availableEmailProviders, emailConfigured };
