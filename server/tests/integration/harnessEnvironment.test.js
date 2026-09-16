import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import app from '../../src/app.js';
import env from '../../src/config/env.js';

/**
 * The seam between the harness and `config/env.js`.
 *
 * WHAT THIS GUARDS. `config/env.js` validates and freezes the environment at
 * IMPORT time, and the `import app` above runs during module evaluation —
 * before any `beforeAll`. So every variable the schema requires has to be in
 * `process.env` at the top level of `tests/setup.js`, not inside a hook.
 * MONGODB_URI was the one that wasn't, and a developer machine hid it: the
 * `server/.env` that dotenv loads happened to supply it. CI has no `.env`, so
 * all 17 suites that import the app died at import with
 *
 *   Invalid environment configuration:
 *     - MONGODB_URI: Invalid input: expected string, received undefined
 *
 * while the 34 suites that never touch `src/app.js` passed — which is exactly
 * how a green local run and a red CI run can describe the same commit.
 *
 * These assertions fail in ONE second, in either environment, rather than as
 * seventeen collection errors four minutes into a CI job.
 */

/**
 * Read during module evaluation, not inside a test body.
 *
 * By the time a test runs, `beforeAll` has replaced this with the real replica
 * set URI — which would hide the very gap being guarded. Static imports are
 * hoisted above this line, so `config/env.js` has already validated by the time
 * it executes; the value is unchanged in between, and it is the pre-`beforeAll`
 * value either way.
 */
const uriWhenThisModuleWasEvaluated = process.env.MONGODB_URI;

describe('the harness supplies the environment before the app is imported', () => {
  /**
   * If `config/env.js` had rejected the environment it would have called
   * `process.exit(1)` while this file was being evaluated, and this test would
   * not exist to run. Reaching the assertion is most of the proof.
   */
  it('imports src/app.js without config/env.js exiting the process', () => {
    expect(typeof app).toBe('function');
  });

  it('had MONGODB_URI in place at import time, with or without a .env file', () => {
    expect(
      uriWhenThisModuleWasEvaluated,
      'tests/setup.js must set MONGODB_URI at module top level, not inside beforeAll',
    ).toBeTruthy();

    // The frozen copy the application would use if it ever dialled for itself.
    expect(env.MONGODB_URI).toBeTruthy();
  });

  /**
   * And the placeholder does not survive into anything that connects: the real
   * URI is in `process.env` and mongoose is on the in-memory replica set, which
   * is what every other suite in this directory is about to use.
   */
  it('replaces the placeholder with the real replica set before any test runs', () => {
    expect(process.env.MONGODB_URI).toMatch(/^mongodb:\/\//);
    expect(process.env.MONGODB_URI).not.toBe(uriWhenThisModuleWasEvaluated);
    expect(mongoose.connection.readyState, 'mongoose is not connected').toBe(1);
  });
});
