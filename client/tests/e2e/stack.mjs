/**
 * The stack an end-to-end run needs, brought up from nothing.
 *
 * WHY THIS IS SELF-CONTAINED
 * --------------------------
 * A browser suite that only runs when somebody has already started Docker,
 * Mongo, the API and Vite by hand is a suite that runs on one laptop and never
 * in CI. This boots its own in-memory replica set — the same one the backend
 * tests use — writes the API a temporary environment pointing at it, seeds the
 * data the journeys need, and hands Playwright two URLs.
 *
 * Nothing here touches a developer's real database, and no credential is
 * required: the payment, payout, email and push providers stay on their mocks,
 * which is exactly what an end-to-end run should exercise.
 */

import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import crypto from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SERVER_DIR = resolve(HERE, '../../../server');
export const CLIENT_DIR = resolve(HERE, '../..');
export const ARTIFACT_DIR = resolve(HERE, '../../test-results');

export const API_PORT = Number(process.env.E2E_API_PORT ?? 5099);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5199);
export const API_URL = `http://127.0.0.1:${API_PORT}`;
export const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;

/** Written by global setup, read by the fixtures. */
export const STATE_FILE = resolve(ARTIFACT_DIR, 'e2e-state.json');

const secret = () => crypto.randomBytes(32).toString('hex');

/**
 * The environment the API runs under for a browser run.
 *
 * `PAYMENT_WEBHOOK_SECRET` is fixed rather than ephemeral so a test can act as
 * the gateway and sign a result — the mock provider generates a per-process
 * secret otherwise, and nothing outside the process could produce a valid
 * signature.
 */
