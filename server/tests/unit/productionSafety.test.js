import { describe, it, expect } from 'vitest';
import { inspectConfiguration, PRODUCTION_CEILINGS } from '../../src/config/productionSafety.js';

/**
 * ==========================================================================
 *  PHASE N1 — production configuration is fail-closed
 * ==========================================================================
 *
 * Every case here is a value that is INDIVIDUALLY VALID. The schema in
 * `env.js` accepts all of them; a running process would boot on any of them.
 * That is the point — this file is about the gap between "well-typed" and
 * "appropriate for production", which is where a development default quietly
 * becomes a production default.
 *
 * `inspectConfiguration` is pure, so these assert on the RULES without the test
 * process having to mutate its own environment or spawn a child to observe a
 * `process.exit`.
 */

/** A configuration that passes every rule, to vary one field at a time from. */
const safeProduction = () => ({
  NODE_ENV: 'production',
  CORS_ORIGINS: ['https://shop.example.com'],
  COOKIE_SECURE: true,
  COOKIE_SAME_SITE: 'none',
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/?retryWrites=true',
  JWT_ACCESS_SECRET: 'access-secret-that-is-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-that-is-at-least-32-characters',
  RATE_LIMIT_MAX: 300,
  AUTH_RATE_LIMIT_MAX: 20,
  SEARCH_RATE_LIMIT_MAX: 30,
  PAYMENT_PROVIDER: 'razorpay',
  PAYMENT_WEBHOOK_SECRET: 'a-webhook-secret-value',
  PAYOUT_PROVIDER: 'razorpayx',
  PAYOUT_FINGERPRINT_SECRET: 'a-fingerprint-secret',
  SHIPPING_CREDENTIALS_KEY: 'a-shipping-credentials-key-of-32-plus-chars',
  ADS_PLACEMENT_SECRET: 'an-ads-placement-secret',
  EMAIL_PROVIDER: 'ses',
  EMAIL_FROM: 'no-reply@example.com',
  // Phase P. A fully configured deployment now includes a push transport.
  PUSH_PROVIDER: 'expo',
  PUSH_PROVIDER_SECRET: 'a-push-provider-token',
  // Phase 7. And somewhere for failures to go, at a volume that does not bury
  // them.
  TELEMETRY_PROVIDER: 'console',
  LOG_LEVEL: 'info',
  // Phase 8-10. A live rail is only permitted once a human has watched the
  // adapter work against the vendor's sandbox.
  PROVIDER_SANDBOX_VERIFIED: ['payment', 'email', 'payout'],
  PAYMENT_KEY_ID: 'rzp_live_key_id',
  PAYMENT_KEY_SECRET: 'rzp_live_key_secret',
  PAYOUT_KEY_ID: 'rzpx_live_key_id',
  PAYOUT_KEY_SECRET: 'rzpx_live_key_secret',
  PAYOUT_ACCOUNT_NUMBER: '2323230000000001',
  EMAIL_API_KEY: 're_live_key',
});

const fatalText = (config) => inspectConfiguration(config).fatal.join(' | ');

