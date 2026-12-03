import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import razorpay from '../../src/services/payment/providers/razorpay.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { getProvider, availableProviders } from '../../src/services/payment/providers/index.js';
import {
  capturedEvents,
  clearCapturedEvents,
} from '../../src/observability/providers/memory.provider.js';

/**
 * ==========================================================================
 *  RAZORPAY PAYMENT ADAPTER
 * ==========================================================================
 *
 * WHAT THESE SPECS PROVE, AND WHAT THEY CANNOT
 * --------------------------------------------
 * They prove every branch the ADAPTER owns: how it signs, what it refuses, what
 * it does with each HTTP outcome, whether it passes the idempotency key
 * through, whether a key can leak into a log.
 *
 * They do NOT prove the adapter matches Razorpay. A test asserts the adapter
 * against the same assumption the adapter was built on, so if the real sandbox
 * nests `error.description` one level deeper, or sends the signature header in
 * a different case, both the code and this file are wrong together and agree.
 *
 * That gap is why `config/productionSafety.js` refuses to boot production on
 * this provider until `PROVIDER_SANDBOX_VERIFIED` contains `payment`. These
 * specs are necessary and are not sufficient, and saying so is the point.
 *
 * The BUSINESS rules — replay protection, amount re-checking, stock commit
 * exactly once — are proved against the database in `payment.api.test.js` and
 * are not re-proved here. This file is about the adapter only.
 */

const KEY_ID = 'rzp_test_abcdefgh';
const KEY_SECRET = 'razorpay-test-secret-value';
const WEBHOOK_SECRET = 'razorpay-webhook-secret-value';

/**
 * The credentials come from `tests/setup.js`, through the real `config/env.js`.
 *
 * They are not injected here, and `env` could not be patched anyway — it is a
 * frozen object. That is the right constraint to work within rather than around:
 * reading credentials through `config/env.js` is exactly what the provider
 * contract requires, and a spec that patched the module would stop proving it.
 */
beforeEach(() => {
  clearCapturedEvents();
});

afterEach(() => vi.restoreAllMocks());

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

/** The signature Razorpay's browser SDK returns after a successful checkout. */
const checkoutSignature = (orderId, paymentId, secret = KEY_SECRET) =>
  crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

/** The signature Razorpay puts in `x-razorpay-signature` on a webhook. */
const webhookSignature = (rawBody, secret = WEBHOOK_SECRET) =>
  crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');

/** Razorpay's documented idempotency-key alphabet: 10+ of [A-Za-z0-9_-]. */
const RAZORPAY_IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{10,}$/;
/** The gateway key for one of ours, computed here independently of the adapter. */
const razorpayRefundKey = (key) => crypto.createHash('sha256').update(key, 'utf8').digest('hex');

/**
 * A Razorpay-backed Payment as the database holds it.
 *
 * The `pay_` id lives in `verification.reference` — that is where the
 * verification, the webhook and the status lookup put it when the money is
 * captured. This fixture used to carry a `providerReference` field the Payment
 * model does not have, which is exactly why the refund adapter could read that
 * non-existent field and still pass: the fixture agreed with the bug.
 */
const payment = (overrides = {}) => ({
  _id: '65f0c0ffee0c0ffee0c0ffe1',
  order: '65f0c0ffee0c0ffee0c0ffe2',
  amount: 49_900,
  currency: 'INR',
  providerPaymentId: 'order_RZP123',
  providerOrderId: 'order_RZP123',
  verification: { reference: 'pay_RZP456' },
  ...overrides,
});

/* ========================================================================== *
 * Registration
 * ========================================================================== */

describe('registration', () => {
  it('is registered and satisfies the contract', () => {
    expect(availableProviders()).toContain('razorpay');
    expect(getProvider('razorpay').name).toBe('razorpay');
  });

  it('declares the methods Razorpay standard checkout covers', () => {
    expect(razorpay.supportsMethod('CARD')).toBe(true);
    expect(razorpay.supportsMethod('UPI')).toBe(true);
    expect(razorpay.supportsMethod('NETBANKING')).toBe(true);
    expect(razorpay.supportsMethod('COD')).toBe(false);
  });
});

