import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  providerRequest,
  providerFailureMessage,
  CALL_OUTCOME,
} from '../../src/services/providerHttp.js';
import { runWithContext } from '../../src/observability/context.js';
import {
  capturedEvents,
  clearCapturedEvents,
} from '../../src/observability/providers/memory.provider.js';

/**
 * ==========================================================================
 *  THE OUTBOUND CALL EVERY PROVIDER MAKES
 * ==========================================================================
 *
 * This is the module three payment/payout/email adapters are about to depend
 * on, so its classification table is the thing to get right. The distinction it
 * exists to preserve:
 *
 *   FAILED   the vendor refused. Safe to give the money back / retry cleanly.
 *   UNKNOWN  nobody knows whether the work happened. NEVER retry blindly.
 *
 * Collapsing those two is how a seller gets paid twice, or never.
 */

/** Replace global fetch with a scripted response. */
function mockFetch(impl) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(impl);
}

/**
 * 204 and 205 may not carry a body — the `Response` constructor throws if one
 * is given — so a status without content gets a null body rather than an empty
 * JSON object.
 */
const jsonResponse = (status, body) =>
  status === 204 || status === 205
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

beforeEach(() => clearCapturedEvents());
afterEach(() => vi.restoreAllMocks());

describe('classification', () => {
  it.each([200, 201, 202, 204])('treats %i as SUCCESS', async (status) => {
    mockFetch(async () => jsonResponse(status, { id: 'x' }));

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.SUCCESS);
    expect(result.status).toBe(status);
  });

  it.each([500, 502, 503, 504])('treats %i as TRANSIENT — the vendor is having a bad day', async (status) => {
    mockFetch(async () => jsonResponse(status, { error: { description: 'upstream' } }));

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.TRANSIENT);
  });

  it.each([408, 429])('treats %i as TRANSIENT — an explicit "not yet"', async (status) => {
    mockFetch(async () => jsonResponse(status, {}));

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.TRANSIENT);
  });

  /**
   * The important half of the 4xx rule. A 400 means OUR request was wrong;
   * sending it again produces the same answer and burns an attempt budget that
   * a genuinely transient failure might have needed.
   */
  it.each([400, 401, 403, 404, 409, 422])('treats %i as PERMANENT — our request was wrong', async (status) => {
    mockFetch(async () => jsonResponse(status, { error: { description: 'bad request' } }));

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.PERMANENT);
  });
});

