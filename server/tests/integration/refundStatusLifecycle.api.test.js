import { describe, it, expect, vi, afterEach } from 'vitest';
import { authed, api, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  PAYMENT_TXN_STATUS,
  PAYMENT_STATUS,
  COMMISSION_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import Inventory from '../../src/models/Inventory.js';
import Commission from '../../src/models/Commission.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import mockProvider, { signResult, signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import razorpayProvider from '../../src/services/payment/providers/razorpay.provider.js';
import {
  PROVIDER_OUTCOME,
  REFUND_OUTCOME,
  REFUND_OUTCOME_VALUES,
  normalizeRefundStatus,
} from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  A REFUND IS DONE WHEN THE GATEWAY SAYS IT IS DONE — AND ONLY THEN
 * ==========================================================================
 *
 * Razorpay reports a refund as `pending`, `processed` or `failed`. The provider
 * used to answer with a word of its own for the first two, and the service only
 * recognised COMPLETED — so every refund Razorpay processed was written down as
 * pending. The customer had the money; the payment still read PAID, the
 * seller's earning was never reversed, and the affiliate kept the commission.
 * And nothing could finish it: the gateway's own callback found the pending row
 * by its refund id and answered "already recorded".
 *
 * HOW THE GATEWAY IS STOOD IN FOR
 * -------------------------------
 * The orders here are paid through the mock provider, as everywhere in this
 * suite. For a refund, the mock's `refund` is routed to the REAL Razorpay
 * provider, with `fetch` answering as Razorpay's API would. So the status that
 * reaches the service is the one `razorpay.provider.js` actually produces from
 * Razorpay's own word — nothing in between is assumed. No request leaves the
 * process.
 */

const AFFILIATE = '/api/v1/affiliate';
const ADMIN = '/api/v1/admin';
const BUYER = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const PAYMENTS = '/api/v1/customer/payments';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';

afterEach(() => vi.restoreAllMocks());

/* ========================================================================== *
 * The gateway, stood in for
 * ========================================================================== */

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * Refunds on this payment go to Razorpay, which answers with `status`.
 * Returns the calls made to its API, so a test can count them.
 */
function razorpayAnswers(status, { refundId = `rfnd_${Math.round(performance.now() * 1000)}` } = {}) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    calls.push({ url: String(url), key: options?.headers?.['X-Payment-Idempotency'], body: JSON.parse(options?.body ?? '{}') });
    return jsonResponse(200, { id: refundId, status, amount: JSON.parse(options?.body ?? '{}').amount });
  });
  // The captured `pay_` id lives in `verification.reference` — the field the
  // Payment model really has. This used to pass `providerReference`, a field it
  // does not have, which the refund adapter read and so agreed with (B4).
  vi.spyOn(mockProvider, 'refund').mockImplementation((args) =>
    razorpayProvider.refund({ ...args, payment: { verification: { reference: 'pay_RZP_refund_test' } } }),
  );
  return { calls, refundId };
}

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function buyerAccount() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** A buyer an active affiliate referred, so their order carries a commission. */
async function referredBuyer() {
  const admin = await adminAccount();
  const promoter = await registerAndLogin();
  const registered = await authed(promoter.token)
    .post(`${AFFILIATE}/register`)
    .send({ displayName: 'Test Promoter', website: 'https://example.test' });
  const affiliateId = registered.body.data.affiliate.id;
  await authed(admin.token).post(`${ADMIN}/affiliates/${affiliateId}/review`).send({ decision: 'ACTIVATE' });
  await authed(admin.token).patch(`${ADMIN}/affiliates/${affiliateId}/configuration`).send({ eligibleChannels: ['B2C', 'B2B'] });
  const profile = await authed(promoter.token).get(`${AFFILIATE}/me`);
  const buyer = await buyerAccount();
  await authed(buyer.token).post(`${AFFILIATE}/attribute`).send({ code: profile.body.data.affiliate.referralCode });
  return buyer;
}