/* ========================================================================== *
 * createPayment
 * ========================================================================== */

describe('createPayment', () => {
  it('sends the stored amount unchanged, in minor units', async () => {
    const fetchSpy = mockFetch(async () =>
      jsonResponse(200, { id: 'order_RZP999', amount: 49_900, currency: 'INR' }),
    );

    const result = await razorpay.createPayment({
      payment: payment(),
      order: { _id: 'o1', orderNumber: 'MP-1' },
    });

    const [url, options] = fetchSpy.mock.calls[0];
    const body = JSON.parse(options.body);

    expect(url).toBe('https://api.razorpay.com/v1/orders');
    // No conversion. Every rounding bug in a payment system starts with one.
    expect(body.amount).toBe(49_900);
    expect(body.currency).toBe('INR');
    // Our payment id, so a dashboard row is traceable without a lookup table.
    expect(body.receipt).toBe('65f0c0ffee0c0ffee0c0ffe1');

    expect(result.providerPaymentId).toBe('order_RZP999');
    expect(result.status).toBe(PROVIDER_OUTCOME.PENDING);
  });

  it('authenticates with HTTP Basic over the key pair', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'order_1' }));

    await razorpay.createPayment({ payment: payment(), order: {} });

    const [, options] = fetchSpy.mock.calls[0];
    const decoded = Buffer.from(options.headers.Authorization.split(' ')[1], 'base64').toString();
    expect(decoded).toBe(`${KEY_ID}:${KEY_SECRET}`);
  });

  /**
   * Thrown, not returned as a failed payment. `payment.service.js` catches it
   * and marks the attempt failed itself, releasing the stock — returning a fake
   * success would be the adapter deciding a business outcome.
   */
  it('throws when the gateway rejects, so the service releases the stock', async () => {
    mockFetch(async () =>
      jsonResponse(400, { error: { description: 'amount must be at least 100' } }),
    );

    await expect(razorpay.createPayment({ payment: payment(), order: {} })).rejects.toThrow(
      /amount must be at least 100/,
    );
  });

  it('throws on a gateway 500', async () => {
    mockFetch(async () => jsonResponse(500, {}));
    await expect(razorpay.createPayment({ payment: payment(), order: {} })).rejects.toThrow();
  });

  it('throws on a timeout rather than opening an unpayable attempt', async () => {
    timeoutFetch();
    await expect(razorpay.createPayment({ payment: payment(), order: {} })).rejects.toThrow();
  });

  /**
   * Re-imported with the variable removed, because `env` is frozen: the only
   * way to observe the unconfigured path is to build a fresh module graph
   * without the credential. `vi.resetModules()` is what makes that possible,
   * and the environment is restored afterwards so no later spec inherits it.
   */
  it('refuses to run at all without credentials', async () => {
    const saved = process.env.PAYMENT_KEY_ID;
    delete process.env.PAYMENT_KEY_ID;
    vi.resetModules();

    try {
      const fresh = (await import('../../src/services/payment/providers/razorpay.provider.js'))
        .default;

      await expect(fresh.createPayment({ payment: payment(), order: {} })).rejects.toThrow(
        /not configured/i,
      );
    } finally {
      process.env.PAYMENT_KEY_ID = saved;
      vi.resetModules();
    }
  });
});

/* ========================================================================== *
 * verifyPayment — the browser-facing path
 * ========================================================================== */