describe('timeouts are UNKNOWN, never FAILED', () => {
  /**
   * THE RULE THE WHOLE MODULE EXISTS FOR.
   *
   * A payout that timed out may have moved money. FAILED invites a retry that
   * pays twice; SUCCEEDED means a seller is never paid. The honest answer is
   * that nobody knows.
   */
  it('reports a timeout as UNKNOWN', async () => {
    mockFetch((_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    );

    const result = await providerRequest({
      url: 'https://vendor.test/slow',
      provider: 'v',
      operation: 'transfer',
      timeoutMs: 50,
    });

    expect(result.outcome).toBe(CALL_OUTCOME.UNKNOWN);
    expect(result.error).toBe('timeout');
    expect(result.status).toBeNull();
  });

  it('aborts rather than hanging, so a stuck vendor cannot freeze a worker', async () => {
    mockFetch((_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    );

    const started = Date.now();
    await providerRequest({
      url: 'https://vendor.test/slow',
      provider: 'v',
      operation: 'o',
      timeoutMs: 100,
    });

    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('reports a network error as UNKNOWN — a reset may have arrived after the work', async () => {
    mockFetch(async () => {
      const error = new Error('socket hang up');
      error.name = 'TypeError';
      throw error;
    });

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.UNKNOWN);
  });

  /**
   * Not retried, no matter how many attempts were allowed. Retrying an unknown
   * is how a payout is sent twice; where a retry is safe, the vendor's
   * idempotency key makes it safe, and that judgement belongs to the adapter.
   */
  it('never retries a timeout, even when attempts remain', async () => {
    const fetchSpy = mockFetch((_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    );

    await providerRequest({
      url: 'https://vendor.test/slow',
      provider: 'v',
      operation: 'o',
      timeoutMs: 50,
      attempts: 3,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('retries', () => {
  it('does not retry by default — one attempt means one attempt', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(503, {}));

    await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('retries a transient failure when asked, and stops at the limit', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(503, {}));

    const result = await providerRequest({
      url: 'https://vendor.test/a',
      provider: 'v',
      operation: 'o',
      attempts: 3,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(result.outcome).toBe(CALL_OUTCOME.TRANSIENT);
  });

  it('stops retrying the moment it succeeds', async () => {
    let calls = 0;
    const fetchSpy = mockFetch(async () => {
      calls += 1;
      return calls < 2 ? jsonResponse(503, {}) : jsonResponse(200, { ok: true });
    });

    const result = await providerRequest({
      url: 'https://vendor.test/a',
      provider: 'v',
      operation: 'o',
      attempts: 5,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.outcome).toBe(CALL_OUTCOME.SUCCESS);
    expect(result.body).toEqual({ ok: true });
  });

  it('never retries a permanent failure — the same wrong request gets the same answer', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(400, {}));

    await providerRequest({
      url: 'https://vendor.test/a',
      provider: 'v',
      operation: 'o',
      attempts: 5,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('it returns results and does not throw', () => {
  /**
   * All three provider contracts in this repository require an adapter to
   * return failures rather than throw — a throw is mapped to UNKNOWN, which
   * loses the difference between "definitely refused" and "nobody knows".
   */
  it('never throws, whatever the vendor does', async () => {
    mockFetch(async () => {
      throw new Error('DNS exploded');
    });

    await expect(
      providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' }),
    ).resolves.toBeDefined();
  });

  it('survives a non-JSON body, such as a load balancer error page', async () => {
    mockFetch(async () => new Response('<html>503 Service Unavailable</html>', { status: 503 }));

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.TRANSIENT);
    expect(result.body).toBeNull();
    expect(result.raw).toContain('503');
  });

  it('survives an empty body', async () => {
    mockFetch(async () => new Response(null, { status: 204 }));

    const result = await providerRequest({ url: 'https://vendor.test/a', provider: 'v', operation: 'o' });

    expect(result.outcome).toBe(CALL_OUTCOME.SUCCESS);
    expect(result.body).toBeNull();
  });
});

describe('what it sends and what it records', () => {
  it('passes headers and a JSON body through unchanged', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, {}));

    await providerRequest({
      url: 'https://vendor.test/orders',
      method: 'POST',
      headers: { Authorization: 'Basic key', 'X-Payout-Idempotency': 'payout-1' },
      body: { amount: 49_900 },
      provider: 'v',
      operation: 'create',
    });

    const [, options] = fetchSpy.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(options.headers.Authorization).toBe('Basic key');
    expect(options.headers['X-Payout-Idempotency']).toBe('payout-1');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(options.body)).toEqual({ amount: 49_900 });
  });

  /**
   * The request carries an API key in its headers and the response can echo it
   * back; the body can carry a beneficiary account number. Status, outcome and
   * duration are what an operator needs and all that is safe to keep.
   */
  it('never logs the request or the response body', async () => {
    mockFetch(async () =>
      jsonResponse(400, { error: { description: 'bad' }, account_number: '000123456789' }),
    );

    await providerRequest({
      url: 'https://vendor.test/a',
      method: 'POST',
      headers: { Authorization: 'Basic c2VjcmV0LWtleQ==' },
      body: { account_number: '000123456789', ifsc: 'HDFC0001234' },
      provider: 'razorpayx',
      operation: 'transfer',
    });

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain('000123456789');
    expect(printed).not.toContain('HDFC0001234');
    expect(printed).not.toContain('c2VjcmV0LWtleQ==');
    expect(printed).toContain('razorpayx');
  });

  it('correlates the call with the request that caused it', async () => {
    mockFetch(async () => jsonResponse(500, {}));

    await runWithContext({ requestId: 'checkout-42' }, async () => {
      await providerRequest({
        url: 'https://vendor.test/a',
        provider: 'razorpay',
        operation: 'createPayment',
      });
    });

    const [event] = capturedEvents();
    expect(event.requestId).toBe('checkout-42');
    expect(event.context.operation).toBe('createPayment');
    expect(event.context.outcome).toBe(CALL_OUTCOME.TRANSIENT);
  });
});

describe('providerFailureMessage', () => {
  it('prefers the vendor description, which is what makes a failure reason useful', () => {
    expect(providerFailureMessage({ error: { description: 'Beneficiary account closed' } })).toBe(
      'Beneficiary account closed',
    );
  });

  it('falls back through the shapes different vendors use', () => {
    expect(providerFailureMessage({ message: 'rate limited' })).toBe('rate limited');
    expect(providerFailureMessage({ description: 'nope' })).toBe('nope');
  });

  it('returns the fallback for an empty or missing message', () => {
    expect(providerFailureMessage(null, 'default')).toBe('default');
    expect(providerFailureMessage({ error: { description: '   ' } }, 'default')).toBe('default');
  });

  it('bounds the length, because the field it lands in is bounded', () => {
    expect(providerFailureMessage({ message: 'x'.repeat(1_000) })).toHaveLength(300);
  });
});