/** A paid, delivered order: the seller has earned, and a commission is approved if referred. */
async function settledOrder({ buyer: existing = null } = {}) {
  const sellerAccount = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: sellerAccount.user.id } });
  const buyer = existing ?? (await buyerAccount());

  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } });

  const rfq = await authed(buyer.token).post(`${BUYER}/rfqs`).send({ lines: [{ productId: product.id, quantity: 100 }] });
  const quotation = await authed(sellerAccount.token)
    .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });
  const accepted = await authed(buyer.token)
    .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });
  const orderId = accepted.body.data.orderId;

  const initiated = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);
  await authed(buyer.token)
    .post(`${PAYMENTS}/${paymentId}/verify`)
    .send({
      providerPayload: {
        outcome: PROVIDER_OUTCOME.PAID,
        signature: signResult({
          providerPaymentId: payment.providerPaymentId,
          amount: payment.amount,
          currency: payment.currency,
          outcome: PROVIDER_OUTCOME.PAID,
        }),
      },
    });

  await authed(sellerAccount.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
  await authed(sellerAccount.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});
  const shipment = await authed(sellerAccount.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments`)
    .send({ idempotencyKey: `k-ship-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-P0-1' });
  await authed(sellerAccount.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});
  await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

  return { seller, buyer, orderId, payment: await Payment.findById(paymentId) };
}

async function totalOf(orderId, type) {
  const rows = await SettlementLedgerEntry.find({ order: orderId, type });
  return rows.reduce((sum, row) => sum + row.amount, 0);
}

async function netBalanceOf(sellerId) {
  const balance = await SellerBalance.findOne({ seller: sellerId });
  return balance ? balance.held + balance.payable + balance.processing : 0;
}

/** Everything a refund may move, read back in one go. */
async function books(orderId, paymentId) {
  const [payment, order, commission] = await Promise.all([
    Payment.findById(paymentId),
    Order.findById(orderId),
    Commission.findOne({ order: orderId }),
  ]);
  return {
    payment,
    order,
    commission,
    reversed: await totalOf(orderId, 'SELLER_REVERSAL'),
    feeReturned: await totalOf(orderId, 'PLATFORM_FEE_REVERSAL'),
    reversalRows: await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_REVERSAL' }),
  };
}

/** A callback from the gateway about one refund, in the state it says the refund is in. */
function refundCallback(payment, { refundId, status, amount = payment.amount, eventId, type }) {
  return {
    id: eventId,
    type: type ?? `refund.${String(status ?? 'processed').toLowerCase()}`,
    paymentId: payment.providerPaymentId,
    status: PROVIDER_OUTCOME.REFUNDED,
    refund: { providerRefundId: refundId, amount, ...(status && { status }) },
    amount,
    currency: payment.currency,
  };
}

async function postWebhook(event, { signature } = {}) {
  const raw = JSON.stringify(event);
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signature ?? signWebhookBody(raw))
    .send(raw);
}

const refund = (payment, options = {}) =>
  paymentService.refund({ paymentId: payment._id, reason: 'Goods returned', idempotencyKey: 'refund-key-0001', ...options });

/* ========================================================================== *
 * 1–4 · What the provider says
 * ========================================================================== */

describe('the Razorpay provider reports a refund in the contract’s three words', () => {
  const ask = async (status) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(200, { id: 'rfnd_1', status }));
    return razorpayProvider.refund({
      payment: { verification: { reference: 'pay_RZP456' } },
      amount: 10_000,
      reason: 'x',
      idempotencyKey: 'refund-key-1',
    });
  };

  it.each([
    ['processed', REFUND_OUTCOME.COMPLETED],
    ['pending', REFUND_OUTCOME.PENDING],
    ['failed', REFUND_OUTCOME.FAILED],
  ])('%s -> %s', async (razorpayStatus, expected) => {
    const result = await ask(razorpayStatus);

    expect(result.status).toBe(expected);
    expect(result.providerRefundId).toBe('rfnd_1');
    expect(REFUND_OUTCOME_VALUES).toContain(result.status);
  });

  it.each([['created'], ['queued'], ['PROCESSED'], [undefined], [null], ['']])(
    'a state it has not been taught (%j) is PENDING, never completed',
    async (razorpayStatus) => {
      expect((await ask(razorpayStatus)).status).toBe(REFUND_OUTCOME.PENDING);
    },
  );

  it('never answers with a word of its own', async () => {
    for (const status of ['processed', 'pending', 'failed', 'anything']) {
      // eslint-disable-next-line no-await-in-loop
      expect((await ask(status)).status).not.toBe('PROCESSED');
      vi.restoreAllMocks();
    }
  });
});

