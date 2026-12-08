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
import env from '../../src/config/env.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation, { RESERVATION_STATUS } from '../../src/models/InventoryReservation.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService, { STOCK_SHORTFALL_REASON } from '../../src/services/payment.service.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  A STOCK HOLD MUST COVER THE PAYMENT THAT IS PAYING FOR IT
 * ==========================================================================
 *
 * A hold is stamped with an expiry when the order is placed. Starting a payment
 * used to reuse it without extending it, so an attempt opened late in that
 * window could still be live when the hold lapsed: the sweep put the units back
 * on the shelf and cleared the order's reservation, and a payment that then
 * succeeded skipped the decrement (`if (order.reservationId)`) and confirmed
 * the order anyway — stock sold twice.
 *
 * Now: starting a payment extends the hold to the attempt's expiry (plus a
 * short grace); the sweep re-checks expiry inside its own transaction; and a
 * payment that succeeds with no live hold either takes the stock again,
 * atomically, or — if someone else has bought it — is never confirmed: the
 * order is cancelled and the payment refunded.
 *
 * reservationExpiry.api.test.js covers a hold that lapsed BEFORE a payment
 * began; this file is about a hold and a payment that overlap.
 *
 * Assertions read the stock counters directly. `onHand = available + reserved`
 * must hold throughout, and each sale must leave `onHand` exactly once lower.
 */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';

const MINUTE = 60_000;
/** The grace payment.service gives a hold beyond its attempt (HOLD_GRACE_MINUTES). */
const GRACE = 5 * MINUTE;

let seller;

beforeEach(async () => {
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
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  return { ...session, product, placed, orderId: placed.body?.data?.order?.id };
}

async function startPayment(token, orderId) {
  const started = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return started.body.data.payment.paymentId;
}

async function payViaWebhook(paymentId, id) {
  const payment = await Payment.findById(paymentId);
  const raw = JSON.stringify({
    id,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: `bank_ref_${id}`,
    amount: payment.amount,
    currency: 'INR',
  });
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
}

const bucketOf = async (productId) => (await Inventory.findOne({ product: productId }).lean()).buckets.ALL;
const holdOf = async (orderId) => {
  const order = await Order.findById(orderId);
  return order.reservationId ? InventoryReservation.findById(order.reservationId) : null;
};
const reservationsFor = (orderId) => InventoryReservation.find({ order: orderId }).lean();

/** The hold lapses and the sweep runs: what used to happen mid-payment. */
async function lapseAndSweep(orderId) {
  const order = await Order.findById(orderId);
  await InventoryReservation.updateOne(
    { _id: order.reservationId },
    { $set: { expiresAt: new Date(Date.now() - 1_000) } },
  );
  const swept = await inventoryService.releaseExpired();
  expect(swept.released).toBeGreaterThanOrEqual(1);
  const after = await Order.findById(orderId);
  expect(after.reservationId, 'the sweep should have cleared the order\'s hold').toBeNull();
}

const consistent = (bucket) => expect(bucket.onHand).toBe(bucket.available + bucket.reserved);

describe('a payment that completes while its hold is valid', () => {
  it('confirms the order and takes the units off the shelf exactly once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);

    expect((await payViaWebhook(paymentId, 'evt_normal')).status).toBeLessThan(400);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect((await holdOf(orderId)).status).toBe(RESERVATION_STATUS.COMMITTED);
    expect(await reservationsFor(orderId)).toHaveLength(1);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });
});

