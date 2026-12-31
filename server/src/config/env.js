import dotenv from 'dotenv';
import { z } from 'zod';
import { enforceProductionSafety } from './productionSafety.js';

dotenv.config();

/**
 * The ONLY place in the codebase that reads `process.env`.
 *
 * Everything else imports `env` from here. That gives us three things:
 *   1. Fail-fast: a bad deploy dies at boot with a readable message instead of
 *      throwing `undefined is not a string` somewhere deep in a request.
 *   2. Typed, coerced values (numbers are numbers, booleans are booleans).
 *   3. A single inventory of every variable the service needs.
 */

const csv = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

const envSchema = z.object({
  // --- Runtime ---------------------------------------------------------
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  API_PREFIX: z.string().startsWith('/').default('/api'),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),

  // --- Observability (Phase 7) -----------------------------------------
  // Where errors are reported, on top of the structured log. `noop` is the
  // honest default: a platform with no tracker configured forwards nowhere
  // rather than pretending. `console` writes OTel-shaped JSON to stderr and is
  // a real production choice wherever stderr is already collected. `memory` is
  // an in-process buffer for the test suite and is REFUSED in production the
  // same way the mock payment and payout rails are — an "error tracker" that is
  // an array in RAM pages nobody.
  //
  // An enum rather than a free string, unlike the payment/payout provider
  // variables above: those resolve at the moment money moves and can afford to
  // throw, while this one resolves inside the logger on the error path, where a
  // throw would replace a diagnosable failure with an undiagnosable one. Typing
  // it here moves that failure to boot, where it belongs.
  TELEMETRY_PROVIDER: z.enum(['noop', 'console', 'memory']).default('noop'),

  // --- Provider sandbox verification ------------------------------------
  //
  // WHICH LIVE PROVIDER ADAPTERS A HUMAN HAS WATCHED WORK.
  //
  // A comma-separated subset of: payment, email, payout.
  //
  // An adapter can be written correctly against a vendor's documentation and
  // still be wrong — the docs say `razorpay_signature`, the sandbox sends
  // `razorpay_signature` in a different case; the error body nests one level
  // deeper than the example; the webhook arrives with a header nobody wrote
  // down. Those are not defects a unit test can find, because a unit test
  // asserts the adapter against the same assumption the adapter was built on.
  //
  // The only thing that finds them is running the adapter against the vendor's
  // sandbox and watching what comes back. This variable records that somebody
  // did. It is a HUMAN ATTESTATION, not a check the code can perform for
  // itself, which is exactly why it is a deployment decision rather than a
  // test.
  //
  // `config/productionSafety.js` refuses to boot production on a live provider
  // whose name is absent here. That converts "we never tested it against the
  // real thing" from a sentence in a document into something the process
  // enforces — and it is deliberately annoying to set, because the alternative
  // is discovering the mismatch when a customer's payment silently fails.
  PROVIDER_SANDBOX_VERIFIED: csv.default(''),

  // --- Database --------------------------------------------------------
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  MONGODB_DB_NAME: z.string().optional(),

  // --- Auth ------------------------------------------------------------
  // Two separate secrets on purpose: a leaked access secret must not let an
  // attacker mint refresh tokens.
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('30d'),
  // How long a password reset link stays usable. Deliberately short: the token
  // is a bearer credential sitting in an inbox, and an inbox outlives a
  // session. Thirty minutes is long enough to read the mail and act on it.
  PASSWORD_RESET_EXPIRES_IN: z.string().default('30m'),
  BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

  // --- Cookies ---------------------------------------------------------
  // Vercel -> Render is cross-site, so production needs SameSite=None; Secure.
  // localhost:5173 -> localhost:5000 is same-site, so dev can use Lax.
  REFRESH_COOKIE_NAME: z.string().default('mp_refresh_token'),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  COOKIE_DOMAIN: z.string().optional(),

  // --- CORS ------------------------------------------------------------
  CORS_ORIGINS: csv.default('http://localhost:5173'),

  // --- Rate limiting ---------------------------------------------------
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  // Lower than AUTH_RATE_LIMIT_MAX because every request counts, not just the
  // failures — see `passwordResetLimiter`. Somebody who needs a reset link
  // needs one or two of them.
  PASSWORD_RESET_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  // Phase N6. A BURST ceiling for the expensive public read surface, over a
  // one-minute window rather than fifteen.
  //
  // The global limiter bounds VOLUME; it cannot bound SHAPE. 300 requests in
  // fifteen minutes is unremarkable when they are product pages and alarming
  // when they are all `/catalog/search` — a search is a regex scan plus a
  // faceted count, an order of magnitude more work than reading one document
  // by id. This is what makes a scripted scrape of the catalogue cost the
  // attacker time instead of costing us the database.
  //
  // Sized against the GLOBAL limiter rather than in isolation. 300 requests per
  // fifteen minutes is an average of 20/minute, and a storefront page view costs
  // about three of these requests (search, facets, sponsored placements). A
  // burst ceiling of 60/minute therefore sits comfortably ABOVE the sustained
  // rate the global limiter already allows — which is the correct relationship:
  // this bounds the SHAPE of a burst, the global one bounds the volume. A
  // scripted scrape runs at hundreds per minute and is stopped; a shopper
  // opening products in tabs is not.
  SEARCH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(60),
  SEARCH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60 * 1000),

  // --- Cloudinary ------------------------------------------------------
  // Optional: the API boots without them, uploads just stay disabled until
  // credentials are supplied. Keeps local development unblocked.
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
  CLOUDINARY_FOLDER: z.string().default('marketplace'),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().positive().default(5),

  // --- Payment (Phase E) -----------------------------------------------
  // Which gateway is in play. `mock` is a signed stand-in for development and
  // tests and is refused outright in production (services/payment/providers).
  // A real provider is added by writing one module against
  // provider.contract.js and naming it here - no business logic moves.
  PAYMENT_PROVIDER: z.string().min(1).default('mock'),
  // Shared secret for callback signatures. Required in production; in
  // development the mock generates an ephemeral one rather than falling back to
  // a hard-coded value that would eventually ship.
  PAYMENT_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Where a hosted checkout page lives, if one is deployed. Absent is honest.
  PAYMENT_MOCK_CHECKOUT_URL: z.string().url().optional(),
  // Razorpay API credentials. Optional in the SCHEMA because a development
  // deployment on the mock has no use for them; the razorpay provider itself
  // refuses to load without them, and productionSafety makes their absence a
  // boot failure whenever that provider is selected. Typing them as required
  // here would stop every developer booting.
  PAYMENT_KEY_ID: z.string().min(8).optional(),
  PAYMENT_KEY_SECRET: z.string().min(8).optional(),
  // The business name a gateway's own checkout shows the customer (Razorpay
  // Standard Checkout's `name`). Public, and sent to the client with the
  // checkout details; never a credential.
  PAYMENT_CHECKOUT_NAME: z.string().trim().min(1).max(100).default('Marketplace'),
  // Cashfree Payment Gateway (PAYMENT_PROVIDER=cashfree). Its own names rather
  // than PAYMENT_KEY_*, so a deployment moving off Razorpay cannot send one
  // gateway's key to the other. Cashfree signs its webhooks with the client
  // SECRET, so this provider needs no PAYMENT_WEBHOOK_SECRET. Optional in the
  // schema for the same reason as the Razorpay keys; productionSafety makes
  // their absence a boot failure when cashfree is selected.
  CASHFREE_CLIENT_ID: z.string().min(8).optional(),
  CASHFREE_CLIENT_SECRET: z.string().min(16).optional(),
  // Which Cashfree environment the keys belong to. `sandbox` moves no money;
  // productionSafety refuses it in production.
  CASHFREE_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
  // The `x-api-version` sent on every call. Pinned, because a version changes
  // response shapes; move it only together with a sandbox run.
  CASHFREE_API_VERSION: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'CASHFREE_API_VERSION must be a YYYY-MM-DD version')
    .default('2025-01-01'),
  // OPTIONAL. This API's own public https base (e.g. https://api.example.com).
  // Only used to give Cashfree a `notify_url` for the annual platform fee, so
  // its webhook reaches the fee endpoint directly. Unset, fee webhooks arrive
  // through the order webhook and are forwarded. https only: Cashfree refuses
  // a plain-http notify URL, and a local address must never be sent.
  PUBLIC_API_URL: z
    .string()
    .url()
    .regex(/^https:\/\//, 'PUBLIC_API_URL must be an https URL')
    .optional(),
  // How long a payment attempt may sit before it is treated as abandoned.
  PAYMENT_ATTEMPT_TTL_MINUTES: z.coerce.number().int().positive().max(1440).default(15),
  /**
   * How often the server sweeps for attempts that passed the TTL above.
   *
   * The TTL only writes an `expiresAt`; something has to come back and act on
   * it, or an abandoned attempt stays PENDING for ever and holds its stock with
   * it. `0` turns the sweep off — for a deployment that drives maintenance from
   * outside the process, and for nothing else.
   */
  PAYMENT_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),

  /**
   * How often RFQs past their deadline and quotations past their validity are
   * retired (ms).
   *
   * Both carry a date and nothing acted on it: a request past its deadline went
   * on reading "waiting", and nobody was told it had expired. Five minutes is
   * far finer than a deadline measured in days needs, and cheap — each run is
   * two indexed queries that normally match nothing. `0` turns it off, for a
   * deployment that drives maintenance from outside the process.
   */
  B2B_EXPIRY_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(300_000),

  /**
   * How often commission and settlement are reconciled against recent orders
   * (ms).
   *
   * Both are written by in-process event handlers after an order's own commit,
   * so a crash or a handler error in between loses them. The sweep asks the
   * same idempotent services again. Fifteen minutes: a lost effect is rare, and
   * each run is one indexed query plus a few reads per order. `0` turns it off,
   * for a deployment that drives maintenance from outside the process.
   */
  MONEY_RECONCILIATION_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(900_000),
  /** How far back an order may have been created and still be reconciled (days). */
  MONEY_RECONCILIATION_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Orders examined per run. The next run takes the next batch. */
  MONEY_RECONCILIATION_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),

  /*
   * --- Scheduled housekeeping (Phase 1, Task 1) ----------------------------
   *
   * Sweeps that existed as idempotent service functions but ran only when
   * somebody happened to trigger them (an admin button, a seller opening a
   * page, another order being placed) or only from a Render cron. Each is its
   * own job in `src/maintenance/index.js`, each has its own interval here, and
   * every one of them is OFF wherever `PAYMENT_SWEEP_INTERVAL_MS=0` — the
   * switch a machine pointed at a shared cluster already sets so that it does
   * not write to somebody else's data. `0` turns one off on its own.
   */

  /** Seller earnings whose hold window has closed: HELD -> PAYABLE (ms). */
  SETTLEMENT_RELEASE_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(900_000),
  /** Stock holds past their expiry, returned to the shelf (ms). */
  RESERVATION_RELEASE_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(300_000),
  /** Sponsored-ad campaigns: start what is due, end what has elapsed (ms). */
  ADS_HOUSEKEEPING_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(600_000),
  /** Sponsored-space auctions and bookings: the whole monthly lifecycle (ms). */
  AUCTION_HOUSEKEEPING_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(900_000),
  /**
   * Affiliate commissions past their return window: APPROVED -> PAYABLE.
   *
   * Runs on a UTC CLOCK, not from boot: at AFFILIATE_PROMOTE_AT_UTC and then
   * every AFFILIATE_PROMOTE_INTERVAL_MS after it. The defaults — daily at
   * 02:00 UTC — are the Render cron's own schedule, so moving the sweep in
   * here changes nothing an affiliate can see. A shorter cadence is a business
   * decision, not a tuning knob.
   */
  AFFILIATE_PROMOTE_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(86_400_000),
  AFFILIATE_PROMOTE_AT_UTC: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'AFFILIATE_PROMOTE_AT_UTC must be HH:MM in 24-hour UTC')
    .default('02:00'),
  /** Referrals whose attribution window has closed: ACTIVE -> EXPIRED (ms). */
  REFERRAL_EXPIRY_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(86_400_000),
  /** Annual platform fee: close stale fee payment attempts, asking the gateway first (ms). */
  PLATFORM_FEE_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(300_000),
  /**
   * Annual platform fee: the 30/7/1-day reminders, grace and lapse notices
   * (ms). Each notice is sent once per due date however often this runs. Does
   * nothing while the `vendorPlatformFee` switch is off.
   */
  PLATFORM_FEE_HOUSEKEEPING_INTERVAL_MS: z.coerce.number().int().min(0).max(86_400_000).default(3_600_000),

  // --- Affiliate (Phase H) ---------------------------------------------
  // How long a referral keeps attributing a customer's orders. LAST VALID
  // REFERRAL WINS, and each new one restarts this window.
  AFFILIATE_ATTRIBUTION_WINDOW_DAYS: z.coerce.number().int().positive().max(365).default(30),
  // Default commission rate, in INTEGER BASIS POINTS. 500 = 5%. An individual
  // affiliate can be given their own rate; this is what a new one starts on.
  AFFILIATE_DEFAULT_RATE_BASIS_POINTS: z.coerce.number().int().min(0).max(10_000).default(500),
  // Days after delivery before an approved commission becomes payable — the
  // return window. Paying before it closes is how a programme loses money to
  // returns fraud.
  AFFILIATE_HOLD_DAYS: z.coerce.number().int().min(0).max(365).default(15),
  // Where a referral link sends a visitor. The public referral endpoint
  // redirects here after recording the click.
  AFFILIATE_REFERRAL_BASE_URL: z.string().url().optional(),

  // --- Notifications (Phase L) ------------------------------------------
  // Which transport carries email. `mock` is deterministic for development and
  // tests and is REFUSED in production — a mock email provider records every
  // notification as SENT while nothing leaves, and unlike a mock payment nobody
  // notices for a week.
  EMAIL_PROVIDER: z.string().min(1).default('mock'),
  // The sender identity. Email delivery is DISABLED without it rather than
  // guessed at: a From address is not something to invent, and sending from the
  // wrong one damages the domain's deliverability reputation permanently.
  EMAIL_FROM: z.string().email().optional(),
  // The transport's credential. Never in PlatformSetting, never in the
  // database, never in a notification payload.
  EMAIL_API_KEY: z.string().min(8).optional(),
  // Authenticates delivery callbacks (bounces, complaints) if a provider sends
  // them. Nothing consumes it yet; declared so the variable is documented in one
  // place rather than invented later.
  EMAIL_WEBHOOK_SECRET: z.string().min(16).optional(),
  // How many times one email may be attempted before it is permanently failed.
  // Bounded, deliberately: an unbounded retry against a provider that is
  // rejecting you is how a sender reputation is destroyed.
  NOTIFICATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  // The backoff schedule in MINUTES, applied in order. The last value repeats
  // if attempts outlast the list. Minimum one minute — a sub-minute retry loop
  // is a denial of service against your own provider.
  NOTIFICATION_RETRY_MINUTES: z.string().default('1,5,30'),
  // How long a worker holds a claimed delivery before another may take it. Long
  // enough that a slow provider is not double-sent to; short enough that a
  // crashed worker's work is recovered within one sweep.
  NOTIFICATION_LEASE_MINUTES: z.coerce.number().int().min(1).max(120).default(5),
  // How often the in-process scheduler sends due email and push deliveries
  // and recovers ones a crashed worker left behind, in milliseconds.
  //
  // DELIBERATELY NO DEFAULT HERE. Left unset, it means one minute in
  // production and OFF everywhere else (see notificationSweepIntervalMs in
  // maintenance/index.js): a developer's machine pointed at a shared database
  // must not claim that database's deliveries and mark them sent through the
  // mock provider, so real recipients never get them. Set it to turn the job
  // on outside production; `0` (or an empty value) always turns it off. It is
  // also off wherever PAYMENT_SWEEP_INTERVAL_MS is 0.
  NOTIFICATION_SWEEP_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).optional(),

  // --- Push notifications (Phase P) -------------------------------------
  // Which service carries a push. `mock` is deterministic for development and
  // tests and is REFUSED in production, exactly like the email and payout
  // mocks — a mock push provider records every delivery as SENT while nothing
  // reaches a handset.
  PUSH_PROVIDER: z.string().min(1).default('mock'),
  // The provider credential (an Expo access token for the default provider).
  // Server-side only. It is never referenced by the mobile app: a credential
  // in an app bundle is a credential in a zip file anyone can download.
  PUSH_PROVIDER_SECRET: z.string().min(8).optional(),

  // --- Settlement and payout (Phase K) ----------------------------------
  // Which rail actually moves money to sellers and affiliates. `mock` is a
  // deterministic stand-in for development and tests and is REFUSED OUTRIGHT in
  // production (services/payout/providers) — a mock payout claims money was
  // sent when none was, and nobody notices until a seller checks their bank.
  PAYOUT_PROVIDER: z.string().min(1).default('mock'),
  // Keys the HMAC that fingerprints a payout destination, so "have two sellers
  // registered the same bank account" can be answered without the account
  // number being stored. Keyed rather than a plain hash: an unkeyed digest of a
  // nine-digit number falls to brute force in seconds. Required in production;
  // an ephemeral per-process value is generated otherwise, which is correct —
  // a development fingerprint that does not survive a restart is harmless.
  PAYOUT_FINGERPRINT_SECRET: z.string().min(16).optional(),
  // Encrypts each seller's delivery-partner API credentials at rest
  // (services/shipping/credentialVault.js, AES-256-GCM). A dedicated value,
  // shared with nothing else: generate it with
  //   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  // Required in production — saving credentials is refused without it. Changing
  // it makes every stored credential unreadable, so sellers must re-enter them.
  // Shiprocket's API base. Optional: defaults to the official
  // https://apiv2.shiprocket.in/v1/external. Vendor credentials are NEVER set
  // here — each seller enters their own Shiprocket API user in the app.
  SHIPROCKET_API_BASE_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().url().optional(),
  ),
  // A blank line copied from .env.example counts as unset, not as invalid.
  SHIPPING_CREDENTIALS_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(32).optional(),
  ),
  // RazorpayX credentials, and the account the money leaves from. Same
  // reasoning as the payment pair above: optional in the schema, mandatory the
  // moment the razorpayx provider is selected.
  PAYOUT_KEY_ID: z.string().min(8).optional(),
  PAYOUT_KEY_SECRET: z.string().min(8).optional(),
  // The RazorpayX virtual account number that funds transfers. Not a secret —
  // it identifies our own account, not a beneficiary's — but it is required,
  // because a transfer with no source account is refused by the rail.
  PAYOUT_ACCOUNT_NUMBER: z.string().min(4).optional(),

  // --- Sponsored ads (Phase I) -----------------------------------------
  // Signs the placement token that accompanies every served ad. The token is
  // what makes a click report attributable: without it, anyone could POST
  // clicks at a competitor's campaign and drain its budget. Required in
  // production; an ephemeral per-process value is generated in development.
  ADS_PLACEMENT_SECRET: z.string().min(16).optional(),
  // How long a served placement may be reported against. Long enough for a
  // shopper to read a page and click; short enough that a captured token is
  // not a standing licence to spend somebody's budget.
  ADS_PLACEMENT_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(900),
  // How many sponsored slots a listing page may carry. A hard ceiling, so a
  // configuration mistake cannot turn a catalogue page into an ad board.
  ADS_MAX_SLOTS: z.coerce.number().int().min(1).max(10).default(3),

  // --- Seller product AI review -------------------------------------------
  // An ADVISORY review of a product a seller submits, read by administrators.
  // It never approves, rejects or publishes anything. `off` (the default)
  // queues nothing; `mock` is deterministic, makes no network request, and is
  // for development and tests; `gemini` is the real reviewer.
  // Reverse geocoding for "Use current location" on the address form: turns a
  // customer's coordinates into an address they then check and save. 'off'
  // (the default) never calls anyone — the form still keeps the coordinates
  // and asks the customer to type the address. 'nominatim' calls the
  // OpenStreetMap Nominatim API (or REVERSE_GEOCODING_URL, for a self-hosted
  // or commercial Nominatim-compatible service). No key is needed or stored.
  REVERSE_GEOCODING_PROVIDER: z.enum(['off', 'nominatim']).default('off'),
  REVERSE_GEOCODING_URL: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().url().optional(),
  ),
  AI_REVIEW_PROVIDER: z.enum(['off', 'mock', 'gemini']).default('off'),
  // Server-side only. Never referenced by the web or mobile app, and never
  // logged: the redaction list matches `api_key` in a key's name.
  GEMINI_API_KEY: z.string().min(16).optional(),
  GEMINI_MODEL: z.string().min(1).default('gemini-3.6-flash'),
  // How long one review may take before it is abandoned and retried.
  AI_REVIEW_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(20_000),
  // How many of a product's images a review may look at. Never more than 4.
  AI_REVIEW_MAX_IMAGES: z.coerce.number().int().min(0).max(4).default(4),
  // Phase 3. Whether product images are fetched from Cloudinary and sent with
  // the text. `off` (the default) is exactly the text-only Phase 2 review.
  AI_REVIEW_IMAGES: z.enum(['off', 'on']).default('off'),
  // How long one review may take when images are sent with it.
  AI_REVIEW_IMAGE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  // Sign image delivery URLs, for a Cloudinary account with Strict
  // Transformations on. Uses CLOUDINARY_API_SECRET, server-side only.
  AI_REVIEW_IMAGE_SIGNED_URLS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  // Real provider REQUESTS that may be made in one UTC day, across every
  // worker. A slot is reserved before each request; with none left, work waits
  // QUEUED for the next day. Separate from the review limits below, which
  // count reviews (a review can make up to three requests).
  AI_REVIEW_DAILY_REQUEST_LIMIT: z.coerce.number().int().min(0).max(100_000).default(1_000),
  // Phase 3.5. The deployment's master switch for AI auto-approval. While
  // false (the default) nothing is ever approved automatically, whatever the
  // admin setting says; true only ALLOWS an administrator to turn it on.
  AI_AUTO_APPROVE_ALLOWED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  // How often the background worker looks for due reviews. 0 turns it off.
  AI_REVIEW_INTERVAL_MS: z.coerce.number().int().min(0).max(3_600_000).default(60_000),
  // Reviews that may BEGIN in one UTC day, overall and per seller. Over budget,
  // work waits QUEUED for the next day rather than failing.
  AI_REVIEW_DAILY_LIMIT: z.coerce.number().int().min(0).max(100_000).default(500),
  AI_REVIEW_PER_SELLER_DAILY_LIMIT: z.coerce.number().int().min(0).max(10_000).default(50),

  // --- "Ask AI", the shoppers' support assistant ----------------------------
  // Answers a signed-in customer from the live catalogue, the published policy
  // pages and that customer's own orders. `off` (the default) answers nothing
  // and sends nothing anywhere; `mock` is deterministic and offline, for
  // development and tests; `gemini` uses GEMINI_API_KEY and GEMINI_MODEL above.
  AI_ASSISTANT_PROVIDER: z.enum(['off', 'mock', 'gemini']).default('off'),
  // Questions one person may ask in one UTC day. 0 lets nobody ask.
  AI_ASSISTANT_DAILY_LIMIT: z.coerce.number().int().min(0).max(1_000).default(30),
  // How long one call to the model may take before the answer is abandoned.
  AI_ASSISTANT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(20_000),

  // --- Feature preview (SaaS) -----------------------------------------------
  // Comma-separated feature switch keys (constants/featureSwitches.js) whose
  // feature is still being built, made SWITCHABLE on this stack so it can be
  // tried and tested. It switches nothing on by itself: an administrator still
  // turns the switch on. IGNORED IN PRODUCTION, where an unfinished feature can
  // never be switched on.
  FEATURE_PREVIEW: z.string().trim().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');

  console.error(`\nInvalid environment configuration:\n${issues}\n`);
  console.error('Copy server/.env.example to server/.env and fill in the values.\n');
  process.exit(1);
}

