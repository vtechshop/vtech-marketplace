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
});

afterAll(async () => {
  const mongoose = (await import('mongoose')).default;
  await mongoose.disconnect();
  await replicaSet?.stop();
});