describe('a Razorpay refund CALLBACK carries the refund’s own state', () => {
  const parse = (event, refundStatus) =>
    razorpayProvider.parseWebhookEvent({
      body: {
        event,
        payload: {
          payment: { entity: { id: 'pay_1', order_id: 'order_1', status: 'captured', amount: 50_000, currency: 'INR' } },
          refund: { entity: { id: 'rfnd_9', payment_id: 'pay_1', amount: 20_000, currency: 'INR', status: refundStatus } },
        },
      },
      headers: { 'x-razorpay-event-id': 'evt_1' },
    });

  it.each([
    ['refund.processed', 'processed', REFUND_OUTCOME.COMPLETED],
    ['refund.created', 'processed', REFUND_OUTCOME.COMPLETED],
    ['refund.created', 'pending', REFUND_OUTCOME.PENDING],
    ['refund.failed', 'failed', REFUND_OUTCOME.FAILED],
    ['refund.created', 'failed', REFUND_OUTCOME.FAILED],
    ['refund.created', 'something_new', REFUND_OUTCOME.PENDING],
    ['refund.speed_changed', undefined, REFUND_OUTCOME.PENDING],
  ])('%s with entity status %j -> %s', (event, refundStatus, expected) => {
    const parsed = parse(event, refundStatus);

    expect(parsed.status).toBe(PROVIDER_OUTCOME.REFUNDED);
    expect(parsed.refund).toEqual({ providerRefundId: 'rfnd_9', amount: 20_000, status: expected });
  });

  it('the event names that announce a final state decide, whatever the entity says', () => {
    expect(parse('refund.processed', 'pending').refund.status).toBe(REFUND_OUTCOME.COMPLETED);
    expect(parse('refund.failed', 'pending').refund.status).toBe(REFUND_OUTCOME.FAILED);
  });

  it('an ordinary payment callback is untouched', () => {
    const parsed = razorpayProvider.parseWebhookEvent({
      body: { event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', status: 'captured', amount: 50_000 } } } },
      headers: {},
    });
    expect(parsed.status).toBe(PROVIDER_OUTCOME.PAID);
    expect(parsed.refund).toBeUndefined();
  });
});

describe('whatever a provider sends is read as one of the three', () => {
  it('passes the three through and turns everything else into PENDING', () => {
    for (const value of REFUND_OUTCOME_VALUES) expect(normalizeRefundStatus(value)).toBe(value);
    for (const value of ['PROCESSED', 'processed', 'SUCCESS', 'completed', '', undefined, null, 1, {}]) {
      expect(normalizeRefundStatus(value)).toBe(REFUND_OUTCOME.PENDING);
    }
  });

  it('a provider that breaks the contract cannot complete a refund by doing so', async () => {
    const { orderId, payment } = await settledOrder();
    vi.spyOn(mockProvider, 'refund').mockResolvedValue({ providerRefundId: 'rfnd_rogue', status: 'PROCESSED' });

    const result = await refund(payment);

    expect(result.refunded).toBe(false);
    expect(result.refundStatus).toBe(REFUND_OUTCOME.PENDING);
    expect((await books(orderId, payment._id)).reversed).toBe(0);
  });
});

/* ========================================================================== *
 * 5–8 · Processed
 * ========================================================================== */

describe('a refund Razorpay has PROCESSED', () => {
  it('is completed: the refunded total moves and the payment and order are refunded', async () => {
    const { orderId, payment } = await settledOrder();
    const { refundId } = razorpayAnswers('processed');

    const result = await refund(payment);

    expect(result).toMatchObject({ refunded: true, pending: false, refundStatus: REFUND_OUTCOME.COMPLETED, amount: payment.amount });
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refunds[0].status).toBe('COMPLETED');
    expect(after.payment.refunds[0].providerRefundId).toBe(refundId);
    expect(after.payment.refunds[0].completedAt).toBeInstanceOf(Date);
    expect(after.payment.refundedAmount).toBe(payment.amount);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
  });

  it('reverses the seller’s earning and gives the platform fee back', async () => {
    const { seller, orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    const fee = await totalOf(orderId, 'PLATFORM_FEE');
    expect(await netBalanceOf(seller._id)).toBeGreaterThan(0);
    razorpayAnswers('processed');

    await refund(payment);

    expect(await totalOf(orderId, 'SELLER_REVERSAL')).toBe(earned);
    expect(await totalOf(orderId, 'PLATFORM_FEE_REVERSAL')).toBe(fee);
    expect(await netBalanceOf(seller._id)).toBe(0);
  });

  it('reverses the affiliate’s commission', async () => {
    const buyer = await referredBuyer();
    const { orderId, payment } = await settledOrder({ buyer });
    const before = await Commission.findOne({ order: orderId });
    expect(before.status).toBe(COMMISSION_STATUS.APPROVED);
    razorpayAnswers('processed');

    await refund(payment);

    const after = await Commission.findOne({ order: orderId });
    expect(after.status).toBe(COMMISSION_STATUS.REVERSED);
    expect(after.reversedAmount).toBe(before.amount);
    expect(after.netAmount).toBe(0);
  });

  it('is written to the audit trail as a refund issued', async () => {
    const { payment } = await settledOrder();
    razorpayAnswers('processed');

    await refund(payment);

    const entry = await AuditLog.findOne({ resourceId: payment._id, action: AUDIT_ACTIONS.REFUND_ISSUED });
    expect(entry.message).toMatch(/issued/i);
    expect(await AuditLog.countDocuments({ resourceId: payment._id, action: AUDIT_ACTIONS.REFUND_FAILED })).toBe(0);
  });

  it('a partial one reverses that share only', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    razorpayAnswers('processed');

    const result = await refund(payment, { amount: Math.floor(payment.amount / 2) });

    expect(result.refunded).toBe(true);
    const after = await books(orderId, payment._id);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(after.order.paymentStatus).not.toBe(PAYMENT_STATUS.REFUNDED);
    expect(after.reversed).toBeGreaterThan(earned * 0.45);
    expect(after.reversed).toBeLessThan(earned * 0.55);
  });
});

