import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  PRODUCT_STATUS,
} from '../../src/constants/status.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation, { RESERVATION_STATUS } from '../../src/models/InventoryReservation.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService, {
  STOCK_SHORTFALL_REASON,
} from '../../src/services/payment.service.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import {
  signResult,
  signWebhookBody,
  __resetMockGateway,
  __setMockGatewayStatus,
  __setMockRefundBehaviour,
  __setMockStatusLookupDown,
} from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  A CAPTURE THAT ARRIVES AFTER THIS SYSTEM CLOSED THE ATTEMPT
 * ==========================================================================
 *
 * The expiry sweep used to fail an expired attempt without asking the gateway,
 * and a capture that arrived afterwards found the attempt "already settled" and
 * was dropped: the customer charged, the order unpaid, nobody told.
 *
 * Now:
 *   - the sweep asks the provider first, where it has a lookup (the mock does):
 *     captured -> applied; not captured -> expired as before; no answer ->
 *     left open and asked again, up to a bound;
 *   - a VERIFIED capture (signed webhook, provider-checked browser return) is
 *     applied even to a FAILED/CANCELLED attempt — a late capture — through
 *     Task 3's stock-safe path: stock re-taken, or the order cancelled and
 *     refunded if it sold out;
 *   - money for an order that no longer awaits it is recorded and refunded,
 *     and the order is left exactly as it is;
 *   - duplicates change nothing, and a refund that fails is never shown as done.
 *
 * Everything is checked in the database; the gateway is the mock, whose own
 * record of each attempt the specs set (`__setMockGatewayStatus`).
 */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';
const MINUTE = 60_000;

let seller;

beforeEach(async () => {
  __resetMockGateway();
  ({ seller } = await makeSeller());
});

async function publishedProduct(stock) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );
  return product;
}

async function placedOrder({ quantity = 2, stock = 10, product: existing } = {}) {
  const session = await registerAndLogin();
  const product = existing ?? (await publishedProduct(stock));
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(session.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, product, orderId: placed.body.data.order.id };
}

async function startPayment(token, orderId) {
  const started = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return started.body.data.payment.paymentId;
}

/** The gateway's signed "captured" callback. */
async function capturedWebhook(paymentId, eventId) {
  const payment = await Payment.findById(paymentId);
  const raw = JSON.stringify({
    id: eventId,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: `bank_ref_${eventId}`,
    amount: payment.amount,
    currency: 'INR',
  });
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
}

/** The attempt's time is up, `minutes` ago. */
const expireAttempt = (paymentId, minutes = 0.05) =>
  Payment.updateOne({ _id: paymentId }, { $set: { expiresAt: new Date(Date.now() - minutes * MINUTE) } });

const gatewaySays = async (paymentId, record) => {
  const { providerPaymentId } = await Payment.findById(paymentId);
  __setMockGatewayStatus(providerPaymentId, record);
};

const bucketOf = async (productId) => (await Inventory.findOne({ product: productId }).lean()).buckets.ALL;
const reservationsFor = (orderId) => InventoryReservation.find({ order: orderId }).lean();
const committedHolds = async (orderId) =>
  (await reservationsFor(orderId)).filter((hold) => hold.status === RESERVATION_STATUS.COMMITTED);
const historyOf = async (paymentId) => (await Payment.findById(paymentId)).statusHistory.map((entry) => entry.status);

/** Expired by the sweep while the gateway still said "not captured": what used to lose the money. */
async function expiredBySweep(token, orderId) {
  const paymentId = await startPayment(token, orderId);
  await expireAttempt(paymentId);
  const swept = await paymentService.expireStaleAttempts({ limit: 10 });
  expect(swept.expired).toBe(1);
  const payment = await Payment.findById(paymentId);
  expect(payment.status).toBe(PAYMENT_TXN_STATUS.FAILED);
  expect(payment.failure.code).toBe('EXPIRED');
  return paymentId;
}

/* ========================================================================== */