describe('starting a payment keeps the hold alive for the attempt', () => {
  it('extends a hold near its expiry to the attempt\'s expiry plus the grace — no further', async () => {
    const { token, orderId } = await placedOrder();
    const placedHold = await holdOf(orderId);
    // Placed long ago: one minute of the hold left.
    await InventoryReservation.updateOne({ _id: placedHold._id }, { $set: { expiresAt: new Date(Date.now() + MINUTE) } });

    const paymentId = await startPayment(token, orderId);
    const payment = await Payment.findById(paymentId);
    const hold = await holdOf(orderId);

    // The same hold, kept — not a second one.
    expect(String(hold._id)).toBe(String(placedHold._id));
    expect(hold.status).toBe(RESERVATION_STATUS.HELD);
    // Covers the attempt, plus the grace, and no more than that.
    const coverage = hold.expiresAt.getTime() - payment.expiresAt.getTime();
    expect(coverage).toBeGreaterThanOrEqual(GRACE - 1_000);
    expect(coverage).toBeLessThanOrEqual(GRACE + 1_000);
    expect(payment.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(env.PAYMENT_ATTEMPT_TTL_MINUTES * MINUTE);

    // The reservation sweep has nothing to reclaim while the attempt is live.
    expect((await inventoryService.releaseExpired()).released).toBe(0);
    expect((await holdOf(orderId)).status).toBe(RESERVATION_STATUS.HELD);
  });

  it('never shortens a hold that already outlasts the attempt', async () => {
    const { token, orderId } = await placedOrder();
    const far = new Date(Date.now() + 120 * MINUTE);
    await InventoryReservation.updateOne({ _id: (await holdOf(orderId))._id }, { $set: { expiresAt: far } });

    await startPayment(token, orderId);

    expect((await holdOf(orderId)).expiresAt.getTime()).toBe(far.getTime());
  });

  it('a hold past its expiry but not yet swept is kept, not lost, when payment starts', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const placedHold = await holdOf(orderId);
    await InventoryReservation.updateOne({ _id: placedHold._id }, { $set: { expiresAt: new Date(Date.now() - MINUTE) } });

    const paymentId = await startPayment(token, orderId);

    // The units were still held, so the hold is extended rather than replaced.
    expect(String((await holdOf(orderId))._id)).toBe(String(placedHold._id));
    expect((await inventoryService.releaseExpired()).released).toBe(0);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 8, reserved: 2 });

    await payViaWebhook(paymentId, 'evt_near_expiry');
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('another buyer cannot take the last unit while a payment is holding it', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    await InventoryReservation.updateOne({ _id: (await holdOf(first.orderId))._id }, { $set: { expiresAt: new Date(Date.now() + MINUTE) } });
    await startPayment(first.token, first.orderId);

    // The placement window would be over by now; the payment keeps the unit.
    expect((await inventoryService.releaseExpired()).released).toBe(0);
    const second = await placedOrder({ quantity: 1, product });

    expect(second.placed.status).toBe(400);
    expect(second.placed.body.errors).toEqual([{ field: 'quantity', message: 'Insufficient stock' }]);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
  });
});

