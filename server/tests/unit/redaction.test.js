import { describe, it, expect } from 'vitest';
import { redact, redactContext, isSecretKey, REDACTED } from '../../src/observability/redact.js';

/**
 * ==========================================================================
 *  NO SECRET LEAKAGE (Phase 7)
 * ==========================================================================
 *
 * A log drain is one of the most widely-read artefacts a deployment produces.
 * It goes to Render's dashboard, to whatever ingests it, into support tickets
 * pasted by whoever is debugging, and — once telemetry is wired — into a
 * third-party error tracker with its own retention policy and its own breach
 * history.
 *
 * The services are already careful; `payout.service.js` carries the comment
 * "never the payload — it carries a beneficiary token". This suite is what
 * makes that care survive the next author, who will not read the comment.
 *
 * The tests below are written as the leak, not as the API: each one describes
 * something that would end up published, and asserts it does not.
 */

describe('secret-keyed fields never reach a log line', () => {
  /**
   * The names are listed rather than generated, so adding a field to the deny
   * list is a deliberate act with a test beside it — and so that removing one
   * fails here rather than silently widening what gets printed.
   */
  const SECRETS = [
    ['password', 'hunter2'],
    ['passwordHash', '$2b$10$abcdefghijklmnop'],
    ['refreshToken', 'eyJhbGciOiJIUzI1NiJ9.payload.signature'],
    ['accessToken', 'eyJhbGciOiJIUzI1NiJ9.other.sig'],
    ['token_hash', 'deadbeef'],
    ['authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9'],
    ['cookie', 'refreshToken=abc; Path=/'],
    ['JWT_ACCESS_SECRET', 'test-access-secret-at-least-32-characters'],
    ['clientSecret', 'cs_live_abcdef'],
    ['apiKey', 'sk_live_51H'],
    ['x-razorpay-signature', 'a1b2c3'],
    ['hmac', 'a1b2c3'],
    ['otp', '482913'],
    ['accountNumber', '000123456789'],
    ['ifsc', 'HDFC0001234'],
    ['upiId', 'someone@okhdfcbank'],
    ['beneficiaryToken', 'ben_live_9f8e'],
    ['cardNumber', '4111111111111111'],
    ['cvv', '123'],
    ['pan', 'ABCDE1234F'],
  ];

  for (const [key, value] of SECRETS) {
    it(`redacts ${key}`, () => {
      const output = redactContext({ [key]: value });

      expect(output[key]).toBe(REDACTED);
      expect(JSON.stringify(output)).not.toContain(value);
    });
  }

  it('matches on the key regardless of case, hyphens or spacing', () => {
    const output = redactContext({
      'X-Refresh-Token': 'a',
      REFRESH_TOKEN: 'b',
      'refresh token': 'c',
      RefreshToken: 'd',
    });

    expect(Object.values(output)).toEqual([REDACTED, REDACTED, REDACTED, REDACTED]);
  });

  it('redacts a secret nested inside an object, an array, and both', () => {
    const output = redactContext({
      provider: {
        request: { headers: { authorization: 'Bearer leaked' } },
      },
      attempts: [{ password: 'first' }, { password: 'second' }],
      deep: { a: { b: { c: { token: 'buried' } } } },
    });

    expect(output.provider.request.headers.authorization).toBe(REDACTED);
    expect(output.attempts[0].password).toBe(REDACTED);
    expect(output.attempts[1].password).toBe(REDACTED);
    expect(output.deep.a.b.c.token).toBe(REDACTED);
    expect(JSON.stringify(output)).not.toMatch(/leaked|first|second|buried/);
  });

  /**
   * The failure this is really about.
   *
   * Nobody writes `logger.error('x', { password })`. What they write is
   * `logger.error('provider rejected', { response })` — and the provider's
   * response echoes back the request it was sent, credentials included. That is
   * how a bank token reaches a dashboard, and it is why redaction has to be
   * structural rather than a rule about what to pass.
   */
  it('survives the realistic case: a provider response echoing its own request', () => {
    const providerResponse = {
      status: 'FAILED',
      code: 'INVALID_BENEFICIARY',
      request: {
        amount: 125_000,
        beneficiary: { accountNumber: '000123456789', ifsc: 'HDFC0001234' },
        headers: { Authorization: 'Bearer sk_live_realkey', 'X-Signature': 'abc123' },
      },
    };

    const printed = JSON.stringify(redactContext({ providerResponse }));

    expect(printed).not.toContain('000123456789');
    expect(printed).not.toContain('HDFC0001234');
    expect(printed).not.toContain('sk_live_realkey');
    expect(printed).not.toContain('abc123');

    // …while everything that makes the line useful is still there.
    expect(printed).toContain('INVALID_BENEFICIARY');
    expect(printed).toContain('125000');
  });

  it('leaves ordinary diagnostic fields alone', () => {
    const context = {
      orderId: '65f0c0ffee0c0ffee0c0ffe1',
      paymentId: '65f0c0ffee0c0ffee0c0ffe2',
      provider: 'mock',
      amount: 49_900,
      attempts: 3,
      failure: 'PAYMENT_FAILURE',
      message: 'Gateway returned 502',
    };

    expect(redactContext(context)).toEqual(context);
  });
});