describe('the expiry sweep asks the gateway before closing an attempt', () => {
  it('1 — the gateway reports a capture: applied, not expired; the order confirmed and stock taken once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await expireAttempt(paymentId);
    await gatewaySays(paymentId, { status: 'PAID', reference: 'gw_captured' });

    const swept = await paymentService.expireStaleAttempts({ limit: 10 });

    expect(swept).toMatchObject({ expired: 0, captured: 1, deferred: 0 });
    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.verification.verifiedVia).toBe('PROVIDER_STATUS');
    expect(payment.verification.reference).toBe('gw_captured');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('3 — the gateway reports no capture (failed, or never completed): expired and stock released, as before', async () => {
    for (const status of ['FAILED', 'PENDING', 'CANCELLED']) {
      // eslint-disable-next-line no-await-in-loop
      const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
      // eslint-disable-next-line no-await-in-loop
      const paymentId = await startPayment(token, orderId);
      // eslint-disable-next-line no-await-in-loop
      await expireAttempt(paymentId);
      // eslint-disable-next-line no-await-in-loop
      await gatewaySays(paymentId, { status });

      // eslint-disable-next-line no-await-in-loop
      const swept = await paymentService.expireStaleAttempts({ limit: 10 });

      expect(swept, status).toMatchObject({ expired: 1, captured: 0, deferred: 0 });
      // eslint-disable-next-line no-await-in-loop
      const payment = await Payment.findById(paymentId);
      expect(payment.status, status).toBe(PAYMENT_TXN_STATUS.FAILED);
      expect(payment.failure.code).toBe('EXPIRED');
      // eslint-disable-next-line no-await-in-loop
      expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
      // eslint-disable-next-line no-await-in-loop
      expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
    }
  });

  it('4 — the gateway cannot be reached: the attempt is left open and asked again — then expired past the bound', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await expireAttempt(paymentId);
    __setMockStatusLookupDown(true);

    // Not assumed failed: still open, stock still held.
    expect(await paymentService.expireStaleAttempts({ limit: 10 })).toMatchObject({ expired: 0, captured: 0, deferred: 1 });
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(await bucketOf(product._id)).toMatchObject({ available: 8, reserved: 2 });

    // The gateway is back and says it captured: applied on the next run.
    __setMockStatusLookupDown(false);
    await gatewaySays(paymentId, { status: 'PAID' });
    expect(await paymentService.expireStaleAttempts({ limit: 10 })).toMatchObject({ captured: 1 });
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('4b — still no answer an hour past expiry: expired as before, saying the gateway could not confirm it', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await expireAttempt(paymentId, 61);
    __setMockStatusLookupDown(true);

    expect(await paymentService.expireStaleAttempts({ limit: 10 })).toMatchObject({ expired: 1, deferred: 0 });
    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(payment.failure.code).toBe('EXPIRED');
    expect(payment.failure.message).toMatch(/could not confirm/i);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
  });

  it('a capture reported with a different amount is not applied', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await expireAttempt(paymentId);
    await gatewaySays(paymentId, { status: 'PAID', amount: 1 });

    await paymentService.expireStaleAttempts({ limit: 10 });

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(payment.failure.code).toBe('AMOUNT_MISMATCH');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10 });
  });
});