describe('a payment that succeeds after its hold lapsed', () => {
  it('stock still available: takes it again, atomically, and confirms with exactly one decrement', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await lapseAndSweep(orderId);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });

    expect((await payViaWebhook(paymentId, 'evt_after_lapse')).status).toBeLessThan(400);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(order.stockReserved).toBe(true);
    // The lapsed hold stays EXPIRED; a new one was taken and committed.
    const holds = await reservationsFor(orderId);
    expect(holds.map((hold) => hold.status).sort()).toEqual([RESERVATION_STATUS.COMMITTED, RESERVATION_STATUS.EXPIRED].sort());
    expect(String(order.reservationId)).toBe(String(holds.find((hold) => hold.status === RESERVATION_STATUS.COMMITTED)._id));
    const bucket = await bucketOf(product._id);
    expect(bucket).toMatchObject({ onHand: 7, available: 7, reserved: 0 });
    consistent(bucket);
  });

  it('stock bought by someone else: never confirmed — cancelled and refunded, and nothing oversold', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    const paymentId = await startPayment(first.token, first.orderId);
    await lapseAndSweep(first.orderId);

    // A second buyer takes the last unit while the first is still paying.
    const second = await placedOrder({ quantity: 1, product });
    expect(second.placed.status).toBe(201);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });

    // The first buyer's money arrives. The webhook is accepted, not errored.
    expect((await payViaWebhook(paymentId, 'evt_sold_out')).status).toBeLessThan(400);

    const order = await Order.findById(first.orderId);
    expect(order.status, 'an order was confirmed on stock it did not have').toBe(ORDER_STATUS.CANCELLED);
    expect(order.cancellationReason).toBe(STOCK_SHORTFALL_REASON);
    expect(order.statusHistory.map((entry) => entry.status)).toEqual(
      expect.arrayContaining([ORDER_STATUS.PAYMENT_VERIFIED, ORDER_STATUS.CANCELLED]),
    );
    expect(order.stockReserved).toBe(false);
    expect(order.reservationId).toBeNull();

    // The money: recorded as paid (it was), then refunded in full by the system.
    const payment = await Payment.findById(paymentId);
    expect(payment.paidAt).toBeTruthy();
    expect(payment.refundedAmount).toBe(payment.amount);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refunds[0]).toMatchObject({ amount: payment.amount, requestedBy: null });
    // Recorded as the system's decision, not an administrator's.
    const refundedEntry = payment.statusHistory.find((entry) => entry.status === PAYMENT_TXN_STATUS.REFUNDED);
    expect(refundedEntry?.source).toBe('SYSTEM');
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);

    // Nothing oversold: the unit is still the second buyer's, and only theirs.
    const bucket = await bucketOf(product._id);
    expect(bucket).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
    consistent(bucket);
    expect((await Order.findById(second.orderId)).stockReserved).toBe(true);
    expect((await reservationsFor(first.orderId)).map((hold) => hold.status)).toEqual([RESERVATION_STATUS.EXPIRED]);
  });

  it('a multi-line order is all or nothing: one short line takes none of the others', async () => {
    const plenty = await publishedProduct(10);
    const scarce = await publishedProduct(1);
    const buyer = await registerAndLogin();
    const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
    await authed(buyer.token).post(`${CART}/items`).send({ productId: plenty.id, quantity: 2 });
    await authed(buyer.token).post(`${CART}/items`).send({ productId: scarce.id, quantity: 1 });
    const placed = await authed(buyer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const orderId = placed.body.data.order.id;

    const paymentId = await startPayment(buyer.token, orderId);
    await lapseAndSweep(orderId);
    await placedOrder({ quantity: 1, product: scarce });

    await payViaWebhook(paymentId, 'evt_partial_short');

    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
    // The plentiful line was not taken either: the aborted transaction rolled it back.
    expect(await bucketOf(plenty._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
    expect(await bucketOf(scarce._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
  });
});

describe('duplicate and racing success callbacks', () => {
  it('a duplicated success, sequential and concurrent, takes the stock once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    await lapseAndSweep(orderId);

    const results = await Promise.all([
      paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.PAID, source: 'WEBHOOK' }),
      paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.PAID, source: 'CLIENT' }),
    ]);
    const again = await paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.PAID, source: 'WEBHOOK' });

    expect(results.filter((result) => result.changed)).toHaveLength(1);
    expect(again.changed).toBe(false);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
    expect((await reservationsFor(orderId)).filter((hold) => hold.status === RESERVATION_STATUS.COMMITTED)).toHaveLength(1);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('a duplicated success on a sold-out order refunds once', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });
    const paymentId = await startPayment(first.token, first.orderId);
    await lapseAndSweep(first.orderId);
    await placedOrder({ quantity: 1, product });

    await Promise.all([payViaWebhook(paymentId, 'evt_dup_a'), payViaWebhook(paymentId, 'evt_dup_b')]);
    await payViaWebhook(paymentId, 'evt_dup_a');

    const payment = await Payment.findById(paymentId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(payment.amount);
    expect((await Order.findById(first.orderId)).status).toBe(ORDER_STATUS.CANCELLED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
  });

  it('the reservation sweep racing the success callback never sells the stock twice', async () => {
    for (let round = 0; round < 4; round += 1) {
      // eslint-disable-next-line no-await-in-loop
      const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 5 });
      // eslint-disable-next-line no-await-in-loop
      const paymentId = await startPayment(token, orderId);
      // The hold has just lapsed; the sweep and the money arrive together.
      // eslint-disable-next-line no-await-in-loop
      await InventoryReservation.updateOne({ order: orderId }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });

      // eslint-disable-next-line no-await-in-loop
      await Promise.all([
        inventoryService.releaseExpired(),
        paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.PAID, source: 'WEBHOOK' }),
      ]);

      // eslint-disable-next-line no-await-in-loop
      const order = await Order.findById(orderId);
      expect(order.status, `round ${round}`).toBe(ORDER_STATUS.CONFIRMED);
      // eslint-disable-next-line no-await-in-loop
      const holds = await reservationsFor(orderId);
      expect(holds.filter((hold) => hold.status === RESERVATION_STATUS.COMMITTED), `round ${round}`).toHaveLength(1);
      expect(holds.filter((hold) => hold.status === RESERVATION_STATUS.HELD), `round ${round}`).toHaveLength(0);
      // eslint-disable-next-line no-await-in-loop
      const bucket = await bucketOf(product._id);
      expect(bucket, `round ${round}`).toMatchObject({ onHand: 3, available: 3, reserved: 0 });
      consistent(bucket);
    }
  });
});

describe('failed and abandoned attempts still give the stock back on time', () => {
  it('a failed attempt releases the stock at once and leaves the order payable', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);

    await paymentService.applyOutcome({ paymentId, outcome: PROVIDER_OUTCOME.FAILED, failure: { code: 'DECLINED', message: 'Declined' } });

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.FAILED);
    expect(order.stockReserved).toBe(false);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
  });

  it('an abandoned attempt is released by the payment sweep when it expires — the hold outlives it until then', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = await startPayment(token, orderId);
    const hold = await holdOf(orderId);
    const payment = await Payment.findById(paymentId);
    // The hold ends after the attempt does, so the payment sweep — not the
    // reservation sweep — is what gives an abandoned attempt's stock back.
    expect(hold.expiresAt.getTime()).toBeGreaterThan(payment.expiresAt.getTime());

    // Not yet expired: nothing moves.
    expect((await paymentService.expireStaleAttempts({ limit: 10 })).expired).toBe(0);
    expect(await bucketOf(product._id)).toMatchObject({ available: 8, reserved: 2 });

    // The attempt's time is up.
    await Payment.updateOne({ _id: paymentId }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });
    expect((await paymentService.expireStaleAttempts({ limit: 10 })).expired).toBe(1);

    expect((await Payment.findById(paymentId)).status).toBe(PAYMENT_TXN_STATUS.FAILED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });
});