/* ========================================================================== *
 * 9, 10 · Pending
 * ========================================================================== */

describe('a refund Razorpay has only ACCEPTED (pending)', () => {
  it('is recorded as pending and moves nothing', async () => {
    const buyer = await referredBuyer();
    const { seller, orderId, payment } = await settledOrder({ buyer });
    const balance = await netBalanceOf(seller._id);
    const commission = await Commission.findOne({ order: orderId });
    const { refundId } = razorpayAnswers('pending');

    const result = await refund(payment);

    // Said plainly: requested, not refunded.
    expect(result).toMatchObject({ refunded: false, pending: true, refundStatus: REFUND_OUTCOME.PENDING, amount: payment.amount });

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refunds[0].status).toBe('PENDING');
    expect(after.payment.refunds[0].providerRefundId).toBe(refundId);
    expect(after.payment.refunds[0].completedAt).toBeNull();
    expect(after.payment.refundedAmount).toBe(0);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(after.order.paymentStatus).not.toBe(PAYMENT_STATUS.REFUNDED);
    expect(after.reversed).toBe(0);
    expect(after.feeReturned).toBe(0);
    expect(await netBalanceOf(seller._id)).toBe(balance);
    expect(after.commission.status).toBe(commission.status);
    expect(after.commission.reversedAmount).toBe(0);
  });

  it('the administrator is told it is awaiting confirmation, not that it was issued', async () => {
    const admin = await adminAccount();
    const { payment } = await settledOrder();
    razorpayAnswers('pending');

    const res = await authed(admin.token)
      .post(`${ADMIN}/payments/${payment._id}/refund`)
      .send({ reason: 'Goods returned', idempotencyKey: 'admin-pending-0001' });

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/awaiting/i);
    expect(res.body.message).not.toBe('Refund issued');
    expect(res.body.data.refund).toMatchObject({ refunded: false, pending: true, refundStatus: 'PENDING' });
    expect(res.body.data.payment.refunds[0].status).toBe('PENDING');
  });

  it('holds its amount: a second refund cannot ask for the same money', async () => {
    const { payment } = await settledOrder();
    const gateway = razorpayAnswers('pending');
    const half = Math.floor(payment.amount / 2);

    await refund(payment, { amount: half, idempotencyKey: 'refund-first-half' });

    // More than what is left once the pending half is counted.
    await expect(refund(payment, { amount: half + 100, idempotencyKey: 'refund-too-much' })).rejects.toMatchObject({
      statusCode: 400,
    });
    // "Everything refundable" now means the other half, not the whole payment.
    const rest = await refund(payment, { idempotencyKey: 'refund-the-rest' });
    expect(rest.amount).toBe(payment.amount - half);

    // And with both halves pending, nothing at all is left to ask for.
    await expect(refund(payment, { idempotencyKey: 'refund-again' })).rejects.toMatchObject({ statusCode: 400 });

    // The gateway was asked exactly twice — never for money already requested.
    expect(gateway.calls).toHaveLength(2);
    expect(gateway.calls.map((call) => call.body.amount)).toEqual([half, payment.amount - half]);
    expect((await Payment.findById(payment._id)).refundedAmount).toBe(0);
  });
});

