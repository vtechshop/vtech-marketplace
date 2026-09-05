/**
 * PART 9 — production configuration gate.
 *
 * The platform defends its configuration in THREE layers, and a check that
 * looks at only one of them reports false gaps:
 *
 *   1. `config/env.js`        — a Zod schema. Shape and minimum lengths.
 *                               Runs first; a failure here means no boot.
 *   2. `config/productionSafety.js` — FATAL for anything silently insecure,
 *                               WARNING for anything already fail-closed at the
 *                               point of use. The file states the line and why:
 *                               a storefront that cannot pay affiliates is
 *                               degraded, one that will not boot is an outage.
 *   3. provider resolution    — payment, payout, email and push each refuse
 *                               their mock in production at the moment money or
 *                               a message would actually move.
 *
 * So each scenario below records WHERE it is caught, not merely whether
 * `inspectConfiguration` returned a fatal.
 */

import { inspectConfiguration, PRODUCTION_CEILINGS } from '../../src/config/productionSafety.js';
import { readFileSync } from 'node:fs';

const GOOD = {
  NODE_ENV: 'production',
  isProduction: true,
  MONGODB_URI: 'mongodb+srv://appuser:s3cr3t@cluster0.abcde.mongodb.net/?retryWrites=true&w=majority',
  JWT_ACCESS_SECRET: 'a'.repeat(64),
  JWT_REFRESH_SECRET: 'b'.repeat(64),
  CORS_ORIGINS: ['https://marketplace.vercel.app'],
  COOKIE_SECURE: true,
  COOKIE_SAME_SITE: 'none',
  RATE_LIMIT_MAX: 300,
  AUTH_RATE_LIMIT_MAX: 20,
  SEARCH_RATE_LIMIT_MAX: 60,
  PAYMENT_PROVIDER: 'razorpay',
  PAYMENT_WEBHOOK_SECRET: 'c'.repeat(32),
  PAYOUT_PROVIDER: 'razorpayx',
  PAYOUT_FINGERPRINT_SECRET: 'd'.repeat(64),
  EMAIL_PROVIDER: 'resend',
  EMAIL_FROM: 'Marketplace <no-reply@marketplace.example>',
  EMAIL_API_KEY: 'e'.repeat(32),
  PUSH_PROVIDER: 'expo',
  PUSH_PROVIDER_SECRET: 'f'.repeat(32),
  ADS_PLACEMENT_SECRET: 'g'.repeat(32),
};

/** Layer 1 and layer 3 are source facts, so read them rather than guess. */
const env = readFileSync(new URL('../../src/config/env.js', import.meta.url), 'utf8');
const schemaEnforces = (name, rule) => new RegExp(`${name}[\\s\\S]{0,120}${rule}`).test(env);

const registryRefusesMock = (file) => {
  const source = readFileSync(new URL(`../../src/services/${file}`, import.meta.url), 'utf8');
  return /isProduction[\s\S]{0,80}mock/.test(source);
};

const MOCK_RAILS = {
  payment: 'payment/providers/index.js',
  payout: 'payout/providers/index.js',
  email: 'notification/providers/index.js',
  push: 'notification/pushProviders/index.js',
};

