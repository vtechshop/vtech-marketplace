import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import resend from '../../src/services/notification/providers/resend.provider.js';
import { SEND_STATUS } from '../../src/services/notification/provider.contract.js';
import { FAILURE_KIND } from '../../src/constants/notifications.js';
import { availableEmailProviders } from '../../src/services/notification/providers/index.js';
import {
  capturedEvents,
  clearCapturedEvents,
} from '../../src/observability/providers/memory.provider.js';

/**
 * ==========================================================================
 *  RESEND EMAIL ADAPTER
 * ==========================================================================
 *
 * The whole file is about ONE distinction, because it is the one that costs
 * money and reputation when it is wrong:
 *
 *   PERMANENT   never retried. The address is invalid, the key is revoked.
 *               Retrying wastes attempts and teaches the provider that this
 *               sender mails bad addresses — which is how a domain's
 *               deliverability is destroyed, irreversibly.
 *
 *   TRANSIENT   retried on the service's schedule. A 429 or a 5xx.
 *
 *   UNKNOWN     parked for a human, NEVER retried automatically. Nobody knows
 *               whether the message was accepted, and guessing double-sends.
 *
 * Not verified against Resend — see the header of the adapter, and
 * `PROVIDER_SANDBOX_VERIFIED`.
 */

const API_KEY = 're_test_abcdefghijkl';

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const mockFetch = (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl);

const timeoutFetch = () =>
  mockFetch((_url, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }),
  );

const message = (overrides = {}) => ({
  to: 'customer@example.com',
  subject: 'Your order is confirmed',
  text: 'Order MP-1 is confirmed.',
  html: '<p>Order MP-1 is confirmed.</p>',
  idempotencyKey: 'delivery-65f0c0ffee0c0ffee0c0ffe1',
  notificationId: '65f0c0ffee0c0ffee0c0ffe2',
  ...overrides,
});

beforeEach(() => clearCapturedEvents());
afterEach(() => vi.restoreAllMocks());

describe('registration', () => {
  it('is registered and satisfies the contract', () => {
    expect(availableEmailProviders()).toContain('resend');
    expect(typeof resend.send).toBe('function');
  });

  /**
   * The contract makes `verify` optional, and omitting it is the honest choice:
   * Resend's retrieve endpoint needs the id a timed-out request never returned.
   * An UNKNOWN delivery therefore waits for a human rather than being resolved
   * by a guess dressed up as a check.
   */
  it('declares no verify(), because Resend cannot answer the question it asks', () => {
    expect(resend.verify).toBeUndefined();
  });
});

describe('a successful delivery', () => {
  it('reports SENT with the provider reference', async () => {
    mockFetch(async () => jsonResponse(200, { id: 'resend-msg-1' }));

    const result = await resend.send(message());

    expect(result.status).toBe(SEND_STATUS.SENT);
    expect(result.providerReference).toBe('resend-msg-1');
  });

  it('sends the sender, recipient and both bodies', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'm1' }));

    await resend.send(message());

    const [url, options] = fetchSpy.mock.calls[0];
    const body = JSON.parse(options.body);

    expect(url).toBe('https://api.resend.com/emails');
    expect(options.headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(body.from).toBe('notifications@marketplace.test');
    expect(body.to).toEqual(['customer@example.com']);
    expect(body.subject).toBe('Your order is confirmed');
    expect(body.html).toContain('MP-1');
    expect(body.text).toContain('MP-1');
  });

  /**
   * The only thing standing between a timeout and a duplicate email. Derived
   * from the delivery id by the service and identical on every retry — the
   * contract forbids the provider generating its own.
   */
  it('passes the service’s idempotency key through unchanged', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'm1' }));

    await resend.send(message({ idempotencyKey: 'delivery-abc' }));

    const [, options] = fetchSpy.mock.calls[0];
    expect(options.headers['Idempotency-Key']).toBe('delivery-abc');
  });

  it('omits an absent html or text body rather than sending an empty one', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'm1' }));

    await resend.send(message({ html: undefined }));

    const body = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(body).not.toHaveProperty('html');
    expect(body.text).toBeDefined();
  });
});

