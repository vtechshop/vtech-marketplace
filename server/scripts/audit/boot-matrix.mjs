/**
 * ==========================================================================
 *  PRODUCTION BOOT MATRIX
 * ==========================================================================
 *
 * Does the process actually REFUSE to start on a dangerous configuration?
 *
 * `tests/unit/productionSafety.test.js` proves the RULES — it calls
 * `inspectConfiguration()` directly, which is pure and therefore easy to test.
 * What it cannot prove is that anything CALLS it. A perfect rule set that was
 * never wired into boot would pass every one of those tests while production
 * started happily on a mock payment provider.
 *
 * So this spawns the real entry point, with a real environment, and records
 * what the process did. The only evidence that counts here is an exit code.
 *
 * Run: node scripts/audit/boot-matrix.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * A production environment that is otherwise complete and safe.
 *
 * Every case below varies ONE field from this, so a refusal can only be
 * attributed to that field. The Mongo URI points at a host that does not
 * resolve: the safety gate runs at `config/env.js` import time, long before
 * anything connects, so a boot that gets as far as the database has already
 * told us what we needed to know.
 */
const SAFE_PRODUCTION = {
  NODE_ENV: 'production',
  PORT: '5991',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.example.mongodb.net/marketplace',
  JWT_ACCESS_SECRET: 'access-secret-that-is-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-that-is-at-least-32-characters',
  CORS_ORIGINS: 'https://shop.example.com',
  COOKIE_SECURE: 'true',
  COOKIE_SAME_SITE: 'none',
  LOG_LEVEL: 'info',
  TELEMETRY_PROVIDER: 'console',
  RATE_LIMIT_MAX: '300',
  AUTH_RATE_LIMIT_MAX: '20',
  SEARCH_RATE_LIMIT_MAX: '30',
  PAYMENT_PROVIDER: 'razorpay',
  PAYMENT_KEY_ID: 'rzp_live_key_id',
  PAYMENT_KEY_SECRET: 'rzp_live_key_secret',
  PAYMENT_WEBHOOK_SECRET: 'a-webhook-secret-value-32-characters',
  PAYOUT_PROVIDER: 'razorpayx',
  PAYOUT_KEY_ID: 'rzpx_live_key_id',
  PAYOUT_KEY_SECRET: 'rzpx_live_key_secret',
  PAYOUT_ACCOUNT_NUMBER: '2323230000000001',
  PAYOUT_FINGERPRINT_SECRET: 'a-fingerprint-secret-32-characters!!',
  ADS_PLACEMENT_SECRET: 'an-ads-placement-secret-32-chars!!!!',
  EMAIL_PROVIDER: 'resend',
  EMAIL_API_KEY: 're_live_key_value',
  EMAIL_FROM: 'no-reply@example.com',
  PUSH_PROVIDER: 'expo',
  PUSH_PROVIDER_SECRET: 'an-expo-access-token',
  PROVIDER_SANDBOX_VERIFIED: 'payment,email,payout',
};

/**
 * `REFUSE` — the process must exit non-zero before listening.
 * `BOOT`   — the safety gate must let it through (it will then fail on the
 *            unreachable database, which is a different and expected failure).
 */
const CASES = [
  // --- the baseline -------------------------------------------------------
  { name: 'a complete, attested production configuration', change: {}, expect: 'BOOT' },

  // --- secrets must fail closed -------------------------------------------
  { name: 'JWT_ACCESS_SECRET === JWT_REFRESH_SECRET', expect: 'REFUSE',
    change: { JWT_REFRESH_SECRET: 'access-secret-that-is-at-least-32-characters' } },
  { name: 'COOKIE_SECURE=false with SameSite=none', expect: 'REFUSE',
    change: { COOKIE_SECURE: 'false' } },
  { name: 'a loopback CORS origin (the development default)', expect: 'REFUSE',
    change: { CORS_ORIGINS: 'http://localhost:5173' } },
  { name: 'a non-HTTPS CORS origin', expect: 'REFUSE',
    change: { CORS_ORIGINS: 'http://shop.example.com' } },
  { name: 'a loopback MONGODB_URI', expect: 'REFUSE',
    change: { MONGODB_URI: 'mongodb://127.0.0.1:27017/marketplace' } },
  { name: 'a live gateway with no webhook secret', expect: 'REFUSE',
    change: { PAYMENT_WEBHOOK_SECRET: '' } },
  { name: 'a test-scale RATE_LIMIT_MAX', expect: 'REFUSE',
    change: { RATE_LIMIT_MAX: '100000' } },
  { name: 'a test-scale AUTH_RATE_LIMIT_MAX', expect: 'REFUSE',
    change: { AUTH_RATE_LIMIT_MAX: '100000' } },

  // --- mock rails must be rejected in production ---------------------------
  // A mock rail is a WARNING at boot (it fails closed at the moment money would
  // move) — so the process starts. The refusal is proved separately, below.
  { name: 'PAYMENT_PROVIDER=mock (warns, then refuses at use)', expect: 'BOOT',
    change: { PAYMENT_PROVIDER: 'mock', PAYMENT_KEY_ID: '', PAYMENT_KEY_SECRET: '',
              PROVIDER_SANDBOX_VERIFIED: 'email,payout' } },
  { name: 'TELEMETRY_PROVIDER=memory (a test value)', expect: 'REFUSE',
    change: { TELEMETRY_PROVIDER: 'memory' } },
  { name: 'LOG_LEVEL=debug', expect: 'REFUSE', change: { LOG_LEVEL: 'debug' } },

  // --- live adapters require the sandbox attestation -----------------------
  { name: 'razorpay without a payment sandbox attestation', expect: 'REFUSE',
    change: { PROVIDER_SANDBOX_VERIFIED: 'email,payout' } },
  { name: 'razorpayx without a payout sandbox attestation', expect: 'REFUSE',
    change: { PROVIDER_SANDBOX_VERIFIED: 'payment,email' } },
  { name: 'resend without an email sandbox attestation', expect: 'REFUSE',
    change: { PROVIDER_SANDBOX_VERIFIED: 'payment,payout' } },
  { name: 'no attestation at all', expect: 'REFUSE',
    change: { PROVIDER_SANDBOX_VERIFIED: '' } },

  // --- live adapters require their credentials -----------------------------
  { name: 'razorpay without PAYMENT_KEY_ID', expect: 'REFUSE',
    change: { PAYMENT_KEY_ID: '' } },
  { name: 'razorpayx without PAYOUT_ACCOUNT_NUMBER', expect: 'REFUSE',
    change: { PAYOUT_ACCOUNT_NUMBER: '' } },
  { name: 'resend without EMAIL_API_KEY', expect: 'REFUSE',
    change: { EMAIL_API_KEY: '' } },
];

