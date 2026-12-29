/**
 * Test environment bootstrap.
 *
 * Boots an in-memory MongoDB as a SINGLE-NODE REPLICA SET, not a standalone.
 *
 * This is the mitigation for risk R3. Production is a 3-node Atlas replica set,
 * where `withTransaction` works. A standalone mongod rejects transactions
 * outright, so a standalone test database would make every atomic inventory and
 * settlement path — the ones §68.22-23 care most about — silently untestable,
 * and the failure would only appear in production.
 *
 * Environment variables are set before any application module loads, because
 * `config/env.js` validates and freezes them at import time.
 */

import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { beforeAll, afterAll, afterEach } from 'vitest';

let replicaSet;

process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = process.env.TEST_LOG_LEVEL ?? 'error';
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET ?? 'test-access-secret-at-least-32-characters-long!!';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret-at-least-32-characters-long!';
process.env.BCRYPT_SALT_ROUNDS = '10'; // keep hashing cheap in tests
process.env.CORS_ORIGINS = 'http://localhost:5173';

/**
 * Raise the GLOBAL request ceiling for the harness only.
 *
 * Every spec drives the real Express stack from one address, so a large test
 * file can make several hundred requests in seconds and trip `globalLimiter` -
 * which then fails specs for a reason that has nothing to do with what they
 * assert. This surfaced in Phase E, whose payment file is the first to cross
 * the default 300.
 *
 * This does NOT disable the limiter: the middleware still runs on every
 * request, so its position in the stack, its key generation and its response
 * envelope are all still exercised. It only stops the harness from
 * rate-limiting itself. Production reads the same variable from the real
 * environment and is unchanged.
 *
 * The auth limiter is deliberately left alone. It skips successful requests and
 * keys by email, so it never fires on a well-behaved test and would be the
 * wrong thing to loosen - it is a credential-stuffing control.
 */
process.env.RATE_LIMIT_MAX = process.env.RATE_LIMIT_MAX ?? '100000';
// Phase N6. The search burst limiter needs the same test-only lift: a suite
// that drives dozens of search assertions through one process would otherwise
// throttle itself and fail on a 429 that says nothing about the code.
process.env.SEARCH_RATE_LIMIT_MAX = process.env.SEARCH_RATE_LIMIT_MAX ?? '100000';
/**
 * The password reset limiter needs the same lift, and for a sharper reason
 * than the two above.
 *
 * Unlike `authLimiter` it counts EVERY request, not just the failed ones —
 * that is the whole point of it, because the reset endpoint always answers 200.
 * The redeem endpoint also has no email in its body, so every spec in the suite
 * shares one bucket keyed on the loopback address, and the production ceiling
 * of five would be spent by the third test of the first file.
 *
 * Loosening it here does NOT leave the control untested. It is deliberately
 * asserted against a low ceiling in `tests/unit/passwordResetLimiter.test.js`,
 * which re-imports the middleware with its own value — so the property that
 * matters (a SUCCESSFUL request still counts) is proven rather than assumed.
 */
process.env.PASSWORD_RESET_RATE_LIMIT_MAX = process.env.PASSWORD_RESET_RATE_LIMIT_MAX ?? '100000';

/**
 * Phase L. Email delivery is DISABLED without a sender identity, which is the
 * correct production behaviour — a deployment with no `EMAIL_FROM` records
 * deliveries as SKIPPED rather than pretending to send.
 *
 * The harness sets one so the delivery worker, the retry policy and the failure
 * classification are actually exercised. `EMAIL_PROVIDER` stays `mock`, which is
 * refused in production and deterministic here: the outcome is derived from the
 * recipient address, so a spec asks for a bounce by construction rather than by
 * luck. See services/notification/providers/mock.provider.js.
 */
process.env.EMAIL_FROM = process.env.EMAIL_FROM ?? 'notifications@marketplace.test';

/**
 * Phase 7. Telemetry into an in-process buffer, so a spec can assert what a
 * failure path actually reported.
 *
 * Selected through the real registry rather than by stubbing `capture`. A test
 * that stubs the provider proves the stub was reachable; selecting `memory`
 * here drives the genuine article — the contract assertion, the logger wiring,
 * the redaction, the severity filter — so "payment failures are captured" is a
 * claim about the path and not about a spy.
 *
 * `config/productionSafety.js` makes this value FATAL in production, for the
 * same reason RATE_LIMIT_MAX=100000 is fatal: it is a test value that must
 * never reach a deployment. See tests/unit/productionSafety.test.js.
 */
process.env.TELEMETRY_PROVIDER = process.env.TELEMETRY_PROVIDER ?? 'memory';

/**
 * Test credentials for the LIVE provider adapters.
 *
 * `env.js` freezes its parsed object, so a spec cannot inject a credential
 * afterwards — and it should not want to: reading them through the real
 * `config/env.js` is what proves the adapter obeys the contract rule that a
 * provider never touches `process.env` itself.
 *
 * These are fake values used only to exercise HMAC computation and header
 * construction against a MOCKED HTTP transport. No adapter selected by these is
 * reachable in production without `PROVIDER_SANDBOX_VERIFIED`, which
 * `config/productionSafety.js` makes a boot failure.
 */
