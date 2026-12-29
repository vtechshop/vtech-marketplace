import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'node:crypto';
import cashfree, {
  toGatewayAmount,
  fromGatewayAmount,
  mapRefundStatus,
  gatewayRefundId,
  gatewayIdempotencyKey,
} from '../../src/services/payment/providers/cashfree.provider.js';
import { PROVIDER_OUTCOME, REFUND_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { getProvider, availableProviders } from '../../src/services/payment/providers/index.js';

/**
 * CASHFREE PAYMENT ADAPTER — the branches the adapter owns.
 *
 * Like the Razorpay specs, these assert the adapter against Cashfree's
 * published API; they cannot prove the sandbox agrees. That is what
 * PROVIDER_SANDBOX_VERIFIED is for.
 */

const SECRET = 'cashfree-test-client-secret'; // tests/setup.js
const SANDBOX = 'https://sandbox.cashfree.com/pg';

afterEach(() => vi.restoreAllMocks());

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const mockFetch = (impl) => vi.spyOn(globalThis, 'fetch').mockImplementation(impl);

const PAYMENT_ID = '65f0c0ffee0c0ffee0c0ffe1';
const ORDER_ID = `vt_${PAYMENT_ID}`;

const payment = (overrides = {}) => ({
  _id: PAYMENT_ID,
  order: '65f0c0ffee0c0ffee0c0ffe2',
  customer: '65f0c0ffee0c0ffee0c0ffe3',
  amount: 800_000, // ₹8,000
  currency: 'INR',
  providerPaymentId: ORDER_ID,
  providerOrderId: ORDER_ID,
  providerSessionId: 'session_abc',
  ...overrides,
});

const customer = { firstName: 'Asha', lastName: 'Rao', email: 'asha@example.test', phone: '+91 98765 43210' };
const order = { _id: '65f0c0ffee0c0ffee0c0ffe2', orderNumber: 'ORD-1001', shippingAddress: { recipientPhone: '9000000000' } };

const sign = (timestamp, rawBody, secret = SECRET) =>
  crypto.createHmac('sha256', secret).update(`${timestamp}${rawBody}`).digest('base64');

describe('registration', () => {
  it('is registered beside razorpay and the mock', () => {
    expect(availableProviders()).toEqual(expect.arrayContaining(['mock', 'razorpay', 'cashfree']));
    expect(getProvider('cashfree').name).toBe('cashfree');
    expect(cashfree.requiresGatewayConfirmedRecovery).toBe(true);
  });

  it('declares the online methods only', () => {
    expect(cashfree.supportsMethod('UPI')).toBe(true);
    expect(cashfree.supportsMethod('CARD')).toBe(true);
    expect(cashfree.supportsMethod('COD')).toBe(false);
  });
});

describe('money conversion', () => {
  it('turns paise into rupees and back without drift', () => {
    expect(toGatewayAmount(800_000)).toBe(8000);
    expect(toGatewayAmount(1015)).toBe(10.15);
    expect(toGatewayAmount(1)).toBe(0.01);
    expect(fromGatewayAmount(10.15)).toBe(1015);
    expect(fromGatewayAmount('8000.00')).toBe(800_000);
    expect(fromGatewayAmount(0.1 + 0.2)).toBe(30);
  });

  it('refuses fractional paise and junk', () => {
    expect(() => toGatewayAmount(10.5)).toThrow();
    expect(() => toGatewayAmount(-1)).toThrow();
    expect(fromGatewayAmount(10.155)).toBeUndefined();
    expect(fromGatewayAmount('abc')).toBeUndefined();
    expect(fromGatewayAmount(undefined)).toBeUndefined();
  });
});

describe('createPayment', () => {
  it('opens one Cashfree order for the whole cart, in rupees, with the session id', async () => {
    const fetch = mockFetch(async () =>
      json(200, { order_id: ORDER_ID, order_amount: 8000, payment_session_id: 'session_xyz', order_status: 'ACTIVE' }),
    );

    const opened = await cashfree.createPayment({ payment: payment({ providerSessionId: null }), order, customer });

    expect(opened).toEqual({
      providerPaymentId: ORDER_ID,
      providerOrderId: ORDER_ID,
      providerSessionId: 'session_xyz',
      status: PROVIDER_OUTCOME.PENDING,
    });

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${SANDBOX}/orders`);
    expect(init.method).toBe('POST');
    expect(init.headers['x-client-id']).toBe('cf-test-client-id');
    expect(init.headers['x-api-version']).toBe('2025-01-01');
    expect(init.headers['x-idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    const body = JSON.parse(init.body);
    expect(body.order_id).toBe(ORDER_ID);
    expect(body.order_amount).toBe(8000);
    expect(body.customer_details).toMatchObject({ customer_phone: '9876543210', customer_email: 'asha@example.test' });
    expect(body.order_meta.return_url).toBe(`http://localhost:5173/orders/${order._id}/pay`);
    expect(body.order_splits).toBeUndefined();
  });

  it('sends Easy Split vendor amounts in rupees', async () => {
    const fetch = mockFetch(async () => json(200, { order_id: ORDER_ID, order_amount: 8000, payment_session_id: 's' }));

    await cashfree.createPayment({
      payment: payment(),
      order,
      customer,
      splits: [
        { vendorId: 'vendor_one', amount: 500_000 },
        { vendorId: 'vendor_two', amount: 300_000 },
      ],
    });

    expect(JSON.parse(fetch.mock.calls[0][1].body).order_splits).toEqual([
      { vendor_id: 'vendor_one', amount: 5000 },
      { vendor_id: 'vendor_two', amount: 3000 },
    ]);
  });

  it('refuses splits that exceed the payment or repeat a vendor', async () => {
    mockFetch(async () => json(200, {}));
    await expect(
      cashfree.createPayment({ payment: payment(), order, customer, splits: [{ vendorId: 'v1', amount: 900_000 }] }),
    ).rejects.toThrow(/more than the payment/);
    await expect(
      cashfree.createPayment({
        payment: payment(),
        order,
        customer,
        splits: [{ vendorId: 'v1', amount: 100 }, { vendorId: 'v1', amount: 100 }],
      }),
    ).rejects.toThrow(/twice/);
  });

  it('falls back to the shipping phone, and refuses without any phone', async () => {
    const fetch = mockFetch(async () => json(200, { order_id: ORDER_ID, order_amount: 8000, payment_session_id: 's' }));
    await cashfree.createPayment({ payment: payment(), order, customer: { ...customer, phone: null } });
    expect(JSON.parse(fetch.mock.calls[0][1].body).customer_details.customer_phone).toBe('9000000000');

    await expect(
      cashfree.createPayment({ payment: payment(), order: { _id: order._id }, customer: { ...customer, phone: null } }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('reads back an order that already exists (a lost first answer)', async () => {
    const fetch = mockFetch(async (url) =>
      url.endsWith('/orders')
        ? json(409, { code: 'order_already_exists', message: 'exists' })
        : json(200, { order_id: ORDER_ID, order_amount: 8000, payment_session_id: 'session_again' }),
    );
    const opened = await cashfree.createPayment({ payment: payment(), order, customer });
    expect(opened.providerSessionId).toBe('session_again');
    expect(fetch.mock.calls[1][0]).toBe(`${SANDBOX}/orders/${ORDER_ID}`);
  });

  it('throws when the gateway answers for another order or amount', async () => {
    mockFetch(async () => json(200, { order_id: 'vt_other', order_amount: 8000, payment_session_id: 's' }));
    await expect(cashfree.createPayment({ payment: payment(), order, customer })).rejects.toThrow();
    vi.restoreAllMocks();
    mockFetch(async () => json(200, { order_id: ORDER_ID, order_amount: 1, payment_session_id: 's' }));
    await expect(cashfree.createPayment({ payment: payment(), order, customer })).rejects.toThrow(/different amount/);
  });

  it('throws on an outage, never inventing a session', async () => {
    mockFetch(async () => json(500, { message: 'down' }));
    await expect(cashfree.createPayment({ payment: payment(), order, customer })).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe('verifyPayment', () => {
  it('confirms only what Cashfree reports, with its amount in paise', async () => {
    const fetch = mockFetch(async () =>
      json(200, [
        { cf_payment_id: 111, order_id: ORDER_ID, payment_status: 'FAILED', payment_amount: 8000 },
        { cf_payment_id: 222, order_id: ORDER_ID, payment_status: 'SUCCESS', payment_amount: 8000, payment_currency: 'INR' },
      ]),
    );

    const result = await cashfree.verifyPayment({ payment: payment(), providerPayload: { order_id: ORDER_ID, status: 'PAID', amount: 1 } });

    expect(result).toEqual({
      verified: true,
      rejected: false,
      status: PROVIDER_OUTCOME.PAID,
      reference: '222',
      amount: 800_000,
      currency: 'INR',
    });
    expect(fetch.mock.calls[0][0]).toBe(`${SANDBOX}/orders/${ORDER_ID}/payments`);
  });

  it('rejects a browser naming another order, without asking the gateway', async () => {
    const fetch = mockFetch(async () => json(200, []));
    const result = await cashfree.verifyPayment({ payment: payment(), providerPayload: { order_id: 'vt_someone_else' } });
    expect(result).toMatchObject({ verified: false, rejected: true });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses an attempt that was never opened', async () => {
    const result = await cashfree.verifyPayment({ payment: payment({ providerOrderId: null }), providerPayload: {} });
    expect(result).toMatchObject({ verified: false, rejected: true });
  });

  it('leaves a pending or unreachable answer undecided', async () => {
    mockFetch(async () => json(200, [{ cf_payment_id: 1, order_id: ORDER_ID, payment_status: 'PENDING' }]));
    expect(await cashfree.verifyPayment({ payment: payment(), providerPayload: {} })).toMatchObject({
      verified: false,
      rejected: false,
      status: PROVIDER_OUTCOME.PENDING,
    });
    vi.restoreAllMocks();
    mockFetch(async () => json(503, {}));
    expect(await cashfree.verifyPayment({ payment: payment(), providerPayload: {} })).toMatchObject({ verified: false });
  });
});

describe('getPaymentStatus', () => {
  it('reports the first success and lists any extra', async () => {
    mockFetch(async () =>
      json(200, [
        { cf_payment_id: 2, order_id: ORDER_ID, payment_status: 'SUCCESS', payment_amount: 8000, payment_completion_time: '2026-12-29T10:05:00+05:30' },
        { cf_payment_id: 1, order_id: ORDER_ID, payment_status: 'SUCCESS', payment_amount: 8000, payment_completion_time: '2026-12-29T10:00:00+05:30' },
      ]),
    );
    expect(await cashfree.getPaymentStatus({ payment: payment() })).toMatchObject({
      status: PROVIDER_OUTCOME.PAID,
      reference: '1',
      amount: 800_000,
      extraCaptures: ['2'],
    });
  });

  it('waits on money in flight, fails only when every try failed, and throws on an outage', async () => {
    mockFetch(async () => json(200, [{ order_id: ORDER_ID, payment_status: 'PENDING' }]));
    expect(await cashfree.getPaymentStatus({ payment: payment() })).toEqual({ status: PROVIDER_OUTCOME.PENDING, unresolved: true });
    vi.restoreAllMocks();

    mockFetch(async () => json(200, [{ order_id: ORDER_ID, payment_status: 'USER_DROPPED' }, { order_id: ORDER_ID, payment_status: 'FAILED' }]));
    expect((await cashfree.getPaymentStatus({ payment: payment() })).status).toBe(PROVIDER_OUTCOME.FAILED);
    vi.restoreAllMocks();

    mockFetch(async () => json(200, []));
    expect(await cashfree.getPaymentStatus({ payment: payment() })).toEqual({ status: PROVIDER_OUTCOME.PENDING });
    vi.restoreAllMocks();

    mockFetch(async () => json(500, {}));
    await expect(cashfree.getPaymentStatus({ payment: payment() })).rejects.toThrow();
  });
});

describe('checkoutParams', () => {
  it('hands the browser the session and mode, never a credential', () => {
    const params = cashfree.checkoutParams({ payment: payment(), order });
    expect(params).toMatchObject({ gateway: 'cashfree', mode: 'sandbox', paymentSessionId: 'session_abc', amount: 800_000 });
    const text = JSON.stringify(params);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('cf-test-client-id');
  });

  it('is null without a session', () => {
    expect(cashfree.checkoutParams({ payment: payment({ providerSessionId: null }) })).toBeNull();
  });
});

describe('webhook signature', () => {
  const raw = JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK', data: {} });
  const ts = '1735450000000';

  it('accepts Base64 HMAC of timestamp + raw body under the client secret', () => {
    expect(
      cashfree.verifyWebhookSignature({ rawBody: raw, headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': sign(ts, raw) } }),
    ).toBe(true);
  });

  it('refuses a wrong secret, a changed body, a changed timestamp or missing headers', () => {
    const good = sign(ts, raw);
    expect(cashfree.verifyWebhookSignature({ rawBody: raw, headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': sign(ts, raw, 'another-secret-value') } })).toBe(false);
    expect(cashfree.verifyWebhookSignature({ rawBody: `${raw} `, headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': good } })).toBe(false);
    expect(cashfree.verifyWebhookSignature({ rawBody: raw, headers: { 'x-webhook-timestamp': '1', 'x-webhook-signature': good } })).toBe(false);
    expect(cashfree.verifyWebhookSignature({ rawBody: raw, headers: { 'x-webhook-signature': good } })).toBe(false);
    expect(cashfree.verifyWebhookSignature({ rawBody: '', headers: { 'x-webhook-timestamp': ts, 'x-webhook-signature': good } })).toBe(false);
  });
});

describe('parseWebhookEvent', () => {
  it('reads a payment success under our order id, in paise', () => {
    const event = cashfree.parseWebhookEvent({
      body: {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: { order: { order_id: ORDER_ID }, payment: { cf_payment_id: 555, payment_status: 'SUCCESS', payment_amount: 8000, payment_currency: 'INR' } },
      },
    });
    expect(event).toMatchObject({
      eventId: 'cf:PAYMENT_SUCCESS_WEBHOOK:555',
      providerPaymentId: ORDER_ID,
      status: PROVIDER_OUTCOME.PAID,
      reference: '555',
      amount: 800_000,
      attemptOnly: false,
    });
  });

  it('treats a dropped or failed try as one attempt, not the whole order', () => {
    const event = cashfree.parseWebhookEvent({
      body: {
        type: 'PAYMENT_USER_DROPPED_WEBHOOK',
        data: { order: { order_id: ORDER_ID }, payment: { cf_payment_id: 9, payment_status: 'USER_DROPPED', payment_amount: 8000 } },
      },
    });
    expect(event).toMatchObject({ status: PROVIDER_OUTCOME.FAILED, attemptOnly: true });
    expect(event.failure.code).toBe('DECLINED');
  });

  it('reports a refund with its own state and amount', () => {
    const event = cashfree.parseWebhookEvent({
      body: {
        type: 'REFUND_STATUS_WEBHOOK',
        data: { refund: { refund_id: 'rf123', cf_refund_id: 77, order_id: ORDER_ID, refund_amount: 3000, refund_status: 'SUCCESS' } },
      },
    });
    expect(event).toMatchObject({
      providerPaymentId: ORDER_ID,
      status: PROVIDER_OUTCOME.REFUNDED,
      refund: { providerRefundId: 'rf123', amount: 300_000, status: REFUND_OUTCOME.COMPLETED },
    });
  });

  it('ignores signed notices that are not about a payment outcome', () => {
    expect(cashfree.parseWebhookEvent({ body: { type: 'SETTLEMENT_STATUS_WEBHOOK', data: { settlement: {} } } })).toMatchObject({ ignored: true });
  });
});

describe('refund', () => {
  it('refunds against our order with a stable refund id and idempotency key, and vendor refund splits', async () => {
    const fetch = mockFetch(async () => json(200, { refund_id: gatewayRefundId('order:x:return'), refund_status: 'PENDING' }));

    const result = await cashfree.refund({
      payment: payment(),
      amount: 300_000,
      reason: 'Customer return <script>',
      idempotencyKey: 'order:x:return',
      splits: [{ vendorId: 'vendor_two', amount: 300_000 }],
    });

    expect(result).toEqual({ providerRefundId: gatewayRefundId('order:x:return'), status: REFUND_OUTCOME.PENDING });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(`${SANDBOX}/orders/${ORDER_ID}/refunds`);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ refund_amount: 3000, refund_id: gatewayRefundId('order:x:return') });
    expect(body.refund_note).toBe('Customer return script');
    expect(body.refund_splits).toEqual([{ vendor_id: 'vendor_two', amount: 3000 }]);
    expect(init.headers['x-idempotency-key']).toBe(gatewayIdempotencyKey(`refund:${gatewayRefundId('order:x:return')}`));
  });

  it('keeps refund ids inside Cashfree limits and stable per key', () => {
    const id = gatewayRefundId('payment:abc:surplus-capture');
    expect(id).toMatch(/^[A-Za-z0-9]{3,40}$/);
    expect(gatewayRefundId('payment:abc:surplus-capture')).toBe(id);
    expect(gatewayRefundId('another')).not.toBe(id);
  });

  it('reads back a refund that already exists', async () => {
    const fetch = mockFetch(async (_url, init) =>
      init?.method === 'POST' ? json(409, { message: 'exists' }) : json(200, { refund_id: 'rfx', refund_status: 'SUCCESS' }),
    );
    expect(await cashfree.refund({ payment: payment(), amount: 100, idempotencyKey: 'k-12345678' })).toEqual({
      providerRefundId: 'rfx',
      status: REFUND_OUTCOME.COMPLETED,
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('maps refund states conservatively', () => {
    expect(mapRefundStatus('SUCCESS')).toBe(REFUND_OUTCOME.COMPLETED);
    expect(mapRefundStatus('CANCELLED')).toBe(REFUND_OUTCOME.FAILED);
    expect(mapRefundStatus('REJECTED')).toBe(REFUND_OUTCOME.FAILED);
    expect(mapRefundStatus('ONHOLD')).toBe(REFUND_OUTCOME.PENDING);
    expect(mapRefundStatus('SOMETHING_NEW')).toBe(REFUND_OUTCOME.PENDING);
  });

  it('requires a key and an opened order', async () => {
    await expect(cashfree.refund({ payment: payment(), amount: 100 })).rejects.toThrow(/idempotency/);
    await expect(cashfree.refund({ payment: payment({ providerOrderId: null }), amount: 100, idempotencyKey: 'k-12345678' })).rejects.toThrow();
  });
});
