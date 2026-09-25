import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import User from '../../src/models/User.js';
import { ROLES } from '../../src/constants/roles.js';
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
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  A LAPSED HOLD MUST NOT LEAVE THE ORDER CLAIMING ONE
 * ==========================================================================
 *
 * The bug this file exists to prevent: the reservation sweep gave held units
 * back to the shelf but left `Order.stockReserved: true` and `reservationId`
 * pointing at an EXPIRED row. Every consumer downstream reads that flag as
 * "stock is still held" — `payment.initiate` skips re-reserving, then
 * `commitReservation` finds a non-HELD reservation and quietly does nothing —
 * so the order reached CONFIRMED with its units never decremented. Stock sold
 * twice, counters permanently wrong, and no error anywhere.
 *
 * This is the path the PAYMENT sweep never reaches: an order placed and then
 * abandoned before any payment attempt exists has no Payment row to expire, so
 * only the 30-minute reservation sweep touches it.
 *
 * Every test below drives the real endpoints and the real services. Nothing
 * reaches into the flag it is checking.
 */

const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';

let seller;

beforeEach(async () => {
  ({ seller } = await makeSeller());
});

/** COD is off until an administrator switches it on, so these tests do that. */
async function enableCod() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });

  const response = await authed(login.body.data.accessToken)
    .patch('/api/v1/admin/settings')
    .send({ cod: { enabled: true, maxOrderAmount: null } });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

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

/** A real order, placed through the real endpoints, awaiting payment. */
async function placedOrder({ quantity = 2, stock = 10, product: existing } = {}) {
  const session = await registerAndLogin();
  const product = existing ?? (await publishedProduct(stock));

  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });

  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });

  if (placed.status !== 201) {
    throw new Error(`order fixture failed: ${placed.status} ${JSON.stringify(placed.body)}`);
  }

  return { ...session, product, orderId: placed.body.data.order.id };
}

const initiate = (token, orderId, method = 'UPI') =>
  authed(token).post(PAYMENTS).send({ orderId, method });

/** Move a hold's expiry into the past, the way thirty real minutes would. */
const backdateReservation = (reservationId) =>
  InventoryReservation.updateOne(
    { _id: reservationId },
    { $set: { expiresAt: new Date(Date.now() - 1_000) } },
  );

const bucketOf = async (productId) =>
  (await Inventory.findOne({ product: productId })).buckets.ALL;

/** Pay an initiated attempt the way the gateway does: a signed webhook. */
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

  const delivered = await api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);

  expect(delivered.status).toBeLessThan(400);
}

describe('an order whose hold lapses before it is paid', () => {
  it('holds stock at placement, gives it back on expiry, and stops claiming it', async () => {
    const { orderId, product } = await placedOrder({ quantity: 3, stock: 10 });

    // 1. Placed: the units are held, and the order says so.
    const placed = await Order.findById(orderId);
    expect(placed.stockReserved).toBe(true);
    expect(placed.reservationId).toBeTruthy();
    expect(placed.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 7, reserved: 3 });

    // 2. No payment was ever attempted, so no payment sweep will ever see it.
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);

    // 3. Thirty minutes pass and the reservation sweep runs.
    const reservationId = placed.reservationId;
    await backdateReservation(reservationId);
    const swept = await inventoryService.releaseExpired();
    expect(swept.released).toBe(1);

    // 4. The units are back on the shelf and the hold is marked expired.
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });
    expect((await InventoryReservation.findById(reservationId)).status).toBe(
      RESERVATION_STATUS.EXPIRED,
    );

    // 5. THE REGRESSION: the order must not still claim a hold that is gone.
    const after = await Order.findById(orderId);
    expect(after.stockReserved, 'the order kept a phantom reservation flag').toBe(false);
    expect(after.reservationId, 'the order still points at an expired hold').toBeNull();
    // The order itself is untouched — it is still payable.
    expect(after.status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('re-acquires stock on a retry, and the successful retry decrements it exactly once', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 3, stock: 10 });

    const reservationId = (await Order.findById(orderId)).reservationId;
    await backdateReservation(reservationId);
    await inventoryService.releaseExpired();
    expect(await bucketOf(product._id)).toMatchObject({ available: 10, reserved: 0 });

    // 6. The retry re-reserves, because the order no longer claims a hold.
    const retry = await initiate(token, orderId);
    expect(retry.status).toBe(200);

    const reserved = await Order.findById(orderId);
    expect(reserved.stockReserved).toBe(true);
    expect(String(reserved.reservationId)).not.toBe(String(reservationId));
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 7, reserved: 3 });

    // 7. The gateway confirms.
    await payViaWebhook(retry.body.data.payment.paymentId, 'evt_retry_after_expiry');

    // 8. The hold became a real decrement — once, not twice, not never.
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 7, available: 7, reserved: 0 });
    const paid = await Order.findById(orderId);
    expect(paid.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(paid.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect((await InventoryReservation.findById(reserved.reservationId)).status).toBe(
      RESERVATION_STATUS.COMMITTED,
    );
  });

  it('cannot be paid on stock that sold out while the hold was lapsed', async () => {
    // The whole point of re-reserving: the units are no longer promised, so
    // somebody else may take them, and the retry must fail rather than oversell.
    const product = await publishedProduct(1);
    const { token, orderId } = await placedOrder({ quantity: 1, product });

    await backdateReservation((await Order.findById(orderId)).reservationId);
    await inventoryService.releaseExpired();

    // A second buyer takes the last unit in the meantime.
    const second = await placedOrder({ quantity: 1, product });
    expect((await Order.findById(second.orderId)).stockReserved).toBe(true);
    expect(await bucketOf(product._id)).toMatchObject({ available: 0, reserved: 1 });

    // The first buyer's retry is refused, and nothing is oversold.
    const retry = await initiate(token, orderId);
    expect(retry.status).toBeGreaterThanOrEqual(400);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
    expect((await Order.findById(orderId)).stockReserved).toBe(false);
  });
});