/* ========================================================================== *
 * 11–13 · The callback that finishes a pending refund
 * ========================================================================== */

describe('the gateway’s callback about a refund that was pending', () => {
  async function pendingRefund({ referred = false } = {}) {
    const buyer = referred ? await referredBuyer() : null;
    const context = await settledOrder({ buyer });
    const { refundId } = razorpayAnswers('pending');
    await refund(context.payment);
    vi.restoreAllMocks();
    return { ...context, refundId, earned: await totalOf(context.orderId, 'SELLER_EARNING') };
  }

  it('PROCESSED completes the SAME row and moves the books, once', async () => {
    const { seller, orderId, payment, refundId, earned } = await pendingRefund({ referred: true });
    const rowId = String((await Payment.findById(payment._id)).refunds[0]._id);
    const commission = await Commission.findOne({ order: orderId });

    const res = await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_done_1' }));

    expect(res.status).toBe(200);
    const after = await books(orderId, payment._id);
    // The same row — not a second refund beside it.
    expect(after.payment.refunds).toHaveLength(1);
    expect(String(after.payment.refunds[0]._id)).toBe(rowId);
    expect(after.payment.refunds[0].status).toBe('COMPLETED');
    expect(after.payment.refunds[0].completedAt).toBeInstanceOf(Date);
    expect(after.payment.refunds[0].idempotencyKey).toBe('refund-key-0001');
    expect(after.payment.refundedAmount).toBe(payment.amount);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
    expect(after.order.refundedAmount).toBe(payment.amount);
    expect(after.reversed).toBe(earned);
    expect(after.reversalRows).toBe(1);
    expect(await netBalanceOf(seller._id)).toBe(0);
    expect(after.commission.status).toBe(COMMISSION_STATUS.REVERSED);
    expect(after.commission.reversedAmount).toBe(commission.amount);
    expect(after.commission.reversals).toHaveLength(1);
  });

  it('PROCESSED delivered again reverses nothing more', async () => {
    const { orderId, payment, refundId, earned } = await pendingRefund({ referred: true });

    await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_done_2' }));
    // The same delivery again, and then the same news under a new event id.
    await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_done_2' }));
    const third = await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_done_3' }));

    expect(third.status).toBe(200);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refundedAmount).toBe(payment.amount);
    expect(after.reversed).toBe(earned);
    expect(after.reversalRows).toBe(1);
    expect(after.commission.reversals).toHaveLength(1);
  });

  it('TWO processed callbacks arriving together complete it once', async () => {
    const { orderId, payment, refundId, earned } = await pendingRefund();

    await Promise.all([
      postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_race_a' })),
      postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_race_b' })),
    ]);

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refunds[0].status).toBe('COMPLETED');
    expect(after.reversed).toBe(earned);
    expect(after.reversalRows).toBe(1);
  });

  it('FAILED marks the SAME row failed, reverses nothing, and frees the amount', async () => {
    const { seller, orderId, payment, refundId } = await pendingRefund({ referred: true });
    const balance = await netBalanceOf(seller._id);
    const rowId = String((await Payment.findById(payment._id)).refunds[0]._id);

    const res = await postWebhook(refundCallback(payment, { refundId, status: 'FAILED', eventId: 'evt_failed_1' }));

    expect(res.status).toBe(200);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(String(after.payment.refunds[0]._id)).toBe(rowId);
    expect(after.payment.refunds[0].status).toBe('FAILED');
    expect(after.payment.refunds[0].completedAt).toBeNull();
    expect(after.payment.refundedAmount).toBe(0);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(after.order.paymentStatus).not.toBe(PAYMENT_STATUS.REFUNDED);
    expect(after.reversed).toBe(0);
    expect(await netBalanceOf(seller._id)).toBe(balance);
    expect(after.commission.reversedAmount).toBe(0);
    expect(await AuditLog.countDocuments({ resourceId: payment._id, action: AUDIT_ACTIONS.REFUND_FAILED })).toBe(1);

    // The whole amount can be asked for again, under a new key.
    razorpayAnswers('processed');
    const retry = await refund(payment, { idempotencyKey: 'refund-key-0002' });
    expect(retry).toMatchObject({ refunded: true, amount: payment.amount });
    expect((await Payment.findById(payment._id)).refunds.map((entry) => entry.status)).toEqual(['FAILED', 'COMPLETED']);
  });

  it('a refund that FAILED is not revived by a later "processed"', async () => {
    const { orderId, payment, refundId } = await pendingRefund();
    await postWebhook(refundCallback(payment, { refundId, status: 'FAILED', eventId: 'evt_failed_2' }));

    const res = await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_late_1' }));

    expect(res.status).toBe(200);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds[0].status).toBe('FAILED');
    expect(after.payment.refundedAmount).toBe(0);
    expect(after.reversed).toBe(0);
  });

  it('"still pending" changes nothing, and does not stop the later "processed"', async () => {
    const { orderId, payment, refundId, earned } = await pendingRefund();

    await postWebhook(refundCallback(payment, { refundId, status: 'PENDING', eventId: 'evt_wait_1', type: 'refund.created' }));
    expect((await books(orderId, payment._id)).reversed).toBe(0);
    expect((await Payment.findById(payment._id)).refunds[0].status).toBe('PENDING');

    // No gateway event id on either: the two are still told apart.
    await postWebhook(refundCallback(payment, { refundId, status: 'PENDING', type: 'refund.created' }));
    await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED' }));

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refunds[0].status).toBe('COMPLETED');
    expect(after.reversed).toBe(earned);
  });

  it('a callback that does not say the refund is done does not complete it', async () => {
    const { orderId, payment, refundId } = await pendingRefund();

    // A state nobody recognises is read as pending.
    await postWebhook(refundCallback(payment, { refundId, status: 'SETTLING', eventId: 'evt_odd_1', type: 'refund.created' }));

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds[0].status).toBe('PENDING');
    expect(after.reversed).toBe(0);
  });

  it('is refused without a valid signature, and the refund stays pending', async () => {
    const { orderId, payment, refundId } = await pendingRefund();

    const forged = await postWebhook(refundCallback(payment, { refundId, status: 'COMPLETED', eventId: 'evt_forged_1' }), {
      signature: 'not-a-real-signature',
    });

    expect(forged.status).toBe(401);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds[0].status).toBe('PENDING');
    expect(after.payment.refundedAmount).toBe(0);
    expect(after.reversed).toBe(0);
  });
});