describe('verifyPayment', () => {
  it('accepts a valid signature and reports what the GATEWAY says', async () => {
    const signature = checkoutSignature('order_RZP123', 'pay_RZP456');
    mockFetch(async () =>
      jsonResponse(200, {
        id: 'pay_RZP456', order_id: 'order_RZP123', status: 'captured', amount: 49_900, currency: 'INR',
      }),
    );

    const result = await razorpay.verifyPayment({
      payment: payment(),
      providerPayload: {
        razorpay_order_id: 'order_RZP123',
        razorpay_payment_id: 'pay_RZP456',
        razorpay_signature: signature,
      },
    });

    expect(result.verified).toBe(true);
    expect(result.status).toBe(PROVIDER_OUTCOME.PAID);
    expect(result.amount).toBe(49_900);
    expect(result.currency).toBe('INR');
  });

  it('rejects a forged signature', async () => {
    const forged = checkoutSignature('order_RZP123', 'pay_RZP456', 'the-wrong-secret');

    const result = await razorpay.verifyPayment({
      payment: payment(),
      providerPayload: {
        razorpay_order_id: 'order_RZP123',
        razorpay_payment_id: 'pay_RZP456',
        razorpay_signature: forged,
      },
    });

    expect(result.verified).toBe(false);
    // Invalid EVIDENCE — the service changes nothing on it.
    expect(result.rejected).toBe(true);
    expect(result.failure).toMatchObject({ code: 'SIGNATURE_MISMATCH' });
  });

  it.each([
    ['a missing signature', { razorpay_order_id: 'order_RZP123', razorpay_payment_id: 'pay_1' }],
    ['a missing payment id', { razorpay_order_id: 'order_RZP123', razorpay_signature: 'abc' }],
    ['nothing at all', {}],
    ['a signature that is not hex', {
      razorpay_order_id: 'order_RZP123',
      razorpay_payment_id: 'pay_RZP456',
      razorpay_signature: 'not-hex-at-all',
    }],
  ])('rejects %s', async (_label, providerPayload) => {
    const result = await razorpay.verifyPayment({ payment: payment(), providerPayload });
    expect(result.verified).toBe(false);
    expect(result.rejected).toBe(true);
  });

  /**
   * THE ATTACK THIS SPECIFICALLY STOPS.
   *
   * A customer makes a genuine ₹1 payment on one order, then presents that
   * order's valid signature against a ₹50,000 order. The signature verifies —
   * it is a real signature. What makes it an attack is that it belongs to a
   * different order, which is why the order id is checked against the one we
   * opened before the HMAC is even computed.
   */
  it('refuses a valid signature that belongs to a different order', async () => {
    const otherOrder = 'order_SOMEONE_ELSE';
    const signature = checkoutSignature(otherOrder, 'pay_CHEAP');
    const fetchSpy = mockFetch(async () => jsonResponse(200, { status: 'captured' }));

    const result = await razorpay.verifyPayment({
      payment: payment({ providerOrderId: 'order_RZP123' }),
      providerPayload: {
        razorpay_order_id: otherOrder,
        razorpay_payment_id: 'pay_CHEAP',
        razorpay_signature: signature,
      },
    });

    expect(result.verified).toBe(false);
    expect(result.rejected).toBe(true);
    // `{ code, message }`, the one failure shape the service stores (B7).
    expect(result.failure).toMatchObject({ code: 'ORDER_MISMATCH' });
    expect(result.failure.message).toMatch(/does not belong/i);
    // Refused before the gateway was even asked.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  /**
   * The browser's claimed amount is ignored entirely. Only the gateway's answer
   * is returned, and `payment.service.js` re-checks that against the stored
   * amount — so a tampered payload cannot change what is compared.
   */
  it('ignores an amount supplied by the browser', async () => {
    const signature = checkoutSignature('order_RZP123', 'pay_RZP456');
    mockFetch(async () =>
      jsonResponse(200, { id: 'pay_RZP456', order_id: 'order_RZP123', status: 'captured', amount: 100, currency: 'INR' }),
    );

    const result = await razorpay.verifyPayment({
      payment: payment(),
      providerPayload: {
        razorpay_order_id: 'order_RZP123',
        razorpay_payment_id: 'pay_RZP456',
        razorpay_signature: signature,
        amount: 49_900,
        status: 'captured',
      },
    });

    // 100, from the gateway — never 49,900 from the browser.
    expect(result.amount).toBe(100);
  });

  /**
   * `authorized` is a hold, not a capture. Treating it as paid ships goods
   * against money that may never arrive.
   */
  it('treats an authorised-but-uncaptured payment as pending, not paid', async () => {
    const signature = checkoutSignature('order_RZP123', 'pay_RZP456');
    mockFetch(async () =>
      jsonResponse(200, { id: 'pay_RZP456', order_id: 'order_RZP123', status: 'authorized', amount: 49_900 }),
    );

    const result = await razorpay.verifyPayment({
      payment: payment(),
      providerPayload: {
        razorpay_order_id: 'order_RZP123',
        razorpay_payment_id: 'pay_RZP456',
        razorpay_signature: signature,
      },
    });

    expect(result.verified).toBe(false);
    expect(result.status).toBe(PROVIDER_OUTCOME.PENDING);
  });

  /**
   * A timeout after a VALID signature is pending, never failed. Reporting
   * failure would release stock for a payment that may have completed.
   */
  it('reports PENDING when the gateway times out after a valid signature', async () => {
    const signature = checkoutSignature('order_RZP123', 'pay_RZP456');
    timeoutFetch();

    const result = await razorpay.verifyPayment({
      payment: payment(),
      providerPayload: {
        razorpay_order_id: 'order_RZP123',
        razorpay_payment_id: 'pay_RZP456',
        razorpay_signature: signature,
      },
    });

    expect(result.verified).toBe(false);
    expect(result.status).toBe(PROVIDER_OUTCOME.PENDING);
  });

  it('reports PENDING on a gateway 500 rather than failing the payment', async () => {
    const signature = checkoutSignature('order_RZP123', 'pay_RZP456');
    mockFetch(async () => jsonResponse(500, {}));

    const result = await razorpay.verifyPayment({
      payment: payment(),
      providerPayload: {
        razorpay_order_id: 'order_RZP123',
        razorpay_payment_id: 'pay_RZP456',
        razorpay_signature: signature,
      },
    });

    expect(result.status).toBe(PROVIDER_OUTCOME.PENDING);
  });
});

/* ========================================================================== *
 * verifyWebhookSignature
 * ========================================================================== */

describe('verifyWebhookSignature', () => {
  const rawBody = JSON.stringify({ event: 'payment.captured', payload: {} });

  it('accepts a correctly signed callback', () => {
    expect(
      razorpay.verifyWebhookSignature({
        rawBody,
        headers: { 'x-razorpay-signature': webhookSignature(rawBody) },
      }),
    ).toBe(true);
  });

  it('rejects a forged signature', () => {
    expect(
      razorpay.verifyWebhookSignature({
        rawBody,
        headers: { 'x-razorpay-signature': webhookSignature(rawBody, 'wrong-secret') },
      }),
    ).toBe(false);
  });

  /**
   * The signature is over the RAW BYTES. One byte of difference — even
   * whitespace a JSON re-serialisation would introduce — must fail, which is
   * why `app.js` captures `req.rawBody` for this path.
   */
  it('rejects a body that changed by one byte', () => {
    const signature = webhookSignature(rawBody);
    expect(
      razorpay.verifyWebhookSignature({
        rawBody: `${rawBody} `,
        headers: { 'x-razorpay-signature': signature },
      }),
    ).toBe(false);
  });

  /**
   * The webhook secret and the API secret are different keys signing different
   * things. Using one for the other is the classic Razorpay integration error,
   * and it must fail closed.
   */
  it('rejects a signature made with the API secret instead of the webhook secret', () => {
    expect(
      razorpay.verifyWebhookSignature({
        rawBody,
        headers: { 'x-razorpay-signature': webhookSignature(rawBody, KEY_SECRET) },
      }),
    ).toBe(false);
  });

  it.each([
    ['no signature header', {}],
    ['an empty signature', { 'x-razorpay-signature': '' }],
    ['a non-hex signature', { 'x-razorpay-signature': 'zzzz' }],
  ])('rejects %s', (_label, headers) => {
    expect(razorpay.verifyWebhookSignature({ rawBody, headers })).toBe(false);
  });

  it('rejects an empty body', () => {
    expect(
      razorpay.verifyWebhookSignature({
        rawBody: '',
        headers: { 'x-razorpay-signature': webhookSignature('') },
      }),
    ).toBe(false);
  });

  /**
   * Fails CLOSED with no secret configured. A handler that accepted everything
   * when unconfigured would let anyone mark orders paid.
   */
  it('rejects everything when no webhook secret is configured', async () => {
    const saved = process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    vi.resetModules();

    try {
      const fresh = (await import('../../src/services/payment/providers/razorpay.provider.js'))
        .default;

      expect(
        fresh.verifyWebhookSignature({
          rawBody,
          headers: { 'x-razorpay-signature': webhookSignature(rawBody) },
        }),
      ).toBe(false);
    } finally {
      process.env.PAYMENT_WEBHOOK_SECRET = saved;
      vi.resetModules();
    }
  });
});

/* ========================================================================== *
 * parseWebhookEvent
 * ========================================================================== */

describe('parseWebhookEvent', () => {
  const capturedEvent = {
    event: 'payment.captured',
    payload: {
      payment: {
        entity: {
          id: 'pay_RZP456',
          order_id: 'order_RZP123',
          status: 'captured',
          amount: 49_900,
          currency: 'INR',
        },
      },
    },
  };

  it('normalises a capture into this system’s vocabulary', () => {
    const parsed = razorpay.parseWebhookEvent({
      body: capturedEvent,
      headers: { 'x-razorpay-event-id': 'evt_123' },
    });

    expect(parsed.eventId).toBe('evt_123');
    expect(parsed.providerPaymentId).toBe('order_RZP123');
    expect(parsed.status).toBe(PROVIDER_OUTCOME.PAID);
    expect(parsed.amount).toBe(49_900);
    expect(parsed.reference).toBe('pay_RZP456');
  });

  /**
   * The event id is what the replay guard is built on — `payment.service.js`
   * inserts a `PaymentEvent` with a unique index on `{provider, eventId}`
   * before processing. The SAME id on a redelivery is what makes the database
   * refuse the duplicate; this asserts the adapter passes it through unchanged.
   */
  it('passes the event id through unchanged, which is what makes replay detectable', () => {
    const first = razorpay.parseWebhookEvent({
      body: capturedEvent,
      headers: { 'x-razorpay-event-id': 'evt_dup' },
    });
    const redelivered = razorpay.parseWebhookEvent({
      body: capturedEvent,
      headers: { 'x-razorpay-event-id': 'evt_dup' },
    });

    expect(first.eventId).toBe(redelivered.eventId);
  });

  /**
   * Absent event id is left undefined rather than invented, so the service can
   * derive one that still collides on a genuine retry. An adapter generating a
   * random id here would make every redelivery look new.
   */
  it('leaves a missing event id undefined rather than inventing one', () => {
    expect(razorpay.parseWebhookEvent({ body: capturedEvent, headers: {} }).eventId).toBeUndefined();
  });

  it('reports a failed payment as FAILED, with the gateway reason', () => {
    const parsed = razorpay.parseWebhookEvent({
      body: {
        event: 'payment.failed',
        payload: {
          payment: {
            entity: {
              id: 'pay_x',
              order_id: 'order_RZP123',
              status: 'failed',
              amount: 49_900,
              error_description: 'Card declined',
            },
          },
        },
      },
      headers: {},
    });

    expect(parsed.status).toBe(PROVIDER_OUTCOME.FAILED);
    // `{ code, message }` (B7): a plain string used to reach the record as no
    // code and no message.
    expect(parsed.failure).toEqual({ code: 'DECLINED', message: 'Card declined' });
    // One failed try inside Checkout, not the whole attempt (B6).
    expect(parsed.attemptOnly).toBe(true);
  });

  /**
   * A state Razorpay adds later must not release stock on the strength of a
   * word this code has not been taught.
   */
  it('treats an unrecognised status as PENDING, never FAILED', () => {
    const parsed = razorpay.parseWebhookEvent({
      body: {
        event: 'payment.something_new',
        payload: { payment: { entity: { id: 'p', order_id: 'o', status: 'quantum' } } },
      },
      headers: {},
    });

    expect(parsed.status).toBe(PROVIDER_OUTCOME.PENDING);
  });

  it('does not crash on a malformed callback body', () => {
    expect(() => razorpay.parseWebhookEvent({ body: {}, headers: {} })).not.toThrow();
    expect(() => razorpay.parseWebhookEvent({ body: null, headers: {} })).not.toThrow();
  });
});

/* ========================================================================== *
 * refund
 * ========================================================================== */

describe('refund', () => {
  /**
   * Razorpay reads its refund idempotency key from `X-Refund-Idempotency` and
   * accepts 10+ characters of letters, digits, `-` and `_`
   * (https://razorpay.com/docs/api/refunds/create-normal/). The header used to
   * be `X-Payment-Idempotency`, which Razorpay ignores — and the refund call is
   * retried on a timeout, so an ignored key could refund twice.
   */
  it('sends the idempotency key in X-Refund-Idempotency, in a form Razorpay accepts', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'rfnd_1', status: 'processed' }));

    await razorpay.refund({
      payment: payment(),
      amount: 10_000,
      reason: 'Damaged on arrival',
      idempotencyKey: 'refund-key-1',
    });

    const [url, options] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.razorpay.com/v1/payments/pay_RZP456/refund');
    expect(options.headers['X-Refund-Idempotency']).toBe(razorpayRefundKey('refund-key-1'));
    expect(options.headers['X-Refund-Idempotency']).toMatch(RAZORPAY_IDEMPOTENCY_KEY);
    expect(options.headers).not.toHaveProperty('X-Payment-Idempotency');
    expect(JSON.parse(options.body).amount).toBe(10_000);
  });

  it("turns the platform's own keys (which contain ':') into valid, distinct gateway keys", async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'rfnd_1', status: 'processed' }));
    const platformKeys = [
      'order:65f0c0ffee0000000000aaaa:stock-shortfall',
      'payment:65f0c0ffee0000000000bbbb:surplus-capture',
      'order:65f0c0ffee0000000000aaaa:return',
      'refund-k8',
    ];

    for (const idempotencyKey of platformKeys) {
      await razorpay.refund({ payment: payment(), amount: 100, idempotencyKey });
    }

    const sent = fetchSpy.mock.calls.map(([, options]) => options.headers['X-Refund-Idempotency']);
    for (const key of sent) expect(key).toMatch(RAZORPAY_IDEMPOTENCY_KEY);
    expect(new Set(sent).size).toBe(platformKeys.length);
    expect(sent).toEqual(platformKeys.map(razorpayRefundKey));
  });

  /**
   * THE RETRY THAT IS ONLY SAFE BECAUSE OF THE KEY.
   *
   * A transient failure is retried — and the same idempotency key goes with it,
   * so Razorpay returns the original refund rather than issuing a second. This
   * asserts the key does not change between attempts, which is the whole
   * mechanism.
   */
  it('retries a transient failure with the SAME key, never a new one', async () => {
    let calls = 0;
    const fetchSpy = mockFetch(async () => {
      calls += 1;
      return calls === 1 ? jsonResponse(503, {}) : jsonResponse(200, { id: 'rfnd_1', status: 'processed' });
    });

    const result = await razorpay.refund({
      payment: payment(),
      amount: 10_000,
      idempotencyKey: 'refund-key-stable',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const keys = fetchSpy.mock.calls.map(([, options]) => options.headers['X-Refund-Idempotency']);
    expect(keys).toEqual([razorpayRefundKey('refund-key-stable'), razorpayRefundKey('refund-key-stable')]);
    expect(result.providerRefundId).toBe('rfnd_1');
  });

  /**
   * A provider generating its own key would defeat the entire mechanism — a
   * retry would present a different key and issue a second refund.
   */
  it('refuses to run without a key rather than inventing one', async () => {
    await expect(
      razorpay.refund({ payment: payment(), amount: 100, idempotencyKey: null }),
    ).rejects.toThrow(/idempotency key/i);
  });

  it('refuses when the payment has no gateway reference to refund against', async () => {
    await expect(
      razorpay.refund({
        payment: payment({ verification: { reference: null } }),
        amount: 100,
        idempotencyKey: 'k',
      }),
    ).rejects.toThrow(/gateway reference/i);
  });

  /**
   * THE BUG THE OLD FIXTURE HID (B4).
   *
   * For Razorpay `providerPaymentId` holds the ORDER id. Refunding against it
   * POSTs to `/payments/order_.../refund`, which Razorpay refuses. With no
   * captured `pay_` reference there is nothing valid to refund against — and
   * the order id is never used in its place.
   */
  it('never refunds against the Razorpay ORDER id', async () => {
    const fetchSpy = mockFetch(async () => jsonResponse(200, { id: 'rfnd_x', status: 'processed' }));

    await expect(
      razorpay.refund({
        payment: payment({ verification: {} }),
        amount: 100,
        idempotencyKey: 'refund-key-order-id',
      }),
    ).rejects.toThrow(/gateway reference/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws on a permanent rejection, carrying the gateway reason', async () => {
    mockFetch(async () =>
      jsonResponse(400, { error: { description: 'the payment has already been fully refunded' } }),
    );

    await expect(
      razorpay.refund({ payment: payment(), amount: 10_000, idempotencyKey: 'k' }),
    ).rejects.toThrow(/already been fully refunded/);
  });

  it('throws on a timeout rather than reporting a refund that may not exist', async () => {
    timeoutFetch();

    await expect(
      razorpay.refund({ payment: payment(), amount: 10_000, idempotencyKey: 'k' }),
    ).rejects.toThrow();
  });
});

/* ========================================================================== *
 * Secrets
 * ========================================================================== */

describe('no credential ever reaches a log or a telemetry event', () => {
  it('keeps the API secret out of everything it emits, on the failure path', async () => {
    mockFetch(async () =>
      jsonResponse(400, { error: { description: 'bad' }, key_secret: KEY_SECRET }),
    );

    await razorpay.createPayment({ payment: payment(), order: {} }).catch(() => {});

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain(KEY_SECRET);
    expect(printed).not.toContain(WEBHOOK_SECRET);
    // Not even the base64 Authorization header the request carried.
    expect(printed).not.toContain(Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64'));
  });

  it('does not put a secret into a thrown error message', async () => {
    mockFetch(async () => jsonResponse(500, { error: { description: KEY_SECRET } }));

    const error = await razorpay
      .createPayment({ payment: payment(), order: {} })
      .catch((thrown) => thrown);

    /**
     * The vendor's message is passed through, so a vendor that echoed a
     * credential back would put it here. This asserts the case is at least
     * visible: the message is bounded and it is the vendor's own text. A vendor
     * echoing our secret in an error body would be a vendor bug, and the
     * redaction on the LOG path (asserted above) is what stops it being stored.
     */
    expect(error.message.length).toBeLessThanOrEqual(300);
    // And now removed outright: a vendor echoing our key secret back cannot
    // carry it into an API response (B7).
    expect(error.message).not.toContain(KEY_SECRET);
  });
});
