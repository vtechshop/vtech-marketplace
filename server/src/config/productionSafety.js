/**
 * ==========================================================================
 *  PRODUCTION CONFIGURATION SAFETY (Phase N1)
 * ==========================================================================
 *
 * `env.js` proves that every variable is PRESENT and well-TYPED. It cannot
 * prove that a value is APPROPRIATE for the environment it landed in, because
 * every one of these is individually valid:
 *
 *   CORS_ORIGINS=http://localhost:5173     valid URL list
 *   COOKIE_SECURE=false                    valid boolean
 *   RATE_LIMIT_MAX=100000                  valid positive integer
 *   JWT_ACCESS_SECRET=<same as refresh>    valid 32+ character string
 *
 * Each is also the DEFAULT, or the value a developer's `.env` already holds.
 * That is the failure this module exists for: a development default silently
 * becoming a production default. Nothing throws, nothing looks wrong in the
 * logs, and the platform runs for months with its refresh cookie travelling
 * over plain HTTP.
 *
 * ---------------------------------------------------------------------------
 * FATAL VERSUS WARNING — the line, and why it is drawn there
 * ---------------------------------------------------------------------------
 * FATAL means the process refuses to boot. That is the right answer only when
 * the misconfiguration is SILENTLY INSECURE: nothing downstream will ever
 * notice, so boot is the last chance to notice for it.
 *
 * WARNING means the deployment is incomplete but the failure is already
 * fail-closed somewhere it matters. A mock payout provider refuses at the
 * moment money would move (payout/providers/index.js); a missing
 * ADS_PLACEMENT_SECRET throws when a placement is signed. Making those fatal
 * would take the ENTIRE platform offline — browsing, vendor console, admin —
 * because one peripheral rail is unconfigured. A storefront that cannot pay
 * affiliates is a degraded platform; a storefront that will not boot is an
 * outage. The degraded one is the correct trade.
 *
 * ---------------------------------------------------------------------------
 * NO VALUE IS EVER PRINTED
 * ---------------------------------------------------------------------------
 * Every message names the VARIABLE and states the RULE. It never echoes what
 * was found. A boot log is one of the most widely-read artefacts a deployment
 * produces — it goes to Render's dashboard, to a log drain, and into support
 * tickets pasted by whoever is debugging. A "helpfully" verbose validator that
 * prints `MONGODB_URI=mongodb+srv://user:hunter2@...` to explain what it did
 * not like has published the credential to all of them.
 */

/** A production deployment must not be reachable from a development origin. */
const LOCAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)$/i;

/**
 * Ceilings that keep TEST configuration from becoming a PRODUCTION bypass.
 *
 * `tests/setup.js` sets `RATE_LIMIT_MAX=100000` so that a suite issuing
 * thousands of requests in one process is not throttled by its own protection.
 * That override is an environment variable like any other, which means the same
 * value can be copied into a production dashboard — by someone reproducing a
 * bug, or by a `.env` pasted wholesale — and rate limiting is then off without
 * a single log line saying so.
 *
 * The ceiling closes that: a test-scale limit in production is a boot failure.
 * The numbers are well above any legitimate operating value (300 and 20 are the
 * defaults) and far below the test override, so the check constrains nothing
 * real while making the test value unusable.
 */
const PRODUCTION_RATE_LIMIT_CEILING = 5_000;
const PRODUCTION_AUTH_RATE_LIMIT_CEILING = 200;

/**
 * Evaluate a configuration against the rules for its environment.
 *
 * PURE: takes a config object, returns findings. It reads no `process.env`,
 * touches no globals and throws nothing, which is what makes every rule below
 * testable without mutating the environment of the test process itself.
 *
 * @param {object} config  the frozen object `env.js` assembles
 * @returns {{ fatal: string[], warnings: string[] }}
 */