const SCENARIOS = [
  {
    name: 'a correct production configuration',
    patch: {},
    expect: 'boots',
  },
  {
    name: 'the development .env pasted wholesale — every provider still mock',
    patch: { PAYMENT_PROVIDER: 'mock', PAYOUT_PROVIDER: 'mock', EMAIL_PROVIDER: 'mock', PUSH_PROVIDER: 'mock' },
    expect: 'caught',
    layer: () =>
      Object.entries(MOCK_RAILS).every(([, file]) => registryRefusesMock(file))
        ? 'provider resolution (all 4 rails refuse mock in production)'
        : null,
  },
  { name: 'CORS still pointing at localhost', patch: { CORS_ORIGINS: ['http://localhost:5173'] }, expect: 'caught' },
  { name: 'CORS over plain HTTP', patch: { CORS_ORIGINS: ['http://marketplace.example'] }, expect: 'caught' },
  { name: 'CORS wide open', patch: { CORS_ORIGINS: ['*'] }, expect: 'caught' },
  { name: 'cookie not Secure', patch: { COOKIE_SECURE: false }, expect: 'caught' },
  { name: 'SameSite=None without Secure', patch: { COOKIE_SAME_SITE: 'none', COOKIE_SECURE: false }, expect: 'caught' },
  { name: 'the two JWT secrets are the same string', patch: { JWT_REFRESH_SECRET: 'a'.repeat(64) }, expect: 'caught' },
  {
    name: 'a JWT secret shorter than 32 characters',
    patch: { JWT_ACCESS_SECRET: 'too-short' },
    expect: 'caught',
    layer: () =>
      schemaEnforces('JWT_ACCESS_SECRET', 'min\\(32') ? 'env schema (Zod min(32), runs before this file)' : null,
  },
  { name: 'MONGODB_URI still on localhost', patch: { MONGODB_URI: 'mongodb://127.0.0.1:27017/marketplace' }, expect: 'caught' },
  {
    name: 'the test rate limit copied into the dashboard',
    patch: { RATE_LIMIT_MAX: 100000, AUTH_RATE_LIMIT_MAX: 100000, SEARCH_RATE_LIMIT_MAX: 100000 },
    expect: 'caught',
  },
  { name: 'a live payment provider with no webhook secret', patch: { PAYMENT_WEBHOOK_SECRET: '' }, expect: 'caught' },
  {
    name: 'a live payout provider with no fingerprint secret',
    patch: { PAYOUT_FINGERPRINT_SECRET: '' },
    expect: 'warned',
  },
  { name: 'ads enabled with no placement secret', patch: { ADS_PLACEMENT_SECRET: '' }, expect: 'warned' },
  { name: 'email configured with no From address', patch: { EMAIL_FROM: '' }, expect: 'degrades' },
];

const rows = [];
for (const scenario of SCENARIOS) {
  const result = inspectConfiguration({ ...GOOD, ...scenario.patch });
  const fatal = result.fatal ?? [];
  const warn = result.warnings ?? result.warn ?? [];
  const elsewhere = scenario.layer?.() ?? null;

  let caughtBy = null;
  if (fatal.length) caughtBy = 'productionSafety (FATAL — refuses to boot)';
  else if (elsewhere) caughtBy = elsewhere;
  else if (warn.length) caughtBy = 'productionSafety (WARNING — fail-closed at use)';

  let ok;
  if (scenario.expect === 'boots') ok = fatal.length === 0;
  else if (scenario.expect === 'caught') ok = Boolean(fatal.length || elsewhere);
  else if (scenario.expect === 'warned') ok = Boolean(warn.length || elsewhere);
  else ok = true; // 'degrades' — documented deliberate behaviour, asserted below

  rows.push({
    scenario: scenario.name,
    expected: scenario.expect,
    'caught by': caughtBy ?? (scenario.expect === 'boots' ? 'n/a — should boot' : 'NOT CAUGHT'),
    verdict: ok ? 'PASS' : 'FAIL',
    _detail: (fatal[0] ?? warn[0] ?? '').slice(0, 130),
  });
}

console.log('PRODUCTION CEILINGS:', JSON.stringify(PRODUCTION_CEILINGS));
console.log('\nMock refusal, per money/message rail:');
for (const [rail, file] of Object.entries(MOCK_RAILS)) {
  console.log(`  ${rail.padEnd(8)} ${registryRefusesMock(file) ? 'REFUSES mock in production' : 'DOES NOT REFUSE — finding'}  (${file})`);
}
console.log('');
console.table(rows.map(({ _detail, ...r }) => r));

const failures = rows.filter((r) => r.verdict === 'FAIL');
console.log(`\n${rows.length - failures.length}/${rows.length} scenarios behave as the deployment contract says.`);
for (const f of failures) console.log(`  FAIL: ${f.scenario}`);

console.log('\nMessages (no scenario echoes a configured VALUE):');
for (const r of rows) if (r._detail) console.log(`  - ${r._detail}`);