describe('a verified capture arriving after the attempt was marked FAILED', () => {
  it('2, 7 — applied as a late capture: stock re-taken once, the order confirmed, the history kept', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3, stock: 10 });
    const paymentId = await expiredBySweep(token, orderId);
    // The attempt's stock went back on the shelf when it expired.
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });

    const delivered = await capturedWebhook(paymentId, 'evt_late_1');
    expect(delivered.status).toBeLessThan(400);

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.verification.verifiedVia).toBe('WEBHOOK');
    // The decline is not erased: FAILED stays in the history, the PAID entry says why.
    const history = payment.statusHistory.map((entry) => entry.status);
    expect(history.indexOf(PAYMENT_TXN_STATUS.FAILED)).toBeLessThan(history.lastIndexOf(PAYMENT_TXN_STATUS.PAID));
    expect(payment.statusHistory.at(-1).note).toMatch(/late capture/i);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(await committedHolds(orderId)).toHaveLength(1);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 7, available: 7, reserved: 0 });
  });

  it('the customer\'s browser bringing the gateway\'s verified result back also settles it', async () => {
    const { token, orderId } = await placedOrder({ quantity: 1, stock: 10 });
    const paymentId = await expiredBySweep(token, orderId);
    const payment = await Payment.findById(paymentId);

    const res = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({
        providerPayload: {
          outcome: 'PAID',
          signature: signResult({
            providerPaymentId: payment.providerPaymentId,
            amount: payment.amount,
            currency: payment.currency,
            outcome: 'PAID',
          }),
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.data.verified).toBe(true);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('a second attempt the customer opened meanwhile is closed, and the stock it held is the one used', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const first = await expiredBySweep(token, orderId);
    const second = await startPayment(token, orderId);
    expect(second).not.toBe(first);
    expect(await bucketOf(product._id)).toMatchObject({ available: 8, reserved: 2 });

    await capturedWebhook(first, 'evt_late_sibling');

    expect((await Payment.findById(first)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    const closed = await Payment.findById(second);
    expect(closed.status).toBe(PAYMENT_TXN_STATUS.CANCELLED);
    expect(closed.failure.code).toBe('SUPERSEDED');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await committedHolds(orderId)).toHaveLength(1);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('8, 9 — another buyer took the last unit: never confirmed — cancelled and refunded in full', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    const paymentId = await expiredBySweep(first.token, first.orderId);
    const second = await placedOrder({ quantity: 1, product });
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });

    await capturedWebhook(paymentId, 'evt_late_soldout');

    const order = await Order.findById(first.orderId);
    expect(order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(order.cancellationReason).toBe(STOCK_SHORTFALL_REASON);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(payment.amount);
    expect(payment.refunds).toHaveLength(1);
    expect(await historyOf(paymentId)).toEqual(
      expect.arrayContaining([PAYMENT_TXN_STATUS.FAILED, PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.REFUNDED]),
    );
    // Nothing oversold: the unit is still the second buyer's.
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
    expect((await Order.findById(second.orderId)).stockReserved).toBe(true);
  });
});

describe('refunds that cannot complete are never shown as done', () => {
  async function soldOutLateCapture() {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    const paymentId = await expiredBySweep(first.token, first.orderId);
    await placedOrder({ quantity: 1, product });
    return { orderId: first.orderId, paymentId, product };
  }

  it('9 — the gateway refuses the refund: recorded as FAILED, nothing refunded, the order not marked refunded', async () => {
    const { orderId, paymentId } = await soldOutLateCapture();
    __setMockRefundBehaviour('FAILED');

    expect((await capturedWebhook(paymentId, 'evt_refund_refused')).status).toBeLessThan(400);

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.refundedAmount ?? 0).toBe(0);
    expect(payment.refunds.map((entry) => entry.status)).toEqual(['FAILED']);
    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
  });

  it('9 — the gateway cannot be reached for the refund: nothing recorded as refunded', async () => {
    const { orderId, paymentId } = await soldOutLateCapture();
    __setMockRefundBehaviour('THROW');

    expect((await capturedWebhook(paymentId, 'evt_refund_unreachable')).status).toBeLessThan(400);

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.refundedAmount ?? 0).toBe(0);
    expect(payment.refunds).toHaveLength(0);
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
  });

  it('9 — the capture delivered again does not refund twice', async () => {
    const { paymentId } = await soldOutLateCapture();

    await capturedWebhook(paymentId, 'evt_refund_once_a');
    await capturedWebhook(paymentId, 'evt_refund_once_b');
    await capturedWebhook(paymentId, 'evt_refund_once_a');

    const payment = await Payment.findById(paymentId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(payment.amount);
  });
});

describe('money for an order that no longer awaits it', () => {
  it('the order was paid by another attempt: the late capture is refunded; the order and its earnings untouched', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const first = await expiredBySweep(token, orderId);
    const second = await startPayment(token, orderId);
    await capturedWebhook(second, 'evt_second_paid');
    const paid = await Order.findById(orderId);
    expect(paid.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(String(paid.payment.paymentId)).toBe(second);

    await capturedWebhook(first, 'evt_first_late');

    const surplus = await Payment.findById(first);
    expect(surplus.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(surplus.refundedAmount).toBe(surplus.amount);
    const order = await Order.findById(orderId);
    // Still paid, by the other attempt — not "refunded", not touched.
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(String(order.payment.paymentId)).toBe(second);
    expect((await Payment.findById(second)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    // Stock taken once, by the order — not again for the surplus money.
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('the order was cancelled by its customer meanwhile: the capture is refunded, the order stays cancelled', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await expiredBySweep(token, orderId);
    expect((await authed(token).post(`${ORDERS}/${orderId}/cancel`).send({})).status).toBe(200);

    await capturedWebhook(paymentId, 'evt_after_cancel');

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(payment.refundedAmount).toBe(payment.amount);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
  });
});

describe('races and duplicates', () => {
  it('5 — the expiry sweep and the capture webhook arriving together never lose the money or take stock twice', async () => {
    for (let round = 0; round < 3; round += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 6 });
      // eslint-disable-next-line no-await-in-loop
      const paymentId = await startPayment(token, orderId);
      // eslint-disable-next-line no-await-in-loop
      await expireAttempt(paymentId);
      // The gateway's lookup still says "not captured" — the webhook is the news.

      // eslint-disable-next-line no-await-in-loop
      await Promise.all([paymentService.expireStaleAttempts({ limit: 10 }), capturedWebhook(paymentId, `evt_race_${round}`)]);

      // eslint-disable-next-line no-await-in-loop
      const payment = await Payment.findById(paymentId);
      expect(payment.status, `round ${round}`).toBe(PAYMENT_TXN_STATUS.PAID);
      // eslint-disable-next-line no-await-in-loop
      expect((await Order.findById(orderId)).status, `round ${round}`).toBe(ORDER_STATUS.CONFIRMED);
      // eslint-disable-next-line no-await-in-loop
      expect(await committedHolds(orderId), `round ${round}`).toHaveLength(1);
      // eslint-disable-next-line no-await-in-loop
      expect(await bucketOf(product._id), `round ${round}`).toMatchObject({ onHand: 4, available: 4, reserved: 0 });
    }
  });

  it('6 — duplicate late-capture events and simultaneous callbacks apply once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await expiredBySweep(token, orderId);

    const results = await Promise.all([
      capturedWebhook(paymentId, 'evt_dup_1'),
      capturedWebhook(paymentId, 'evt_dup_2'),
      paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.PAID, source: 'WEBHOOK' }),
    ]);
    await capturedWebhook(paymentId, 'evt_dup_1');

    expect(results.slice(0, 2).every((res) => res.status < 400)).toBe(true);
    expect((await historyOf(paymentId)).filter((status) => status === PAYMENT_TXN_STATUS.PAID)).toHaveLength(1);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await committedHolds(orderId)).toHaveLength(1);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('a REFUNDED payment is never paid again, whatever arrives', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    const paymentId = await expiredBySweep(first.token, first.orderId);
    await placedOrder({ quantity: 1, product });
    await capturedWebhook(paymentId, 'evt_refunded_a');
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);

    const again = await paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.PAID, source: 'WEBHOOK' });

    expect(again.changed).toBe(false);
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });
});

describe('10 — the ordinary paths are unchanged', () => {
  it('a payment captured while live confirms the order and takes the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await capturedWebhook(paymentId, 'evt_live');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await historyOf(paymentId)).not.toContain(PAYMENT_TXN_STATUS.FAILED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('an attempt that has not expired is not even looked up, and is left alone', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await gatewaySays(paymentId, { status: 'PAID' });

    expect(await paymentService.expireStaleAttempts({ limit: 10 })).toMatchObject({ expired: 0, captured: 0, examined: 0 });
    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect(await bucketOf(product._id)).toMatchObject({ available: 8, reserved: 2 });
  });
});
