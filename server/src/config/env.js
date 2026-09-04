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
  // How long a payment attempt may sit before it is treated as abandoned.
  PAYMENT_ATTEMPT_TTL_MINUTES: z.coerce.number().int().positive().max(1440).default(15),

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
  paymentLive: parsed.data.PAYMENT_PROVIDER !== 'mock' && Boolean(parsed.data.PAYMENT_WEBHOOK_SECRET),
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

export default env;