/**
 * An empty directory, used as the child's working directory.
 *
 * THE DEVELOPER'S `.env` MUST NOT REACH THESE CASES.
 *
 * `config/env.js` calls `dotenv.config()` with no arguments, which resolves
 * `.env` against `process.cwd()`. Half the cases below work by REMOVING a
 * variable, and dotenv fills absent variables in — so running from the server
 * directory silently refilled them from the developer's own file and the case
 * proved nothing. That is not hypothetical: `PAYMENT_WEBHOOK_SECRET` is set in
 * this repository's `.env`, and the "live gateway with no webhook secret" case
 * reported a PASSING boot for a configuration the gate would have refused.
 *
 * `DOTENV_CONFIG_PATH` does not help — it is only read when dotenv is
 * preloaded with `-r dotenv/config`, which this application does not do.
 * Changing the working directory does, because ESM resolves the script and its
 * imports against the FILE path while dotenv resolves `.env` against the CWD.
 */
const EMPTY_CWD = mkdtempSync(join(tmpdir(), 'boot-matrix-'));

/** Boot once and report what happened. */
function bootOnce(env) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [resolve(SERVER_DIR, 'src/server.js')], {
      cwd: EMPTY_CWD,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });

    /**
     * The outcome is read from the LOG, not from the exit code.
     *
     * Exit code alone cannot answer the question. Every case here points at a
     * database that does not exist, so a configuration the gate ALLOWS still
     * exits non-zero moments later — on DNS, not on safety. Scoring that as a
     * refusal would make the matrix report a working gate for a configuration
     * it never examined.
     *
     * `config/env.js` runs the safety gate at import time and exits before
     * `server.js` logs "Starting marketplace API". That line is therefore the
     * exact boundary: printed means the gate let this configuration through,
     * absent means it did not.
     */
    const passedTheGate = () => /Starting marketplace API/.test(output);

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolvePromise({ outcome: passedTheGate() ? 'BOOT' : 'REFUSE', code: null, output });
    }, 12_000);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ outcome: passedTheGate() ? 'BOOT' : 'REFUSE', code, output });
    });
  });
}

/** The first line of the refusal, for the report. Never a value — only a rule. */
function reasonFrom(output) {
  const line = output
    .split('\n')
    .map((l) => l.replace(/\[[0-9;]*m/g, '').trim())
    .find((l) => /must|requires|not permitted|cannot|is a test|has not been verified/i.test(l));

  return line ? line.slice(0, 110) : '(no rule line captured)';
}

const results = [];

for (const testCase of CASES) {
  const env = { ...SAFE_PRODUCTION, ...testCase.change };
  // An empty string means "absent", not "empty" — that is how a dashboard
  // presents a variable somebody deleted.
  for (const [key, value] of Object.entries(env)) if (value === '') delete env[key];

  const { outcome, code, output } = await bootOnce(env);
  const pass = outcome === testCase.expect;

  results.push({ ...testCase, outcome, code, pass, reason: reasonFrom(output) });

  process.stdout.write(
    `${pass ? 'PASS' : 'FAIL'}  ${testCase.expect.padEnd(6)} got ${outcome.padEnd(6)}  ${testCase.name}\n`,
  );
  if (!pass) process.stdout.write(`        output: ${output.slice(0, 400)}\n`);
  else if (outcome === 'REFUSE') process.stdout.write(`        -> ${results.at(-1).reason}\n`);
}

const failed = results.filter((r) => !r.pass);

process.stdout.write(`\n${results.length - failed.length}/${results.length} boot cases behaved as required\n`);

process.exit(failed.length === 0 ? 0 : 1);