describe('transient failures are retried by the service', () => {
  it('classifies a 429 as TRANSIENT — "slow down" must never become "never"', async () => {
    mockFetch(async () => jsonResponse(429, { message: 'Too many requests' }));

    const result = await resend.send(message());

    expect(result.status).toBe(SEND_STATUS.FAILED);
    expect(result.failureKind).toBe(FAILURE_KIND.TRANSIENT);
  });

  it.each([500, 502, 503])('classifies a %i as TRANSIENT', async (status) => {
    mockFetch(async () => jsonResponse(status, {}));

    const result = await resend.send(message());

    expect(result.status).toBe(SEND_STATUS.FAILED);
    expect(result.failureKind).toBe(FAILURE_KIND.TRANSIENT);
  });

  /**
   * ONE attempt at this level. The delivery service owns the retry schedule,
   * the attempt ceiling and the lease, and it PERSISTS its decision so a crash
   * between attempts does not lose the count. A retry loop here would multiply
   * with that one — three service attempts times three local ones is nine
   * messages to a provider that is already rate-limiting us.
   */
  it('does not retry internally, so the two retry policies cannot multiply', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(503, {}));

    await resend.send(message());

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('permanent failures are never retried', () => {
  it.each([
    ['validation_error', 400],
    ['invalid_to_address', 422],
    ['restricted_api_key', 403],
    ['not_found', 404],
  ])('classifies %s as PERMANENT', async (name, status) => {
    mockFetch(async () => jsonResponse(status, { name, message: 'rejected' }));

    const result = await resend.send(message());

    expect(result.status).toBe(SEND_STATUS.FAILED);
    expect(result.failureKind).toBe(FAILURE_KIND.PERMANENT);
  });

  it('classifies a revoked key as PERMANENT rather than retrying into a wall', async () => {
    mockFetch(async () => jsonResponse(401, { message: 'API key is invalid' }));

    const result = await resend.send(message());

    expect(result.failureKind).toBe(FAILURE_KIND.PERMANENT);
  });

  it('carries the provider’s own message, which is what makes a failure useful', async () => {
    mockFetch(async () =>
      jsonResponse(422, { name: 'invalid_to_address', message: 'recipient domain does not exist' }),
    );

    const result = await resend.send(message());

    expect(result.failure).toMatch(/invalid_to_address|recipient domain/i);
  });
});

describe('timeouts are UNKNOWN, never FAILED', () => {
  /**
   * The rule that stops a duplicate email. A timed-out send may have been
   * accepted; the service parks UNKNOWN for a human rather than retrying.
   */
  it('reports a timeout as UNKNOWN', async () => {
    timeoutFetch();

    const result = await resend.send(message());

    expect(result.status).toBe(SEND_STATUS.UNKNOWN);
    expect(result.failureKind).toBe(FAILURE_KIND.UNKNOWN);
    expect(result.failure).toMatch(/did not answer in time/i);
  });

  it('reports a network error as UNKNOWN', async () => {
    mockFetch(async () => {
      throw new TypeError('fetch failed');
    });

    const result = await resend.send(message());

    expect(result.status).toBe(SEND_STATUS.UNKNOWN);
    expect(result.failureKind).toBe(FAILURE_KIND.UNKNOWN);
  });

  it('bounds how long it waits, so a stuck provider cannot hold the worker', async () => {
    timeoutFetch();

    const started = Date.now();
    await resend.send(message());

    expect(Date.now() - started).toBeLessThan(9_500);
  });
});

describe('it returns results rather than throwing', () => {
  /**
   * The contract's most important rule. Throwing collapses PERMANENT,
   * TRANSIENT and UNKNOWN into UNKNOWN — and UNKNOWN is the most expensive of
   * the three, because nothing recovers it without a person.
   */
  it.each([
    ['a rejection', async () => jsonResponse(422, { name: 'validation_error' })],
    ['a rate limit', async () => jsonResponse(429, {})],
    ['an outage', async () => jsonResponse(503, {})],
    ['a malformed body', async () => new Response('<html>oops</html>', { status: 502 })],
  ])('does not throw on %s', async (_label, impl) => {
    mockFetch(impl);
    await expect(resend.send(message())).resolves.toBeDefined();
  });

  it('reports a missing sender identity as a permanent failure, not an exception', async () => {
    const saved = process.env.EMAIL_FROM;
    delete process.env.EMAIL_FROM;
    vi.resetModules();

    try {
      const fresh = (await import('../../src/services/notification/providers/resend.provider.js'))
        .default;

      const result = await fresh.send(message());
      expect(result.status).toBe(SEND_STATUS.FAILED);
      expect(result.failureKind).toBe(FAILURE_KIND.PERMANENT);
      expect(result.failure).toMatch(/EMAIL_FROM/);
    } finally {
      process.env.EMAIL_FROM = saved;
      vi.resetModules();
    }
  });

  it('reports a missing API key as a permanent failure, not an exception', async () => {
    const saved = process.env.EMAIL_API_KEY;
    delete process.env.EMAIL_API_KEY;
    vi.resetModules();

    try {
      const fresh = (await import('../../src/services/notification/providers/resend.provider.js'))
        .default;

      const result = await fresh.send(message());
      expect(result.status).toBe(SEND_STATUS.FAILED);
      expect(result.failureKind).toBe(FAILURE_KIND.PERMANENT);
      expect(result.failure).toMatch(/EMAIL_API_KEY/);
    } finally {
      process.env.EMAIL_API_KEY = saved;
      vi.resetModules();
    }
  });
});

describe('secrets and message content never leak', () => {
  it('keeps the API key out of every log and telemetry event', async () => {
    mockFetch(async () => jsonResponse(401, { message: `key ${API_KEY} is invalid` }));

    await resend.send(message());

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain(API_KEY);
    expect(printed).not.toContain(`Bearer ${API_KEY}`);
  });

  /**
   * The contract forbids a provider logging or echoing the message body: it
   * carries the recipient's order details, and a provider module is the wrong
   * place for them.
   */
  it('never logs the recipient or the message body', async () => {
    mockFetch(async () => jsonResponse(500, {}));

    await resend.send(
      message({
        to: 'private.person@example.com',
        subject: 'Your order MP-SECRET-1',
        html: '<p>Delivered to 42 Private Road</p>',
      }),
    );

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain('private.person@example.com');
    expect(printed).not.toContain('MP-SECRET-1');
    expect(printed).not.toContain('42 Private Road');
  });

  it('does not return the message body in a failure result', async () => {
    mockFetch(async () => jsonResponse(422, { name: 'validation_error' }));

    const result = await resend.send(message({ html: '<p>42 Private Road</p>' }));

    expect(JSON.stringify(result)).not.toContain('42 Private Road');
  });
});
