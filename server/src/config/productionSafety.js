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
// Every request counts against this one, successful or not, so it is sized for
// real humans asking for a reset link rather than for a busy login page.
const PRODUCTION_PASSWORD_RESET_CEILING = 50;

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

  /**
   * The AI reviewer, chosen without its key.
   *
   * Every environment: `gemini` with no key cannot review anything, and every
   * submitted product would sit in the queue failing. Refused at boot instead.
   */
  if (config.AI_REVIEW_PROVIDER === 'gemini' && !config.GEMINI_API_KEY) {
    fatal.push(
      'AI_REVIEW_PROVIDER=gemini requires GEMINI_API_KEY. ' +
        'Without it every queued product review would fail; set the key or use AI_REVIEW_PROVIDER=off.',
    );
  }

  /**
   * Image review (Phase 3), switched on without what it needs.
   *
   * Every environment: images are fetched from Cloudinary by delivery URL,
   * which needs the cloud name — without it every image would be "not
   * checked" and nobody would know why. Signed delivery URLs need the API
   * secret to sign with.
   */
  if (config.AI_REVIEW_IMAGES === 'on' && config.AI_REVIEW_PROVIDER !== 'off') {
    if (!config.CLOUDINARY_CLOUD_NAME) {
      fatal.push(
        'AI_REVIEW_IMAGES=on requires CLOUDINARY_CLOUD_NAME. ' +
          'Product images are fetched from Cloudinary; set it or use AI_REVIEW_IMAGES=off.',
      );
    }
    if (config.AI_REVIEW_IMAGE_SIGNED_URLS === true && !(config.CLOUDINARY_API_KEY && config.CLOUDINARY_API_SECRET)) {
      fatal.push(
        'AI_REVIEW_IMAGE_SIGNED_URLS=true requires CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET to sign with.',
      );
    }
  }

  /**
   * Auto-approval allowed where it can never apply. Not unsafe — nothing is
   * approved — but it looks switched on and is not, so it is said at boot.
   */
  if (config.AI_AUTO_APPROVE_ALLOWED === true && !(config.AI_REVIEW_PROVIDER === 'gemini' && config.AI_REVIEW_IMAGES === 'on')) {
    warnings.push(
      'AI_AUTO_APPROVE_ALLOWED=true has no effect unless AI_REVIEW_PROVIDER=gemini and AI_REVIEW_IMAGES=on: ' +
        'only a Gemini review with every image checked can auto-approve.',
    );
  }

  /** "Ask AI" on Gemini without the key could answer nobody. Refused at boot. */
  if (config.AI_ASSISTANT_PROVIDER === 'gemini' && !config.GEMINI_API_KEY) {
    fatal.push(
      'AI_ASSISTANT_PROVIDER=gemini requires GEMINI_API_KEY. ' +
        'Without it every question would fail; set the key or use AI_ASSISTANT_PROVIDER=off.',
    );
  }

  if (!production) return { fatal, warnings };

  /**
   * In production, images go only to the real reviewer. `AI_REVIEW_IMAGES=on`
   * with reviews off would look switched on and do nothing.
   */
  if (config.AI_REVIEW_IMAGES === 'on' && config.AI_REVIEW_PROVIDER !== 'gemini') {
    fatal.push(
      'AI_REVIEW_IMAGES=on requires AI_REVIEW_PROVIDER=gemini in production. ' +
        'Set the provider, or use AI_REVIEW_IMAGES=off.',
    );
  }

  /**
   * The mock reviewer is a development and test stand-in: its recommendations
   * describe nothing about a real listing. Administrators would be shown advice
   * that means nothing.
   */
  if (config.AI_REVIEW_PROVIDER === 'mock') {
    fatal.push(
      'AI_REVIEW_PROVIDER=mock is not allowed in production. ' +
        'Its recommendations are placeholders; use AI_REVIEW_PROVIDER=off or a real reviewer.',
    );
  }

  /** The mock assistant's answers are placeholders, not help. Never in front of a shopper. */
  if (config.AI_ASSISTANT_PROVIDER === 'mock') {
    fatal.push(
      'AI_ASSISTANT_PROVIDER=mock is not allowed in production. ' +
        'Its answers are placeholders; use AI_ASSISTANT_PROVIDER=off or gemini.',
    );
  }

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
   * The password reset ceiling is far lower than the auth one because the
   * endpoint it guards answers 200 to everything and counts every request.
   * A test-scale value here is an open relay pointed at other people's inboxes.
   *
   * `undefined` passes, as it does for every optional value above: a deployment
   * that never sets it gets the schema default of 5, which is already under
   * this ceiling.
   */
  if (config.PASSWORD_RESET_RATE_LIMIT_MAX > PRODUCTION_PASSWORD_RESET_CEILING) {
    fatal.push(
      `PASSWORD_RESET_RATE_LIMIT_MAX exceeds the production ceiling of ${PRODUCTION_PASSWORD_RESET_CEILING}. ` +
        'Password reset would be an unmetered way to send mail to any address.',
    );
  }

  /**
   * Observability: the in-memory telemetry provider (Phase 7).
   *
   * Fatal, and for the same reason `RATE_LIMIT_MAX=100000` is fatal — it is a
   * TEST VALUE that has reached production. `TELEMETRY_PROVIDER=memory` is what
   * `tests/setup.js` sets so a suite can assert what was captured; copied into
   * a production dashboard it yields a platform whose error tracker is a
   * 500-entry array that no pager can reach and that is discarded on every
   * deploy. Nothing downstream fails, nothing looks wrong, and the gap is
   * discovered during the first incident it was supposed to report.
   *
   * The registry degrades this to `noop` rather than throwing (a throw inside
   * the logger is worse than no telemetry), so boot is genuinely the last
   * chance to notice.
   */
  if (config.TELEMETRY_PROVIDER === 'memory') {
    fatal.push(
      'TELEMETRY_PROVIDER=memory is a test-only value. ' +
        'It buffers events in process memory, which pages nobody and does not survive a deploy.',
    );
  }

  /**
   * Log level.
   *
   * `debug` in production is not a privacy failure — the logger redacts
   * secret-keyed fields at every level (observability/redact.js) — it is a
   * VOLUME failure with a signal cost. Debug lines bury the error lines that
   * matter, they cost money at every log drain that bills by ingest, and the
   * usual reason the setting is there at all is that somebody turned it up
   * during an incident and never turned it back down.
   *
   * Fatal rather than a warning, because it is silent: nothing downstream
   * behaves differently, so the only way it is ever noticed is a bill.
   */
  if (config.LOG_LEVEL === 'debug') {
    fatal.push(
      'LOG_LEVEL=debug is not permitted in production. ' +
        'Debug volume buries the error lines it sits among and is billed by every log drain. ' +
        'Use info, or warn.',
    );
  }

  /**
   * ==========================================================================
   *  LIVE PROVIDER ADAPTERS MUST HAVE BEEN WATCHED WORKING
   * ==========================================================================
   *
   * The most important rule in this file, and the newest.
   *
   * An adapter can be written correctly against a vendor's documentation, pass
   * every test, and still be wrong — a field nested one level deeper than the
   * example, a header in a different case, an error code the docs do not list.
   * A unit test cannot find those, because it asserts the adapter against the
   * same assumption the adapter was built on. Only running it against the
   * vendor's sandbox finds them.
   *
   * `PROVIDER_SANDBOX_VERIFIED` records that somebody did. It is a HUMAN
   * ATTESTATION — nothing in the code can establish it — which is precisely why
   * it belongs at the boot gate rather than in the test suite.
   *
   * FATAL, and this is the one place where taking the platform offline is
   * unambiguously right. The doctrine at the top of this file says a warning is
   * correct when a failure is already fail-closed somewhere it matters. An
   * unverified payment adapter is the opposite: it fails OPEN. A wrong field
   * name in `verifyPayment` means the signature check silently never matches
   * and no customer can pay; a wrong one in `parseWebhookEvent` means callbacks
   * are misread. Neither announces itself, and both cost money quietly for as
   * long as they run.
   */
  const verified = new Set(config.PROVIDER_SANDBOX_VERIFIED ?? []);

  const LIVE_RAILS = [
    ['payment', config.PAYMENT_PROVIDER, 'PAYMENT_PROVIDER'],
    ['email', config.EMAIL_PROVIDER, 'EMAIL_PROVIDER'],
    ['payout', config.PAYOUT_PROVIDER, 'PAYOUT_PROVIDER'],
  ];

  for (const [rail, provider, variable] of LIVE_RAILS) {
    if (!provider || provider === 'mock') continue;
    if (verified.has(rail)) continue;

    fatal.push(
      `${variable}="${provider}" has not been verified against its sandbox. ` +
        `Run the adapter against the vendor's sandbox, then add "${rail}" to ` +
        'PROVIDER_SANDBOX_VERIFIED. An adapter that has never exchanged a byte ' +
        'with its vendor can fail silently and open.',
    );
  }

  /**
   * Credentials for the live adapters this build ships.
   *
   * Checked here rather than in the schema because they are conditional: a
   * development deployment on the mock has no use for them, and typing them as
   * required would stop every developer booting.
   */
  if (config.PAYMENT_PROVIDER === 'razorpay') {
    if (!config.PAYMENT_KEY_ID || !config.PAYMENT_KEY_SECRET) {
      fatal.push(
        'PAYMENT_PROVIDER=razorpay requires PAYMENT_KEY_ID and PAYMENT_KEY_SECRET.',
      );
    }

    /**
     * A Razorpay TEST key in production.
     *
     * Test-mode keys work perfectly: checkout opens, payments "capture",
     * webhooks arrive signed — and no money moves. Every check in the payment
     * flow passes, so orders would be confirmed and shipped against payments
     * that never happened. That fails OPEN and silently, which by the doctrine
     * at the top of this file is fatal. Sandbox verification is done outside
     * production (NODE_ENV other than production), with test keys.
     */
    if (typeof config.PAYMENT_KEY_ID === 'string' && config.PAYMENT_KEY_ID.startsWith('rzp_test_')) {
      fatal.push(
        'PAYMENT_KEY_ID is a Razorpay TEST-mode key (rzp_test_...) in production. Test-mode payments ' +
          'move no money, so orders would be confirmed without being paid for. Use the live key in ' +
          'production, and test keys only outside it.',
      );
    }
  }

  if (config.PAYMENT_PROVIDER === 'cashfree') {
    if (!config.CASHFREE_CLIENT_ID || !config.CASHFREE_CLIENT_SECRET) {
      fatal.push('PAYMENT_PROVIDER=cashfree requires CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET.');
    }

    /**
     * Cashfree's sandbox in production: the same silent, fail-open danger as a
     * Razorpay test key. Checkout opens and payments "succeed" with no money
     * moving.
     */
    if (config.CASHFREE_ENVIRONMENT !== 'production') {
      fatal.push(
        'CASHFREE_ENVIRONMENT is "sandbox" in production. Sandbox payments move no money, so orders ' +
          'would be confirmed without being paid for. Set CASHFREE_ENVIRONMENT=production with live keys.',
      );
    }

    /**
     * Product payments are split to vendors (Cashfree Easy Split,
     * services/easySplitOrder.service.js) so the platform never receives or
     * holds a vendor's sale money. The splits are wired but have not been run
     * against the Cashfree sandbox, vendor-borne gateway charges are an account
     * setting not yet confirmed, and the web and mobile apps cannot open a
     * Cashfree checkout yet. Remove this once all three are done.
     */
    fatal.push(
      'PAYMENT_PROVIDER=cashfree is not ready for production: Easy Split order splits have not been ' +
        'verified against the Cashfree sandbox and the apps cannot open a Cashfree checkout yet.',
    );
  }

  if (config.PAYOUT_PROVIDER === 'razorpayx') {
    if (!config.PAYOUT_KEY_ID || !config.PAYOUT_KEY_SECRET) {
      fatal.push(
        'PAYOUT_PROVIDER=razorpayx requires PAYOUT_KEY_ID and PAYOUT_KEY_SECRET.',
      );
    }
    if (!config.PAYOUT_ACCOUNT_NUMBER) {
      fatal.push(
        'PAYOUT_PROVIDER=razorpayx requires PAYOUT_ACCOUNT_NUMBER — the account transfers are funded from.',
      );
    }
  }

  if (config.EMAIL_PROVIDER === 'resend' && !config.EMAIL_API_KEY) {
    fatal.push('EMAIL_PROVIDER=resend requires EMAIL_API_KEY.');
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
  // Cashfree signs callbacks with its client secret, required above.
  if (config.PAYMENT_PROVIDER !== 'mock' && config.PAYMENT_PROVIDER !== 'cashfree' && !config.PAYMENT_WEBHOOK_SECRET) {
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

  if (!config.SHIPPING_CREDENTIALS_KEY) {
    warnings.push(
      'SHIPPING_CREDENTIALS_KEY is not set. Sellers cannot save delivery-partner credentials, ' +
        'because they are stored encrypted and there is no key to encrypt them with.',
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

  /**
   * No error tracker (Phase 7).
   *
   * A warning, not a fatal, and the line is drawn exactly where the doctrine at
   * the top of this file draws it. Running on `noop` is a DEGRADED deployment —
   * failures are still logged, still structured, still correlated, and still
   * readable in the log drain — not an unsafe one. Refusing to boot over a
   * missing tracker would turn a monitoring gap into an outage, which is the
   * trade this file explicitly rejects for peripheral rails.
   *
   * `console` counts as configured: on Render, Fly, Cloud Run or any host that
   * already collects stderr, an alert on `telemetry: true` is real alerting.
   */
  if (config.TELEMETRY_PROVIDER === 'noop') {
    warnings.push(
      'TELEMETRY_PROVIDER is "noop". Failures are logged but forwarded nowhere, ' +
        'so nothing can page anyone. Set it to "console" if stderr is collected, ' +
        'or add an adapter (docs/OBSERVABILITY.md).',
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
  PASSWORD_RESET_RATE_LIMIT_MAX: PRODUCTION_PASSWORD_RESET_CEILING,
});

export default inspectConfiguration;