process.env.PAYMENT_KEY_ID = process.env.PAYMENT_KEY_ID ?? 'rzp_test_abcdefgh';
process.env.PAYMENT_KEY_SECRET = process.env.PAYMENT_KEY_SECRET ?? 'razorpay-test-secret-value';
process.env.PAYMENT_WEBHOOK_SECRET =
  process.env.PAYMENT_WEBHOOK_SECRET ?? 'razorpay-webhook-secret-value';
process.env.CASHFREE_CLIENT_ID = process.env.CASHFREE_CLIENT_ID ?? 'cf-test-client-id';
process.env.CASHFREE_CLIENT_SECRET = process.env.CASHFREE_CLIENT_SECRET ?? 'cashfree-test-client-secret';
process.env.PAYOUT_KEY_ID = process.env.PAYOUT_KEY_ID ?? 'rzpx_test_abcdefgh';
process.env.PAYOUT_KEY_SECRET = process.env.PAYOUT_KEY_SECRET ?? 'razorpayx-test-secret-value';
process.env.PAYOUT_ACCOUNT_NUMBER = process.env.PAYOUT_ACCOUNT_NUMBER ?? '2323230000000001';
process.env.EMAIL_API_KEY = process.env.EMAIL_API_KEY ?? 're_test_abcdefghijkl';

/**
 * A PLACEHOLDER, BECAUSE THE REAL URI CANNOT EXIST YET.
 *
 * `config/env.js` validates and freezes the environment at IMPORT time, and a
 * spec's `import app from '../../src/app.js'` runs during module evaluation —
 * before any `beforeAll`. But the real connection string is not knowable until
 * `MongoMemoryReplSet.create()` has booted a mongod, which is asynchronous and
 * therefore cannot happen before that import. Something has to satisfy the
 * validator in between, and this is it.
 *
 * It is never dialled. `beforeAll` overwrites `process.env.MONGODB_URI` with
 * the replica set's real URI and connects mongoose with that value directly;
 * no test calls `connectDatabase()`, which is the only reader of the frozen
 * `env.MONGODB_URI`. So the placeholder is deliberately NOT a reachable
 * address — a `mongodb://localhost` fallback would quietly connect to whatever
 * mongod a developer happens to be running and let a suite pass against the
 * wrong database. This one names the file that owns it and fails loudly.
 *
 * WHY IT WAS MISSING FOR SO LONG: a developer machine has `server/.env`, whose
 * MONGODB_URI satisfied the validator by accident. CI has no `.env`, so all 17
 * suites that import the app died at import with "MONGODB_URI: expected string,
 * received undefined" while the 34 that never touch `src/app.js` passed.
 *
 * `??`, like its siblings above: a real MONGODB_URI in the environment wins.
 */
process.env.MONGODB_URI =
  process.env.MONGODB_URI ?? 'placeholder-replaced-by-beforeAll-in-tests/setup.js';

beforeAll(async () => {
  replicaSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });

  process.env.MONGODB_URI = replicaSet.getUri();
  process.env.MONGODB_DB_NAME = 'marketplace_test';

  const mongoose = (await import('mongoose')).default;
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.MONGODB_DB_NAME });

  // Fail loudly rather than let a whole suite pass for the wrong reason.
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName) {
    throw new Error(
      'Test database is not a replica set — transaction tests would be meaningless.',
    );
  }
}, 120_000);

afterEach(async () => {
  const mongoose = (await import('mongoose')).default;
  const { collections } = mongoose.connection;

  // deleteMany rather than dropping: dropping a collection also drops its
  // indexes, and several specs assert on index behaviour.
  await Promise.all(Object.values(collections).map((collection) => collection.deleteMany({})));

  /**
   * ==========================================================================
   *  IN-PROCESS CACHES MUST BE CLEARED TOO
   * ==========================================================================
   *
   * Wiping the collections is only half of a reset. Three services hold a
   * module-level cache that OUTLIVES the rows it was built from, because the
   * cache is keyed on time rather than on the data:
   *
   *   platformSettings      5s   maintenance mode, and every platform setting
   *   sellerVisibility     15s   which sellers' listings may be shown
   *   notificationTemplate 30s   the rendered template for a notification
   *
   * The failure this causes is a spec that fails only in a FULL RUN and passes
   * on its own — the worst kind to diagnose, because the file under suspicion
   * is innocent. A test that switches maintenance mode on leaves a cache saying
   * so; `afterEach` deletes the row; and for the next five seconds every
   * non-admin write in an unrelated file is refused with a 503 nobody asked
   * for. The template cache is the worst of the three at thirty seconds.
   *
   * `platformSettings.invalidate()` has carried the comment "called on every
   * write, and by tests between specs" since it was written. Nothing was
   * calling it. This is that missing call.
   *
   * Cheap: three assignments and a `Map.clear()`. Imported dynamically for the
   * same reason mongoose is — the environment must be in place before any
   * application module is loaded.
   */
  const [platformSettings, sellerVisibility, notificationTemplate] = await Promise.all([
    import('../src/services/platformSettings.service.js'),
    import('../src/services/sellerVisibility.service.js'),
    import('../src/services/notificationTemplate.service.js'),
  ]);

  platformSettings.invalidate();
  sellerVisibility.invalidate();
  notificationTemplate.invalidateTemplateCache();
});

afterAll(async () => {
  const mongoose = (await import('mongoose')).default;
  await mongoose.disconnect();
  await replicaSet?.stop();
});