describe('the guarantees the fix must not weaken', () => {
  it('still refuses two buyers the same last unit', async () => {
    const product = await publishedProduct(1);
    const first = await placedOrder({ quantity: 1, product });

    const second = await registerAndLogin();
    const address = await authed(second.token).post(ADDRESSES).send(addressInput());
    await authed(second.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
    const placed = await authed(second.token)
      .post(ORDERS)
      .send({ shippingAddressId: address.body.data.address.id });

    expect(placed.status).toBeGreaterThanOrEqual(400);
    expect((await Order.findById(first.orderId)).stockReserved).toBe(true);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 1, available: 0, reserved: 1 });
  });

  it('does not double-reserve when a retry is initiated twice', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });

    // The hold from placement is still live: a second attempt reuses it.
    const again = await initiate(token, orderId);
    expect(again.status).toBe(200);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 8, reserved: 2 });
    expect((await Order.findById(orderId)).stockReserved).toBe(true);
  });

  it('leaves a paid order and its committed hold alone when the sweep runs', async () => {
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });
    const paymentId = (await initiate(token, orderId)).body.data.payment.paymentId;
    await payViaWebhook(paymentId, 'evt_paid_before_sweep');

    const paid = await Order.findById(orderId);
    expect(paid.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });

    // A committed hold is not HELD, so the sweep has nothing to reclaim even
    // with its expiry in the past — and must not touch the paid order.
    await backdateReservation(paid.reservationId);
    const swept = await inventoryService.releaseExpired();
    expect(swept.released).toBe(0);

    const after = await Order.findById(orderId);
    expect(after.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(after.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(String(after.reservationId)).toBe(String(paid.reservationId));
    expect(after.stockReserved).toBe(true);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });

  it('leaves cash on delivery behaving exactly as before', async () => {
    await enableCod();
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });

    // COD on a live hold: confirmed, committed, decremented.
    const cod = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(cod.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.payment.method).toBe('COD');
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.PENDING);
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
    expect((await Payment.findOne({ order: orderId })).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('lets cash on delivery re-reserve after a lapsed hold, instead of confirming on nothing', async () => {
    await enableCod();
    const { token, orderId, product } = await placedOrder({ quantity: 2, stock: 10 });

    await backdateReservation((await Order.findById(orderId)).reservationId);
    await inventoryService.releaseExpired();
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 10, available: 10, reserved: 0 });

    const cod = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(cod.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    // The units are really gone from the shelf, not merely claimed.
    expect(await bucketOf(product._id)).toMatchObject({ onHand: 8, available: 8, reserved: 0 });
  });
});