describe('a refund made at the gateway itself', () => {
  it('reported as pending is recorded as pending, and completed by its own "processed"', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');

    await postWebhook(refundCallback(payment, { refundId: 'rfnd_dashboard_1', status: 'PENDING', eventId: 'evt_dash_1', type: 'refund.created' }));

    const waiting = await books(orderId, payment._id);
    expect(waiting.payment.refunds).toHaveLength(1);
    expect(waiting.payment.refunds[0].status).toBe('PENDING');
    expect(waiting.payment.refundedAmount).toBe(0);
    expect(waiting.reversed).toBe(0);

    await postWebhook(refundCallback(payment, { refundId: 'rfnd_dashboard_1', status: 'COMPLETED', eventId: 'evt_dash_2' }));

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refunds[0].status).toBe('COMPLETED');
    expect(after.reversed).toBe(earned);
  });

  it('reported as failed writes nothing at all', async () => {
    const { orderId, payment } = await settledOrder();

    const res = await postWebhook(refundCallback(payment, { refundId: 'rfnd_dashboard_2', status: 'FAILED', eventId: 'evt_dash_3' }));

    expect(res.status).toBe(200);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(0);
    expect(after.reversed).toBe(0);
  });
});

/* ========================================================================== *
 * 3, 19 · Failed
 * ========================================================================== */