describe('production configuration safety', () => {
  it('accepts a fully configured production deployment', () => {
    const { fatal, warnings } = inspectConfiguration(safeProduction());
    expect(fatal).toEqual([]);
    expect(warnings).toEqual([]);
  });

  describe('live provider adapters must have been watched working', () => {
    /**
     * The newest rule in the file, and the one this whole phase turns on.
     *
     * An adapter can be written correctly against a vendor's documentation,
     * pass every test, and still be wrong — a field nested one level deeper
     * than the example, a header in a different case, an error code the docs do
     * not list. A unit test cannot find those, because it asserts the adapter
     * against the same assumption the adapter was built on.
     *
     * `PROVIDER_SANDBOX_VERIFIED` is a HUMAN ATTESTATION that somebody ran it
     * against the sandbox and watched what came back. Nothing in the code can
     * establish it, which is exactly why it is a boot gate.
     */
    it.each([
      ['payment', 'PAYMENT_PROVIDER', 'razorpay'],
      ['email', 'EMAIL_PROVIDER', 'resend'],
      ['payout', 'PAYOUT_PROVIDER', 'razorpayx'],
    ])('refuses to boot on an unverified %s adapter', (rail, variable, provider) => {
      const config = {
        ...safeProduction(),
        [variable]: provider,
        PROVIDER_SANDBOX_VERIFIED: ['payment', 'email', 'payout'].filter((r) => r !== rail),
      };

      expect(fatalText(config)).toMatch(new RegExp(variable));
      expect(fatalText(config)).toMatch(/sandbox/i);
    });

    it('boots once the rail is attested', () => {
      const config = {
        ...safeProduction(),
        PAYMENT_PROVIDER: 'razorpay',
        PROVIDER_SANDBOX_VERIFIED: ['payment', 'email', 'payout'],
      };

      expect(inspectConfiguration(config).fatal).toEqual([]);
    });

    /**
     * A MOCK rail needs no attestation — it is refused in production anyway,
     * by the registry, at the moment it would be used. Requiring a sandbox tick
     * for something that cannot run would be noise that teaches people to set
     * the flag without meaning it.
     */
    it('does not demand attestation for a mock rail', () => {
      const config = {
        ...safeProduction(),
        PAYMENT_PROVIDER: 'mock',
        PAYOUT_PROVIDER: 'mock',
        EMAIL_PROVIDER: 'mock',
        PROVIDER_SANDBOX_VERIFIED: [],
      };

      expect(fatalText(config)).not.toMatch(/sandbox/i);
    });

    it('demands each rail separately, so one tick cannot cover three', () => {
      const config = {
        ...safeProduction(),
        PAYMENT_PROVIDER: 'razorpay',
        PAYOUT_PROVIDER: 'razorpayx',
        EMAIL_PROVIDER: 'resend',
        PROVIDER_SANDBOX_VERIFIED: ['payment'],
      };

      const text = fatalText(config);
      expect(text).not.toMatch(/PAYMENT_PROVIDER.*sandbox/);
      expect(text).toMatch(/PAYOUT_PROVIDER/);
      expect(text).toMatch(/EMAIL_PROVIDER/);
    });

    it('treats an empty attestation list as no attestation', () => {
      const config = {
        ...safeProduction(),
        PAYMENT_PROVIDER: 'razorpay',
        PROVIDER_SANDBOX_VERIFIED: undefined,
      };

      expect(fatalText(config)).toMatch(/sandbox/i);
    });
  });

  describe('live provider credentials', () => {
    it.each([
      ['PAYMENT_KEY_ID'],
      ['PAYMENT_KEY_SECRET'],
    ])('refuses razorpay without %s', (variable) => {
      const config = { ...safeProduction(), PAYMENT_PROVIDER: 'razorpay', [variable]: undefined };
      expect(fatalText(config)).toMatch(new RegExp(variable));
    });

    it.each([
      ['PAYOUT_KEY_ID'],
      ['PAYOUT_KEY_SECRET'],
      ['PAYOUT_ACCOUNT_NUMBER'],
    ])('refuses razorpayx without %s', (variable) => {
      const config = { ...safeProduction(), PAYOUT_PROVIDER: 'razorpayx', [variable]: undefined };
      expect(fatalText(config)).toMatch(new RegExp(variable));
    });

    /**
     * A Razorpay TEST key in production takes "payments" that move no money:
     * every check passes, and orders ship unpaid. Fatal (B8).
     */
    it('refuses a Razorpay test-mode key in production', () => {
      const config = { ...safeProduction(), PAYMENT_KEY_ID: 'rzp_test_abcdefgh' };
      expect(fatalText(config)).toMatch(/TEST-mode key/);
    });

    describe('cashfree', () => {
      const cashfree = (overrides = {}) => ({
        ...safeProduction(),
        PAYMENT_PROVIDER: 'cashfree',
        PAYMENT_WEBHOOK_SECRET: undefined,
        CASHFREE_CLIENT_ID: 'cf-live-client-id',
        CASHFREE_CLIENT_SECRET: 'cf-live-client-secret-value',
        CASHFREE_ENVIRONMENT: 'production',
        ...overrides,
      });

      it.each([['CASHFREE_CLIENT_ID'], ['CASHFREE_CLIENT_SECRET']])('refuses cashfree without %s', (variable) => {
        expect(fatalText(cashfree({ [variable]: undefined }))).toMatch(new RegExp(variable));
      });

      it('refuses the Cashfree sandbox in production', () => {
        expect(fatalText(cashfree({ CASHFREE_ENVIRONMENT: 'sandbox' }))).toMatch(/CASHFREE_ENVIRONMENT is "sandbox"/);
      });

      it('does not ask for PAYMENT_WEBHOOK_SECRET (Cashfree signs with the client secret)', () => {
        expect(fatalText(cashfree())).not.toMatch(/PAYMENT_WEBHOOK_SECRET/);
      });

      /** Rule: the platform must never receive a vendor's sale money. */
      it('refuses production until Easy Split has been verified in the sandbox', () => {
        expect(fatalText(cashfree())).toMatch(/not been verified against the Cashfree sandbox/);
      });
    });

    it('accepts the live key it already had', () => {
      expect(fatalText(safeProduction())).not.toMatch(/TEST-mode key/);
    });

    it('does not apply the test-key rule outside production, where test keys belong', () => {
      const config = { ...safeProduction(), NODE_ENV: 'development', PAYMENT_KEY_ID: 'rzp_test_abcdefgh' };
      expect(inspectConfiguration(config).fatal.join('\n')).not.toMatch(/TEST-mode key/);
    });

    it('refuses resend without EMAIL_API_KEY', () => {
      const config = { ...safeProduction(), EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: undefined };
      expect(fatalText(config)).toMatch(/EMAIL_API_KEY/);
    });

    /**
     * A live gateway with no callback secret is already fatal for its own
     * reason — unauthenticated callbacks would let anyone mark an order paid —
     * and that rule predates this phase. Asserted here so the two checks are
     * known to coexist rather than one having replaced the other.
     */
    it('still refuses a live gateway with no webhook secret', () => {
      const config = {
        ...safeProduction(),
        PAYMENT_PROVIDER: 'razorpay',
        PAYMENT_WEBHOOK_SECRET: undefined,
      };

      expect(fatalText(config)).toMatch(/PAYMENT_WEBHOOK_SECRET/);
    });
  });

  describe('observability (Phase 7)', () => {
    /**
     * The same class as `RATE_LIMIT_MAX=100000`: a value `tests/setup.js` sets
     * so the suite can assert what was captured, which is catastrophic if it
     * reaches a deployment. An "error tracker" that is a 500-entry array in
     * process memory pages nobody and is discarded on every deploy — and
     * nothing downstream notices, which is what makes boot the last chance.
     */
    it('refuses the in-memory telemetry provider, which is the test value', () => {
      const config = { ...safeProduction(), TELEMETRY_PROVIDER: 'memory' };
      expect(fatalText(config)).toMatch(/TELEMETRY_PROVIDER/);
      expect(fatalText(config)).toMatch(/test-only/i);
    });

    /**
     * Warning, not fatal, and the line is where this module already draws it:
     * running without a tracker is DEGRADED — failures are still logged, still
     * structured, still correlated — not unsafe. Refusing to boot over it would
     * turn a monitoring gap into an outage.
     */
    it('warns about no tracker without refusing to boot', () => {
      const config = { ...safeProduction(), TELEMETRY_PROVIDER: 'noop' };
      const { fatal, warnings } = inspectConfiguration(config);

      expect(fatal).toEqual([]);
      expect(warnings.join(' | ')).toMatch(/TELEMETRY_PROVIDER/);
      expect(warnings.join(' | ')).toMatch(/page/i);
    });

    it('accepts the console provider as genuinely configured', () => {
      const config = { ...safeProduction(), TELEMETRY_PROVIDER: 'console' };
      expect(inspectConfiguration(config).warnings).toEqual([]);
    });

    /**
     * Not a privacy failure — the logger redacts secret-keyed fields at every
     * level — but a volume failure with a signal cost, and a silent one: nothing
     * behaves differently, so the only way it is noticed is a bill.
     */
    it('refuses debug logging in production', () => {
      const config = { ...safeProduction(), LOG_LEVEL: 'debug' };
      expect(fatalText(config)).toMatch(/LOG_LEVEL/);
    });

    it.each(['error', 'warn', 'info'])('permits LOG_LEVEL=%s', (level) => {
      const config = { ...safeProduction(), LOG_LEVEL: level };
      expect(inspectConfiguration(config).fatal).toEqual([]);
    });

    it('permits debug outside production, where volume costs nothing', () => {
      const config = { ...safeProduction(), NODE_ENV: 'development', LOG_LEVEL: 'debug' };
      expect(inspectConfiguration(config).fatal).toEqual([]);
    });
  });

  describe('CORS — the development default must not survive a deploy', () => {
    it('refuses the localhost origin that is the schema default', () => {
      const config = { ...safeProduction(), CORS_ORIGINS: ['http://localhost:5173'] };
      expect(fatalText(config)).toMatch(/CORS_ORIGINS/);
      expect(fatalText(config)).toMatch(/loopback|development/i);
    });

    it.each(['http://127.0.0.1:5173', 'http://0.0.0.0:3000', 'http://host.docker.internal'])(
      'refuses %s',
      (origin) => {
        expect(fatalText({ ...safeProduction(), CORS_ORIGINS: [origin] })).toMatch(/CORS_ORIGINS/);
      },
    );

    it('refuses a plain-HTTP origin, because the cookie is credentialed', () => {
      const config = { ...safeProduction(), CORS_ORIGINS: ['http://shop.example.com'] };
      expect(fatalText(config)).toMatch(/non-HTTPS/i);
    });

    it('refuses an empty allowlist rather than trusting nothing-and-everything', () => {
      expect(fatalText({ ...safeProduction(), CORS_ORIGINS: [] })).toMatch(/at least one/i);
    });

    it('refuses an entry that is not an absolute origin', () => {
      const config = { ...safeProduction(), CORS_ORIGINS: ['shop.example.com'] };
      expect(fatalText(config)).toMatch(/not a valid absolute origin/i);
    });

    it('accepts several legitimate origins', () => {
      const config = {
        ...safeProduction(),
        CORS_ORIGINS: ['https://shop.example.com', 'https://admin.example.com'],
      };
      expect(inspectConfiguration(config).fatal).toEqual([]);
    });
  });

  describe('cookies', () => {
    it('refuses an insecure cookie in production', () => {
      const config = { ...safeProduction(), COOKIE_SECURE: false, COOKIE_SAME_SITE: 'lax' };
      expect(fatalText(config)).toMatch(/COOKIE_SECURE/);
    });

    it('refuses SameSite=None without Secure in EVERY environment', () => {
      // Not a production-only rule: browsers discard the cookie either way, so
      // a developer would spend a day debugging "logged out on reload".
      const config = {
        ...safeProduction(),
        NODE_ENV: 'development',
        COOKIE_SAME_SITE: 'none',
        COOKIE_SECURE: false,
      };
      expect(fatalText(config)).toMatch(/COOKIE_SAME_SITE=none/);
    });
  });

  describe('secrets', () => {
    it('refuses one secret doing two jobs', () => {
      const shared = 'the-same-secret-used-for-both-at-least-32-chars';
      const config = {
        ...safeProduction(),
        JWT_ACCESS_SECRET: shared,
        JWT_REFRESH_SECRET: shared,
      };
      expect(fatalText(config)).toMatch(/JWT_ACCESS_SECRET and JWT_REFRESH_SECRET/);
    });

    it('applies the JWT rule outside production too', () => {
      const shared = 'the-same-secret-used-for-both-at-least-32-chars';
      const config = {
        NODE_ENV: 'test',
        JWT_ACCESS_SECRET: shared,
        JWT_REFRESH_SECRET: shared,
        COOKIE_SAME_SITE: 'lax',
        COOKIE_SECURE: false,
      };
      expect(inspectConfiguration(config).fatal).toHaveLength(1);
    });

    it('refuses a live payment gateway with no callback secret', () => {
      // Without it, anyone who can reach the webhook can mark an order paid.
      const config = { ...safeProduction(), PAYMENT_WEBHOOK_SECRET: undefined };
      expect(fatalText(config)).toMatch(/PAYMENT_WEBHOOK_SECRET/);
    });

    it('does not demand a webhook secret while the gateway is the mock', () => {
      const config = {
        ...safeProduction(),
        PAYMENT_PROVIDER: 'mock',
        PAYMENT_WEBHOOK_SECRET: undefined,
      };
      expect(inspectConfiguration(config).fatal).toEqual([]);
    });
  });

  describe('database', () => {
    it.each([
      'mongodb://localhost:27017/marketplace',
      'mongodb://127.0.0.1:27017/marketplace',
      'mongodb://user:pass@localhost:27017/marketplace',
    ])('refuses a loopback URI: %s', (uri) => {
      expect(fatalText({ ...safeProduction(), MONGODB_URI: uri })).toMatch(/MONGODB_URI/);
    });

    it('does not mistake a remote host that merely contains "localhost"', () => {
      // A naive `includes('localhost')` would refuse to boot on this.
      const config = {
        ...safeProduction(),
        MONGODB_URI: 'mongodb+srv://u:p@localhost-cluster.abcde.mongodb.net/db',
      };
      expect(inspectConfiguration(config).fatal).toEqual([]);
    });
  });

  describe('rate limiting — the test override must stay test-only', () => {
    it("refuses the harness's own RATE_LIMIT_MAX in production", () => {
      // tests/setup.js sets exactly this value. Copied into a production
      // dashboard it would switch rate limiting off with no log line.
      const config = { ...safeProduction(), RATE_LIMIT_MAX: 100_000 };
      expect(fatalText(config)).toMatch(/RATE_LIMIT_MAX exceeds the production ceiling/);
    });

    it('refuses a test-scale AUTH_RATE_LIMIT_MAX', () => {
      const config = { ...safeProduction(), AUTH_RATE_LIMIT_MAX: 100_000 };
      expect(fatalText(config)).toMatch(/AUTH_RATE_LIMIT_MAX/);
    });

    it('refuses a test-scale SEARCH_RATE_LIMIT_MAX', () => {
      const config = { ...safeProduction(), SEARCH_RATE_LIMIT_MAX: 100_000 };
      expect(fatalText(config)).toMatch(/SEARCH_RATE_LIMIT_MAX/);
    });

    it('leaves every realistic operating value alone', () => {
      const config = {
        ...safeProduction(),
        RATE_LIMIT_MAX: PRODUCTION_CEILINGS.RATE_LIMIT_MAX,
        AUTH_RATE_LIMIT_MAX: PRODUCTION_CEILINGS.AUTH_RATE_LIMIT_MAX,
      };
      expect(inspectConfiguration(config).fatal).toEqual([]);
    });
  });

  describe('push is degraded rather than fatal', () => {
    it('WARNS about a mock push provider rather than refusing to boot', () => {
      // Push is an ENHANCEMENT. The in-app inbox always works, so an
      // unconfigured transport must never be able to stop a deploy.
      const { fatal, warnings } = inspectConfiguration({
        ...safeProduction(),
        PUSH_PROVIDER: 'mock',
      });

      expect(fatal).toEqual([]);
      expect(warnings.join(' ')).toMatch(/PUSH_PROVIDER/);
      expect(warnings.join(' ')).toMatch(/REFUSED in production/);
    });

    it('warns when a real push provider has no credential', () => {
      const { fatal, warnings } = inspectConfiguration({
        ...safeProduction(),
        PUSH_PROVIDER: 'expo',
        PUSH_PROVIDER_SECRET: undefined,
      });

      expect(fatal).toEqual([]);
      // SKIPPED is the honest outcome, not a run of failures.
      expect(warnings.join(' ')).toMatch(/PUSH_PROVIDER_SECRET/);
      expect(warnings.join(' ')).toMatch(/SKIPPED/);
    });

    it('never echoes the push credential', () => {
      const { fatal, warnings } = inspectConfiguration({
        ...safeProduction(),
        PUSH_PROVIDER: 'expo',
        PUSH_PROVIDER_SECRET: 'the-real-expo-access-token-nobody-should-see',
      });

      const everything = [...fatal, ...warnings].join(' | ');
      expect(everything).not.toContain('the-real-expo-access-token');
    });
  });

  describe('degraded rather than dead', () => {
    it('WARNS about a mock payout provider rather than refusing to boot', () => {
      // Payouts already refuse at the point money would move. Failing the boot
      // would take browsing, the vendor console and admin down with them.
      const { fatal, warnings } = inspectConfiguration({
        ...safeProduction(),
        PAYOUT_PROVIDER: 'mock',
      });
      expect(fatal).toEqual([]);
      expect(warnings.join(' ')).toMatch(/PAYOUT_PROVIDER/);
    });

    it('warns about a mock payment provider, unconfigured email, and missing peripheral secrets', () => {
      const { fatal, warnings } = inspectConfiguration({
        ...safeProduction(),
        PAYMENT_PROVIDER: 'mock',
        PAYMENT_WEBHOOK_SECRET: undefined,
        EMAIL_PROVIDER: 'mock',
        PAYOUT_FINGERPRINT_SECRET: undefined,
        ADS_PLACEMENT_SECRET: undefined,
        SHIPPING_CREDENTIALS_KEY: undefined,
      });
      expect(fatal).toEqual([]);
      expect(warnings.join(' ')).toMatch(/PAYMENT_PROVIDER/);
      expect(warnings.join(' ')).toMatch(/PAYOUT_FINGERPRINT_SECRET/);
      expect(warnings.join(' ')).toMatch(/ADS_PLACEMENT_SECRET/);
      expect(warnings.join(' ')).toMatch(/SHIPPING_CREDENTIALS_KEY/);
      expect(warnings.join(' ')).toMatch(/Email is not configured/);
    });
  });

  describe('no message ever echoes a value', () => {
    it('names the variable and the rule, never the secret', () => {
      const secrets = [
        'mongodb+srv://admin:hunter2@cluster0.abcde.mongodb.net/db',
        'the-real-production-signing-key-nobody-should-see',
        'http://localhost:5173',
      ];

      const { fatal, warnings } = inspectConfiguration({
        ...safeProduction(),
        NODE_ENV: 'production',
        MONGODB_URI: secrets[0].replace('cluster0.abcde.mongodb.net', 'localhost'),
        JWT_ACCESS_SECRET: secrets[1],
        JWT_REFRESH_SECRET: secrets[1],
        CORS_ORIGINS: [secrets[2]],
        COOKIE_SECURE: false,
      });

      const everything = [...fatal, ...warnings].join('\n');

      // A boot log reaches a dashboard, a log drain and pasted support tickets.
      expect(everything).not.toContain('hunter2');
      expect(everything).not.toContain(secrets[1]);
      expect(everything).not.toContain('localhost:5173');

      // …while still saying enough to fix it.
      expect(everything).toMatch(/MONGODB_URI/);
      expect(everything).toMatch(/JWT_ACCESS_SECRET/);
      expect(everything).toMatch(/CORS_ORIGINS/);
      expect(everything).toMatch(/COOKIE_SECURE/);
    });
  });

  describe('non-production environments', () => {
    it('applies only the two cross-environment rules', () => {
      // Otherwise every developer would have to configure a production CORS
      // allowlist and an HTTPS cookie to run the app locally.
      const { fatal, warnings } = inspectConfiguration({
        NODE_ENV: 'development',
        CORS_ORIGINS: ['http://localhost:5173'],
        COOKIE_SECURE: false,
        COOKIE_SAME_SITE: 'lax',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/marketplace',
        JWT_ACCESS_SECRET: 'dev-access-secret-at-least-32-characters!!',
        JWT_REFRESH_SECRET: 'dev-refresh-secret-at-least-32-characters!',
        RATE_LIMIT_MAX: 100_000,
        AUTH_RATE_LIMIT_MAX: 100_000,
        SEARCH_RATE_LIMIT_MAX: 100_000,
        PAYMENT_PROVIDER: 'mock',
        PAYOUT_PROVIDER: 'mock',
        EMAIL_PROVIDER: 'mock',
      });

      expect(fatal).toEqual([]);
      expect(warnings).toEqual([]);
    });
  });
});