export function inspectConfiguration(config) {
  const fatal = [];
  const warnings = [];

  const production = config.NODE_ENV === 'production';

  // --- Rules that hold in EVERY environment --------------------------------

  /**
   * Two secrets that are one secret.
   *
   * The split exists so a leaked access secret cannot mint refresh tokens. Set
   * them to the same string and that property is gone, while every test still
   * passes: tokens sign and verify perfectly. The only observable difference is
   * the one that matters during an incident.
   */
  if (config.JWT_ACCESS_SECRET === config.JWT_REFRESH_SECRET) {
    fatal.push(
      'JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different values. ' +
        'Sharing one secret means a leaked access token secret can also mint refresh tokens.',
    );
  }

  /**
   * `SameSite=None` without `Secure` is rejected by every current browser, so
   * the refresh cookie is simply never stored. The symptom is "users are logged
   * out on every reload" — which gets debugged for a day before anyone looks at
   * the cookie attributes.
   */
  if (config.COOKIE_SAME_SITE === 'none' && !config.COOKIE_SECURE) {
    fatal.push(
      'COOKIE_SAME_SITE=none requires COOKIE_SECURE=true. ' +
        'Browsers silently discard a SameSite=None cookie that is not Secure.',
    );
  }

  if (!production) return { fatal, warnings };

  // --- Production-only rules ------------------------------------------------

  /**
   * CORS.
   *
   * `CORS_ORIGINS` defaults to `http://localhost:5173`. Deploy without setting
   * it and production trusts a development origin — with `credentials: true`,
   * so anything running on that origin can drive the API as the signed-in user.
   */
  const origins = config.CORS_ORIGINS ?? [];

  if (origins.length === 0) {
    fatal.push('CORS_ORIGINS must list at least one production origin.');
  }

  for (const origin of origins) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      fatal.push('CORS_ORIGINS contains an entry that is not a valid absolute origin.');
      continue;
    }

    if (LOCAL_HOST_PATTERN.test(parsed.hostname)) {
      fatal.push(
        'CORS_ORIGINS contains a loopback/development origin, which is the default value. ' +
          'Set it to the deployed frontend origin.',
      );
    } else if (parsed.protocol !== 'https:') {
      fatal.push(
        'CORS_ORIGINS contains a non-HTTPS origin. ' +
          'Credentialed cross-site requests must not travel over plain HTTP.',
      );
    }
  }

  /**
   * Cookies.
   *
   * The refresh token is the long-lived credential — 30 days by default. A
   * cookie without `Secure` is sent over any plain-HTTP request to the domain,
   * including one an attacker induces.
   */
  if (!config.COOKIE_SECURE) {
    fatal.push(
      'COOKIE_SECURE must be true in production. ' +
        'The refresh token is a 30-day credential and must never travel unencrypted.',
    );
  }

  /**
   * Database.
   *
   * A production process pointed at a loopback mongod is either talking to
   * nothing or, worse, to a throwaway container whose data disappears on the
   * next deploy — with orders in it.
   */
  if (isLoopbackMongoUri(config.MONGODB_URI)) {
    fatal.push('MONGODB_URI points at a local database. Production must use the managed cluster.');
  }

  /**
   * Rate limiting. See PRODUCTION_RATE_LIMIT_CEILING above.
   */
  if (config.RATE_LIMIT_MAX > PRODUCTION_RATE_LIMIT_CEILING) {
    fatal.push(
      `RATE_LIMIT_MAX exceeds the production ceiling of ${PRODUCTION_RATE_LIMIT_CEILING}. ` +
        'A test-scale limit in production is rate limiting switched off.',
    );
  }

  if (config.SEARCH_RATE_LIMIT_MAX > PRODUCTION_RATE_LIMIT_CEILING) {
    fatal.push(
      `SEARCH_RATE_LIMIT_MAX exceeds the production ceiling of ${PRODUCTION_RATE_LIMIT_CEILING}. ` +
        'The public search surface would no longer have a burst ceiling.',
    );
  }

  if (config.AUTH_RATE_LIMIT_MAX > PRODUCTION_AUTH_RATE_LIMIT_CEILING) {
    fatal.push(
      `AUTH_RATE_LIMIT_MAX exceeds the production ceiling of ${PRODUCTION_AUTH_RATE_LIMIT_CEILING}. ` +
        'The credential endpoints would no longer resist password spraying.',
    );
  }

  /**
   * A real payment gateway with no callback secret.
   *
   * This one is fatal rather than deferred, because there is no safe moment
   * later to catch it. A live gateway posts unauthenticated callbacks to
   * `/payments/webhook/:provider`, and without a shared secret there is nothing
   * to distinguish the gateway's "payment succeeded" from anyone else's. Orders
   * would be marked paid by whoever sends the request.
   */
  if (config.PAYMENT_PROVIDER !== 'mock' && !config.PAYMENT_WEBHOOK_SECRET) {
    fatal.push(
      'PAYMENT_WEBHOOK_SECRET is required when PAYMENT_PROVIDER is a live gateway. ' +
        'Without it, gateway callbacks cannot be authenticated and any caller could mark an order paid.',
    );
  }

  // --- Warnings: incomplete, but already fail-closed at the point of use ----

  if (config.PAYMENT_PROVIDER === 'mock') {
    warnings.push(
      'PAYMENT_PROVIDER is "mock". Payments will be REFUSED in production ' +
        '(src/services/payment/providers/index.js). No money can be taken until a real gateway is configured.',
    );
  }

  if (config.PAYOUT_PROVIDER === 'mock') {
    warnings.push(
      'PAYOUT_PROVIDER is "mock". Payouts will be REFUSED in production ' +
        '(src/services/payout/providers/index.js). Sellers and affiliates cannot be paid.',
    );
  }

  if (!config.PAYOUT_FINGERPRINT_SECRET) {
    warnings.push(
      'PAYOUT_FINGERPRINT_SECRET is not set. Registering a payout destination will be refused, ' +
        'because a destination fingerprint that does not survive a restart cannot detect a shared bank account.',
    );
  }

  if (!config.ADS_PLACEMENT_SECRET) {
    warnings.push(
      'ADS_PLACEMENT_SECRET is not set. Sponsored placements will fail to sign, ' +
        'because an unsigned placement token lets anyone report clicks against a competitor budget.',
    );
  }

  if (config.PUSH_PROVIDER === 'mock') {
    warnings.push(
      'PUSH_PROVIDER is "mock". Push delivery is REFUSED in production ' +
        '(services/notification/pushProviders). Notifications remain available in-app.',
    );
  } else if (!config.PUSH_PROVIDER_SECRET) {
    warnings.push(
      'PUSH_PROVIDER names a real service but PUSH_PROVIDER_SECRET is not set. ' +
        'Push deliveries will be recorded as SKIPPED rather than attempted.',
    );
  }

  if (config.EMAIL_PROVIDER === 'mock' || !config.EMAIL_FROM) {
    warnings.push(
      'Email is not configured (EMAIL_PROVIDER and/or EMAIL_FROM). ' +
        'Notifications will still be created and shown in-app; email deliveries are recorded as SKIPPED, never as sent.',
    );
  }

  return { fatal, warnings };
}