describe('a refund Razorpay REFUSED', () => {
  it('is recorded as failed, moves nothing, and is not called a refund issued', async () => {
    const buyer = await referredBuyer();
    const { seller, orderId, payment } = await settledOrder({ buyer });
    const balance = await netBalanceOf(seller._id);
    razorpayAnswers('failed');

    await expect(refund(payment)).rejects.toMatchObject({ statusCode: 503 });

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refunds[0].status).toBe('FAILED');
    expect(after.payment.refundedAmount).toBe(0);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(after.order.paymentStatus).not.toBe(PAYMENT_STATUS.REFUNDED);
    expect(after.reversed).toBe(0);
    expect(await netBalanceOf(seller._id)).toBe(balance);
    expect(after.commission.reversedAmount).toBe(0);

    expect(await AuditLog.countDocuments({ resourceId: payment._id, action: AUDIT_ACTIONS.REFUND_ISSUED })).toBe(0);
    const failed = await AuditLog.findOne({ resourceId: payment._id, action: AUDIT_ACTIONS.REFUND_FAILED });
    expect(failed.message).toMatch(/nothing was refunded/i);
  });

  it('the administrator is told it was not refunded', async () => {
    const admin = await adminAccount();
    const { payment } = await settledOrder();
    razorpayAnswers('failed');

    const res = await authed(admin.token)
      .post(`${ADMIN}/payments/${payment._id}/refund`)
      .send({ reason: 'Goods returned', idempotencyKey: 'admin-failed-0001' });

    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/nothing was refunded/i);
  });

  it('does not use up the refundable amount, and the same key is not sent to the gateway again', async () => {
    const { payment } = await settledOrder();
    const gateway = razorpayAnswers('failed');
    await expect(refund(payment, { idempotencyKey: 'refund-fails-0001' })).rejects.toMatchObject({ statusCode: 503 });

    // The same key: answered from the record, with what became of it.
    const replay = await refund(payment, { idempotencyKey: 'refund-fails-0001' });
    expect(replay).toMatchObject({ refunded: false, duplicate: true, refundStatus: 'FAILED' });
    expect(gateway.calls).toHaveLength(1);

    // A new attempt can still refund everything.
    vi.restoreAllMocks();
    razorpayAnswers('processed');
    const retry = await refund(payment, { idempotencyKey: 'refund-works-0002' });
    expect(retry).toMatchObject({ refunded: true, amount: payment.amount });
  });

  it('a gateway that cannot be reached still writes nothing, exactly as before', async () => {
    const { orderId, payment } = await settledOrder();
    vi.spyOn(mockProvider, 'refund').mockRejectedValue(Object.assign(new Error('gateway unreachable'), { statusCode: 503 }));

    await expect(refund(payment)).rejects.toThrow('gateway unreachable');

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(0);
    expect(after.reversed).toBe(0);
  });
});

/* ========================================================================== *
 * 14–16 · Once, however it is asked
 * ========================================================================== */

