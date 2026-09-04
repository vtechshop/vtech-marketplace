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
  ADS_PLACEMENT_SECRET: 'an-ads-placement-secret',
  EMAIL_PROVIDER: 'ses',
  EMAIL_FROM: 'no-reply@example.com',
  // Phase P. A fully configured deployment now includes a push transport.
  PUSH_PROVIDER: 'expo',
  PUSH_PROVIDER_SECRET: 'a-push-provider-token',
});

const fatalText = (config) => inspectConfiguration(config).fatal.join(' | ');

describe('production configuration safety', () => {
  it('accepts a fully configured production deployment', () => {
    const { fatal, warnings } = inspectConfiguration(safeProduction());
    expect(fatal).toEqual([]);
    expect(warnings).toEqual([]);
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
      });
      expect(fatal).toEqual([]);
      expect(warnings.join(' ')).toMatch(/PAYMENT_PROVIDER/);
      expect(warnings.join(' ')).toMatch(/PAYOUT_FINGERPRINT_SECRET/);
      expect(warnings.join(' ')).toMatch(/ADS_PLACEMENT_SECRET/);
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