/**
 * Is this URI pointing at a database on this machine?
 *
 * Parsed rather than substring-matched. `mongodb+srv://u:p@localhost-cluster...`
 * contains "localhost" and is a perfectly good remote cluster; a naive
 * `includes('localhost')` would refuse to boot on it.
 */
function isLoopbackMongoUri(uri) {
  if (typeof uri !== 'string') return false;

  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//i, '');
  // Strip credentials, which may themselves contain '@' when URL-encoded badly.
  const afterCredentials = withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1);
  const hostSection = afterCredentials.split(/[/?]/)[0];

  return hostSection
    .split(',')
    .map((host) => host.split(':')[0].trim())
    .some((host) => LOCAL_HOST_PATTERN.test(host));
}

/**
 * Apply the findings: log every warning, and refuse to boot on anything fatal.
 *
 * Kept separate from `inspectConfiguration` so the rules can be tested without
 * a test being able to take the process down with them.
 *
 * @param {object} config
 * @param {{ onFatal?: (message: string) => never, log?: object }} [hooks]
 */
export function enforceProductionSafety(config, hooks = {}) {
  const { fatal, warnings } = inspectConfiguration(config);

  const write = hooks.log ?? console;

  for (const warning of warnings) {
    write.warn?.(`[config] ${warning}`);
  }

  if (fatal.length === 0) return { fatal, warnings };

  const report = fatal.map((issue) => `  - ${issue}`).join('\n');
  const message = `\nUnsafe production configuration:\n${report}\n`;

  if (hooks.onFatal) return hooks.onFatal(message);

  write.error?.(message);
  process.exit(1);
  // Unreachable; present so the function has one shape for every caller.
  return { fatal, warnings };
}

export const PRODUCTION_CEILINGS = Object.freeze({
  RATE_LIMIT_MAX: PRODUCTION_RATE_LIMIT_CEILING,
  AUTH_RATE_LIMIT_MAX: PRODUCTION_AUTH_RATE_LIMIT_CEILING,
});

export default inspectConfiguration;