const env = Object.freeze({
  ...parsed.data,
  isProduction: parsed.data.NODE_ENV === 'production',
  isDevelopment: parsed.data.NODE_ENV === 'development',
  isTest: parsed.data.NODE_ENV === 'test',
  // True once a real (non-mock) gateway is configured with its secret.
  // Cashfree authenticates callbacks with its client secret, not a separate one.
  paymentLive:
    parsed.data.PAYMENT_PROVIDER === 'cashfree'
      ? Boolean(parsed.data.CASHFREE_CLIENT_ID && parsed.data.CASHFREE_CLIENT_SECRET)
      : parsed.data.PAYMENT_PROVIDER !== 'mock' && Boolean(parsed.data.PAYMENT_WEBHOOK_SECRET),
  /**
   * The retry backoff, parsed once. Minutes, in order; the last value repeats.
   * Parsed here rather than in the service so a malformed value is a boot
   * failure rather than a surprise on the first retry.
   */
  notificationRetryMinutes: (parsed.data.NOTIFICATION_RETRY_MINUTES || '1,5,30')
    .split(',')
    .map((value) => Number.parseInt(value.trim(), 10))
    .filter((value) => Number.isInteger(value) && value >= 1),
  /** Whether this deployment can actually send email. */
  emailLive: parsed.data.EMAIL_PROVIDER !== 'mock' && Boolean(parsed.data.EMAIL_FROM),
  /**
   * Where the browser app lives, for links that leave the API and land in a
   * person's inbox.
   *
   * Derived from the FIRST configured CORS origin rather than a variable of its
   * own. Those two values can never legitimately disagree — an origin the app
   * is not served from is an origin the API would refuse anyway — and a second
   * variable is a second thing to get wrong in a deployment, with a
   * password-reset link pointing at the wrong host as the symptom.
   */
  appUrl: (parsed.data.CORS_ORIGINS[0] ?? 'http://localhost:5173').replace(/\/+$/, ''),
  /** This API's public https base, or null. See PUBLIC_API_URL. */
  publicApiUrl: parsed.data.PUBLIC_API_URL ? parsed.data.PUBLIC_API_URL.replace(/\/+$/, '') : null,
  /** Whether this deployment can actually send money out. */
  payoutsLive: parsed.data.PAYOUT_PROVIDER !== 'mock',
  /** Whether this deployment can actually deliver a push. */
  pushLive:
    parsed.data.PUSH_PROVIDER !== 'mock' && Boolean(parsed.data.PUSH_PROVIDER_SECRET),
  cloudinaryEnabled: Boolean(
    parsed.data.CLOUDINARY_CLOUD_NAME &&
      parsed.data.CLOUDINARY_API_KEY &&
      parsed.data.CLOUDINARY_API_SECRET,
  ),
  /** Whether submitted products are queued for an AI review at all. */
  aiReviewEnabled: parsed.data.AI_REVIEW_PROVIDER !== 'off',
  /** Whether reviews go to the real reviewer (Gemini, with its key). */
  aiReviewLive: parsed.data.AI_REVIEW_PROVIDER === 'gemini' && Boolean(parsed.data.GEMINI_API_KEY),
  /** Whether reviews fetch and send product images (Phase 3). */
  aiReviewImagesEnabled: parsed.data.AI_REVIEW_PROVIDER !== 'off' && parsed.data.AI_REVIEW_IMAGES === 'on',
  /** Whether "Ask AI" answers at all. */
  aiAssistantEnabled: parsed.data.AI_ASSISTANT_PROVIDER !== 'off',
  /** FEATURE_PREVIEW as a list, and empty in production whatever it says. */
  featurePreview:
    parsed.data.NODE_ENV === 'production'
      ? []
      : parsed.data.FEATURE_PREVIEW.split(',')
          .map((key) => key.trim())
          .filter(Boolean),
});

/**
 * Phase N1. The schema above proves each value is PRESENT and WELL-TYPED; this
 * proves it is APPROPRIATE for the environment it landed in.
 *
 * Every development default — `CORS_ORIGINS=http://localhost:5173`,
 * `COOKIE_SECURE=false`, the test suite's `RATE_LIMIT_MAX=100000` — is a
 * perfectly valid value that would pass the schema and silently weaken
 * production. Boot is the last point at which anything notices.
 *
 * Imported here rather than called from `server.js` so that it runs no matter
 * how the process is entered: a migration runner, a script, or a test importing
 * a service all pull `env` in, and a configuration this file has blessed should
 * mean the same thing to every one of them.
 *
 * Non-production environments only ever collect the two cross-environment rules
 * (distinct JWT secrets, SameSite/Secure coherence), so this costs nothing in
 * development and nothing in the test suite.
 */
enforceProductionSafety(env);

/** The schema itself, so a test can check a field's rules without anyone's `.env`. */
export { envSchema };

export default env;