describe('the redactor cannot be the thing that breaks a request', () => {
  /**
   * `auditLog.service.js` has already been bitten by a circular structure: it
   * compares with `JSON.stringify`, which throws on a cycle, and the audit
   * entry is silently lost. A logger that threw on the same input would be
   * worse — it runs on the error path, so the throw would replace a handled
   * failure with an unhandled one.
   */
  it('handles a circular structure without throwing', () => {
    const node = { name: 'a' };
    node.self = node;
    node.children = [{ parent: node }];

    const output = redact(node);

    expect(output.name).toBe('a');
    expect(output.self).toBe('[circular]');
    expect(() => JSON.stringify(output)).not.toThrow();
  });

  it('bounds depth, array length, key count and string length', () => {
    let deep = { end: 'bottom' };
    for (let i = 0; i < 20; i += 1) deep = { nested: deep };

    expect(JSON.stringify(redact(deep))).toContain('[depth limit]');

    const longArray = redact(Array.from({ length: 100 }, (_, i) => i));
    expect(longArray).toHaveLength(21);
    expect(longArray.at(-1)).toBe('[+80 more]');

    const wide = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]));
    expect(redact(wide)['[truncated]']).toBe('30 more keys');

    const long = redact('x'.repeat(5_000));
    expect(long.length).toBeLessThan(2_100);
    expect(long).toContain('+3000 chars');
  });

  it('does not mutate what it was given', () => {
    const original = { password: 'hunter2', keep: 1 };
    const copy = { ...original };

    redactContext(original);

    expect(original).toEqual(copy);
  });

  it('renders values a JSON logger would otherwise mangle', () => {
    const error = new TypeError('cannot read property of undefined');

    expect(redact(error)).toEqual({
      name: 'TypeError',
      message: 'cannot read property of undefined',
    });
    expect(redact(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01-01T00:00:00.000Z');
    expect(redact(undefined)).toBeUndefined();
    expect(redact(null)).toBeNull();
    expect(redact(() => {})).toBe('[function]');
    expect(redact(10n)).toBe('10n');
  });

  it('refuses a context that is not an object rather than inventing one', () => {
    expect(redactContext(undefined)).toBeUndefined();
    expect(redactContext('a string')).toBeUndefined();
    expect(redactContext([1, 2])).toBeUndefined();
  });
});

describe('isSecretKey', () => {
  it('is a substring match, so prefixed and suffixed names are covered', () => {
    expect(isSecretKey('token')).toBe(true);
    expect(isSecretKey('providerToken')).toBe(true);
    expect(isSecretKey('token_expires_at')).toBe(true);

    expect(isSecretKey('orderId')).toBe(false);
    expect(isSecretKey('status')).toBe(false);
  });

  /**
   * Over-matching is the intended failure direction and is asserted so that
   * nobody "fixes" it later: a redacted field that did not need redacting costs
   * a debugging session, a leaked one costs a credential rotation.
   */
  it('over-matches rather than under-matches', () => {
    expect(isSecretKey('tokenCount')).toBe(true);
    expect(isSecretKey('sessionCount')).toBe(true);
  });
});