export function apiEnvironment(mongoUri) {
  return {
    NODE_ENV: 'development',
    PORT: String(API_PORT),
    API_PREFIX: '/api',
    LOG_LEVEL: 'error',
    MONGODB_URI: mongoUri,
    MONGODB_DB_NAME: 'e2e',
    /**
     * The payment-expiry sweep, pinned ON — every five seconds — rather than
     * left to whatever the machine's own server configuration says (the API
     * runs from the server folder, so anything not set here comes from there).
     * A developer pointed at a shared database rightly turns it off; this stack
     * owns its in-memory database, and its specs expect an expired attempt to
     * be closed the way production closes one. Five seconds only shortens the
     * wait: what expires, and when, is the server's rule as ever.
     */
    PAYMENT_SWEEP_INTERVAL_MS: '5000',
    JWT_ACCESS_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    JWT_ACCESS_EXPIRES_IN: '30m',
    BCRYPT_SALT_ROUNDS: '10',
    CORS_ORIGINS: WEB_URL,
    COOKIE_SAME_SITE: 'lax',
    COOKIE_SECURE: 'false',
    // The browser suite drives many requests from one address; the limiter is
    // still in the stack and still runs, it just does not throttle the run.
    // Production refuses these values at boot (config/productionSafety.js).
    RATE_LIMIT_WINDOW_MS: '900000',
    RATE_LIMIT_MAX: '100000',
    AUTH_RATE_LIMIT_MAX: '100000',
    SEARCH_RATE_LIMIT_MAX: '100000',
    // The reset limiter counts EVERY request, not just the failures, so a
    // retried spec would otherwise exhaust the production ceiling of five.
    PASSWORD_RESET_RATE_LIMIT_MAX: '100000',
    PAYMENT_PROVIDER: 'mock',
    PAYMENT_WEBHOOK_SECRET: 'e2e-payment-webhook-secret-value-32chars',
    PAYOUT_PROVIDER: 'mock',
    EMAIL_PROVIDER: 'mock',
    PUSH_PROVIDER: 'mock',
    /**
     * PINNED, NOT INHERITED. The API runs from the server folder, where
     * `dotenv.config()` fills in every variable not set here from the
     * developer's own `server/.env` — which may hold real provider settings.
     * Each value below is set so that file can never decide them:
     *
     * - AI review off: no product submitted here is ever sent to Gemini.
     * - Cloudinary empty: media storage reads as not configured, which is what
     *   the upload specs (07, 63, 64) expect; nothing is uploaded anywhere.
     * - EMAIL_FROM: a test-only sender. It has to be pinned to something:
     *   left unset, a sender in `server/.env` would be used, and an empty value
     *   is refused by the config schema (it must be an email address when set),
     *   so the API would not boot. A reserved `.test` address (RFC 2606) can
     *   never be a real sender.
     *
     *   With a sender set, email delivery is ON for the notifications the suite
     *   produces, but it goes to the `mock` transport pinned above: an
     *   in-process stand-in that records each message as sent under a made-up
     *   reference and opens no network connection. Payment, payout and push are
     *   on their mocks too, so no message or money leaves this process.
     *
     *   History: the sender used to be left unset (deliveries recorded as
     *   skipped), because the extra background work once tipped two
     *   timing-sensitive specs into failing on a full run. The full run with
     *   this sender pinned (2026-10-31: 512 passed, 0 failed, 16 skipped by
     *   design) did not reproduce that. If those specs start failing only on
     *   full runs, look here first; do not fix it by unpinning the sender.
     */
    AI_REVIEW_PROVIDER: 'off',
    CLOUDINARY_CLOUD_NAME: '',
    CLOUDINARY_API_KEY: '',
    CLOUDINARY_API_SECRET: '',
    EMAIL_FROM: 'no-reply@e2e-stack.test',
    // "Ask AI": the offline stand-in, which chooses its lookup from plain words
    // and answers from what it found. Production refuses it at boot.
    AI_ASSISTANT_PROVIDER: 'mock',
    ADS_PLACEMENT_SECRET: 'e2e-ads-placement-secret-value-32chars!!',
    // Lets the admin AI auto-approval switch be turned on in the browser suite.
    // It approves nothing here: auto-approval needs a Gemini review, and this
    // stack never runs Gemini. A value already set in the shell wins.
    AI_AUTO_APPROVE_ALLOWED: process.env.AI_AUTO_APPROVE_ALLOWED ?? 'true',
    // SaaS S3/S4b/S6a. Lets the `stores`, `storeDirectory` and `storeBuilder`
    // switches be turned on here, so the store screens can be driven (specs
    // 86-88). They stay OFF until a spec turns them on; production ignores
    // FEATURE_PREVIEW entirely. `multiSellerCheckout` likewise, for spec 92;
    // spec 65 runs with it OFF, as production has it.
    FEATURE_PREVIEW: 'stores,storeDirectory,storeBuilder,multiSellerCheckout',
  };
}

/**
 * Boot an in-memory single-node replica set, via the server's own daemon.
 *
 * Spawned rather than imported: `mongodb-memory-server` is a server dependency
 * and stays one. The client reads a single line and knows nothing else about
 * how the backend stores things.
 */
export async function startDatabase() {
  const child = spawn('node', ['scripts/e2e/mongo-daemon.mjs'], {
    cwd: SERVER_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const errors = [];
  child.stderr.on('data', (d) => errors.push(String(d)));

  const uri = await new Promise((resolvePromise, rejectPromise) => {
    let buffer = '';
    const timer = setTimeout(
      () => rejectPromise(new Error(`mongo daemon did not report READY within 120s
${errors.join('')}`)),
      120_000,
    );
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      const match = /READY (\S+)/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolvePromise(match[1]);
      }
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      rejectPromise(new Error(`mongo daemon exited ${code}
${errors.join('')}`));
    });
  });

  return { uri, stop: async () => child.kill() };
}

/** Start the real API as a child process, and wait for it to answer. */
export async function startApi(mongoUri) {
  const child = spawn('node', ['src/server.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, ...apiEnvironment(mongoUri) },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });

  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return { child, log };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  child.kill();
  throw new Error(`API did not start within 60s.\n${log.join('')}`);
}

export function ensureArtifactDir() {
  if (!existsSync(ARTIFACT_DIR)) mkdirSync(ARTIFACT_DIR, { recursive: true });
}

export function writeState(state) {
  ensureArtifactDir();
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