describe('asked more than once', () => {
  it('the same key refunds once and asks the gateway once', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    const gateway = razorpayAnswers('processed');

    const first = await refund(payment, { idempotencyKey: 'refund-same-key' });
    const second = await refund(payment, { idempotencyKey: 'refund-same-key' });

    expect(first.refunded).toBe(true);
    expect(second).toMatchObject({ refunded: false, duplicate: true, refundStatus: 'COMPLETED' });
    expect(gateway.calls).toHaveLength(1);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.reversed).toBe(earned);
    expect(after.reversalRows).toBe(1);
  });

  it('the same key, while the first is still pending, does not ask the gateway again', async () => {
    const { payment } = await settledOrder();
    const gateway = razorpayAnswers('pending');

    await refund(payment, { idempotencyKey: 'refund-pending-key' });
    const again = await refund(payment, { idempotencyKey: 'refund-pending-key' });

    expect(again).toMatchObject({ refunded: false, duplicate: true, pending: true, refundStatus: 'PENDING' });
    expect(gateway.calls).toHaveLength(1);
    expect((await Payment.findById(payment._id)).refunds).toHaveLength(1);
  });

  it('FIVE concurrent requests with one key leave one refund and one reversal', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    // The gateway's own idempotency: one refund id for one key.
    razorpayAnswers('processed', { refundId: 'rfnd_one_for_the_key' });

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => refund(payment, { idempotencyKey: 'refund-concurrent-key' })),
    );

    const fulfilled = results.filter((entry) => entry.status === 'fulfilled').map((entry) => entry.value);
    expect(fulfilled.filter((entry) => entry.refunded)).toHaveLength(1);
    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.payment.refundedAmount).toBe(payment.amount);
    expect(after.reversed).toBe(earned);
    expect(after.reversalRows).toBe(1);
  });

  it('FIVE concurrent requests with different keys cannot refund more than was paid', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    razorpayAnswers('pending');

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) => refund(payment, { idempotencyKey: `refund-different-${index}` })),
    );

    expect(results.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1);
    const after = await books(orderId, payment._id);
    const held = after.payment.refunds.filter((entry) => entry.status !== 'FAILED').reduce((sum, entry) => sum + entry.amount, 0);
    expect(held).toBe(payment.amount);
    expect(after.reversed).toBe(0);
    expect(earned).toBeGreaterThan(0);
  });

  it('a partial refund and then the rest add up exactly', async () => {
    const buyer = await referredBuyer();
    const { seller, orderId, payment } = await settledOrder({ buyer });
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    const fee = await totalOf(orderId, 'PLATFORM_FEE');
    const commission = await Commission.findOne({ order: orderId });
    const first = Math.floor(payment.amount / 4);
    razorpayAnswers('processed');

    const one = await refund(payment, { amount: first, idempotencyKey: 'refund-part-one' });
    const midway = await books(orderId, payment._id);
    const two = await refund(payment, { idempotencyKey: 'refund-part-two' });

    expect(one).toMatchObject({ refunded: true, amount: first });
    expect(midway.payment.refundedAmount).toBe(first);
    expect(midway.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(midway.reversed).toBeGreaterThan(0);
    expect(midway.reversed).toBeLessThan(earned);

    expect(two).toMatchObject({ refunded: true, amount: payment.amount - first });
    const after = await books(orderId, payment._id);
    expect(after.payment.refundedAmount).toBe(payment.amount);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
    expect(after.reversed).toBe(earned);
    expect(after.feeReturned).toBe(fee);
    expect(await netBalanceOf(seller._id)).toBe(0);
    expect(after.commission.reversedAmount).toBe(commission.amount);
    expect(after.commission.status).toBe(COMMISSION_STATUS.REVERSED);
  });

  it('a pending part and a processed part: only the processed part is reversed until the other completes', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    const half = Math.floor(payment.amount / 2);

    const pending = razorpayAnswers('pending');
    await refund(payment, { amount: half, idempotencyKey: 'refund-half-pending' });
    vi.restoreAllMocks();
    razorpayAnswers('processed');
    await refund(payment, { idempotencyKey: 'refund-half-processed' });
    vi.restoreAllMocks();

    const midway = await books(orderId, payment._id);
    expect(midway.payment.refundedAmount).toBe(payment.amount - half);
    expect(midway.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(midway.reversed).toBeLessThan(earned);

    await postWebhook(refundCallback(payment, { refundId: pending.refundId, status: 'COMPLETED', amount: half, eventId: 'evt_half_done' }));

    const after = await books(orderId, payment._id);
    expect(after.payment.refundedAmount).toBe(payment.amount);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.reversed).toBe(earned);
  });
});

/* ========================================================================== *
 * 17 · The mock provider, exactly as it was
 * ========================================================================== */

describe('the mock provider is unchanged', () => {
  it('still completes a refund at once, with the books moved', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');

    const direct = await mockProvider.refund({ payment, amount: 100, idempotencyKey: 'mock-direct' });
    expect(direct.status).toBe('COMPLETED');

    const result = await refund(payment);

    expect(result).toMatchObject({ refunded: true, pending: false, refundStatus: 'COMPLETED', duplicate: false });
    const after = await books(orderId, payment._id);
    expect(after.payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(after.reversed).toBe(earned);
  });

  it('its refund callback, sent with no state as before, is still a completed refund', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');

    await postWebhook(refundCallback(payment, { refundId: 'rfnd_mock_plain', eventId: 'evt_mock_plain', type: 'refund.processed' }));

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds[0].status).toBe('COMPLETED');
    expect(after.reversed).toBe(earned);
  });

  it('its echo of a refund we already completed is still not recorded twice', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    await refund(payment);
    const refundId = (await Payment.findById(payment._id)).refunds[0].providerRefundId;

    await postWebhook(refundCallback(payment, { refundId, eventId: 'evt_mock_echo', type: 'refund.processed' }));

    const after = await books(orderId, payment._id);
    expect(after.payment.refunds).toHaveLength(1);
    expect(after.reversed).toBe(earned);
    expect(after.reversalRows).toBe(1);
  });
});
