import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PAYMENT_METHOD,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  PRODUCT_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import settlementService from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';

/**
 * ==========================================================================
 *  CASH ON DELIVERY
 * ==========================================================================
 *
 * The buyer pays the courier, so the platform hands goods over before it has
 * any money. What these tests hold, in the order a mistake would cost:
 *
 *   1. Nobody but a seller (own orders) or an administrator can make it PAID.
 *   2. It is PAID once, and only after the cash is collected.
 *   3. Nothing settles to a seller before then.
 *   4. The stock is committed like a paid order's, and comes back on cancel.
 *   5. The server alone decides eligibility.
 *   6. Card and UPI behave exactly as before.
 */

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const ADMIN_SETTINGS = '/api/v1/admin/settings';
const vendorCollect = (orderId) => `/api/v1/vendor/b2b/orders/${orderId}/cod/collect`;
const adminCollect = (orderId) => `/api/v1/admin/orders/${orderId}/cod/collect`;

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stockedProduct(seller, available = 20) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();

  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { trackInventory: true, 'buckets.ALL.onHand': available, 'buckets.ALL.available': available } },
  );
  return product;
}

/** A customer with a PAYMENT_PENDING order for `quantity` of the product. */
async function placedOrder(product, { quantity = 1 } = {}) {
  const session = await registerAndLogin();
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, orderId: placed.body.data.order.id };
}

async function setCod(admin, cod) {
  const response = await authed(admin.token).patch(ADMIN_SETTINGS).send({ cod });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body.data.settings.cod;
}

const available = async (productId) =>
  (await Inventory.findOne({ product: productId }).lean()).buckets.ALL.available;
const onHand = async (productId) =>
  (await Inventory.findOne({ product: productId }).lean()).buckets.ALL.onHand;

/** Move an order to a status directly — a fixture for collection rules only. */
const setStatus = (orderId, status) => Order.updateOne({ _id: orderId }, { $set: { status } });

let admin;
let seller;
let product;

beforeEach(async () => {
  platformSettingsService.invalidate();
  admin = await adminAccount();
  seller = await sellerAccount();
  product = await stockedProduct(seller.seller);
  await setCod(admin, { enabled: true, maxOrderAmount: null });
});

/* ========================================================================== *
 * Eligibility — the server decides
 * ========================================================================== */

describe('eligibility is decided by the server', () => {
  it('offers COD on an eligible retail order, beside the online methods', async () => {
    const { token, orderId } = await placedOrder(product);
    const res = await authed(token).get(`${ORDERS}/${orderId}/payment-options`);

    expect(res.status).toBe(200);
    const methods = Object.fromEntries(res.body.data.methods.map((m) => [m.method, m]));
    expect(methods.UPI.available).toBe(true);
    expect(methods.CARD.available).toBe(true);
    expect(methods.COD).toMatchObject({ available: true, reason: null });
  });

  it('refuses COD when an administrator has it switched off', async () => {
    await setCod(admin, { enabled: false });
    const { token, orderId } = await placedOrder(product);

    const options = await authed(token).get(`${ORDERS}/${orderId}/payment-options`);
    const cod = options.body.data.methods.find((m) => m.method === 'COD');
    expect(cod.available).toBe(false);
    expect(cod.reason).toMatch(/not available/i);

    const res = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(res.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('refuses an order above the configured ceiling', async () => {
    const { token, orderId } = await placedOrder(product);
    const total = (await Order.findById(orderId)).totals.grandTotal;
    await setCod(admin, { enabled: true, maxOrderAmount: total - 1 });

    const res = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/above the limit/i);
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);
  });

  it('accepts an order at or under the ceiling, and treats an empty ceiling as none', async () => {
    const first = await placedOrder(product);
    const total = (await Order.findById(first.orderId)).totals.grandTotal;
    await setCod(admin, { enabled: true, maxOrderAmount: total });
    expect((await authed(first.token).post(`${ORDERS}/${first.orderId}/cod`)).status).toBe(200);

    await setCod(admin, { enabled: true, maxOrderAmount: null });
    const second = await placedOrder(product);
    expect((await authed(second.token).post(`${ORDERS}/${second.orderId}/cod`)).status).toBe(200);
  });

  it('refuses a wholesale order', async () => {
    const { token, orderId } = await placedOrder(product);
    await Order.updateOne({ _id: orderId }, { $set: { channel: CHANNELS.B2B } });

    const res = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/retail/i);
  });

  it('refuses while an online payment for the order is still open', async () => {
    const { token, orderId } = await placedOrder(product);
    const opened = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI', idempotencyKey: 'open-attempt-1' });
    expect(opened.status).toBe(200);

    const res = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/online payment/i);
  });

  it("will not show or accept COD on another customer's order", async () => {
    const { orderId } = await placedOrder(product);
    const stranger = await registerAndLogin();

    expect((await authed(stranger.token).get(`${ORDERS}/${orderId}/payment-options`)).status).toBe(404);
    expect((await authed(stranger.token).post(`${ORDERS}/${orderId}/cod`)).status).toBe(404);
  });

  it('lets only an administrator change the COD settings', async () => {
    const customer = await registerAndLogin();
    const res = await authed(customer.token).patch(ADMIN_SETTINGS).send({ cod: { enabled: false } });
    expect(res.status).toBe(403);
    expect((await platformSettingsService.codConfig({ fresh: true })).enabled).toBe(true);
  });
});

/* ========================================================================== *
 * Confirmation — the order is accepted, unpaid
 * ========================================================================== */

describe('confirming an order for cash on delivery', () => {
  it('confirms the order, leaves the payment due, and commits the stock', async () => {
    const before = await onHand(product._id);
    const { token, orderId } = await placedOrder(product, { quantity: 2 });

    const res = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(res.status).toBe(200);
    expect(res.body.data.order).toMatchObject({
      status: ORDER_STATUS.CONFIRMED,
      paymentStatus: PAYMENT_STATUS.PENDING,
      payment: { method: 'COD', collectedAt: null },
    });

    const order = await Order.findById(orderId);
    const reservation = await InventoryReservation.findById(order.reservationId);
    expect(reservation.status).toBe('COMMITTED');
    // Committed like a paid order: off the shelf, not merely held.
    expect(await onHand(product._id)).toBe(before - 2);
  });

  it('takes the amount from the order alone — an amount sent by the screen changes nothing', async () => {
    const { token, orderId } = await placedOrder(product, { quantity: 2 });
    const { grandTotal } = (await Order.findById(orderId).lean()).totals;
    expect(grandTotal).toBeGreaterThan(1);

    // What a tampered screen could send: a tiny amount, another currency, a status.
    const res = await authed(token)
      .post(`${ORDERS}/${orderId}/cod`)
      .send({ amount: 1, grandTotal: 1, total: 1, currency: 'USD', status: 'PAID', paymentStatus: 'PAID' });
    expect(res.status).toBe(200);
    expect(res.body.data.order.paymentStatus).toBe(PAYMENT_STATUS.PENDING);

    const order = await Order.findById(orderId).lean();
    expect(order.totals.grandTotal).toBe(grandTotal);
    const [payment] = await Payment.find({ order: orderId }).lean();
    expect(payment.amount).toBe(grandTotal);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('opens no gateway attempt — the only payment is the cash one, due', async () => {
    const { token, orderId } = await placedOrder(product);
    await authed(token).post(`${ORDERS}/${orderId}/cod`);

    const payments = await Payment.find({ order: orderId });
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      method: PAYMENT_METHOD.COD,
      provider: 'cod',
      status: PAYMENT_TXN_STATUS.PENDING,
      providerPaymentId: null,
      redirectUrl: null,
      expiresAt: null,
    });
  });

  it('is idempotent: confirming twice leaves one order and one payment', async () => {
    const { token, orderId } = await placedOrder(product);
    const [a, b] = [
      await authed(token).post(`${ORDERS}/${orderId}/cod`),
      await authed(token).post(`${ORDERS}/${orderId}/cod`),
    ];
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await Payment.countDocuments({ order: orderId })).toBe(1);
  });

  it('takes the stock again if the hold lapsed — and refuses when there is none', async () => {
    const { token, orderId } = await placedOrder(product);

    // The placement hold lapses, and meanwhile the shelf empties.
    await InventoryReservation.updateOne(
      { order: orderId },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );
    await inventoryService.releaseExpired();
    await Order.updateOne({ _id: orderId }, { $set: { stockReserved: false, reservationId: null } });
    await Inventory.updateOne({ product: product._id }, { $set: { 'buckets.ALL.onHand': 0, 'buckets.ALL.available': 0 } });

    const refused = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/does not have enough stock/i);
    // Nothing half-made: still awaiting payment, no COD record.
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect(await Payment.countDocuments({ order: orderId })).toBe(0);

    // Restocked: the same request now re-takes and commits the stock.
    await Inventory.updateOne({ product: product._id }, { $set: { 'buckets.ALL.onHand': 5, 'buckets.ALL.available': 5 } });
    const accepted = await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(accepted.status).toBe(200);
    expect(await available(product._id)).toBe(4);
  });

  it('is never failed by the payment-expiry sweep', async () => {
    const { token, orderId } = await placedOrder(product);
    await authed(token).post(`${ORDERS}/${orderId}/cod`);

    await paymentService.expireStaleAttempts();
    expect((await Payment.findOne({ order: orderId })).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });
});

/* ========================================================================== *
 * Who may mark it paid
 * ========================================================================== */

describe('nobody on the buyer side can mark cash on delivery paid', () => {
  it('refuses the customer on every route that could settle it', async () => {
    const { token, orderId } = await placedOrder(product);
    await authed(token).post(`${ORDERS}/${orderId}/cod`);
    await setStatus(orderId, ORDER_STATUS.DELIVERED);
    const paymentId = (await Payment.findOne({ order: orderId }))._id.toString();

    expect((await authed(token).post(vendorCollect(orderId))).status).toBe(403);
    expect((await authed(token).post(adminCollect(orderId))).status).toBe(403);

    const verify = await authed(token)
      .post(`${PAYMENTS}/${paymentId}/verify`)
      .send({ providerPayload: { outcome: 'PAID' } });
    expect(verify.status).toBe(409);

    expect((await authed(token).post(`${PAYMENTS}/${paymentId}/cancel`).send({})).status).toBe(409);

    const payment = await Payment.findById(paymentId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);
    expect((await Order.findById(orderId)).paymentStatus).toBe(PAYMENT_STATUS.PENDING);
  });

  it("refuses a seller collecting another seller's order — it is not found", async () => {
    const { token, orderId } = await placedOrder(product);
    await authed(token).post(`${ORDERS}/${orderId}/cod`);
    await setStatus(orderId, ORDER_STATUS.DELIVERED);

    const other = await sellerAccount();
    expect((await authed(other.token).post(vendorCollect(orderId))).status).toBe(404);
    expect((await Payment.findOne({ order: orderId })).status).toBe(PAYMENT_TXN_STATUS.PENDING);
  });

  it('refuses an order that is not cash on delivery', async () => {
    const { orderId } = await placedOrder(product);
    await setStatus(orderId, ORDER_STATUS.DELIVERED);

    const res = await authed(admin.token).post(adminCollect(orderId));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/not cash on delivery/i);
  });

  it('refuses to record cash before the order has been dispatched', async () => {
    const { token, orderId } = await placedOrder(product);
    await authed(token).post(`${ORDERS}/${orderId}/cod`);

    const res = await authed(seller.token).post(vendorCollect(orderId));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/dispatched/i);
  });
});

/* ========================================================================== *
 * Collection — PAID exactly once, then settlement
 * ========================================================================== */

describe('recording the cash', () => {
  async function codDelivered() {
    const placed = await placedOrder(product);
    await authed(placed.token).post(`${ORDERS}/${placed.orderId}/cod`);
    await setStatus(placed.orderId, ORDER_STATUS.DELIVERED);
    return placed;
  }

  it('lets the seller record cash for their own order, making it PAID', async () => {
    const { orderId } = await codDelivered();

    const res = await authed(seller.token).post(vendorCollect(orderId));
    expect(res.status).toBe(200);

    const payment = await Payment.findOne({ order: orderId });
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(payment.verification.verifiedVia).toBe('COD_COLLECTION');

    const order = await Order.findById(orderId);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(order.payment.collectedAt).toBeInstanceOf(Date);
    expect(order.payment.collectedBy.toString()).toBe(seller.user.id);
  });

  it('lets an administrator record cash for any order', async () => {
    const { orderId } = await codDelivered();

    const res = await authed(admin.token).post(adminCollect(orderId));
    expect(res.status).toBe(200);
    expect((await Payment.findOne({ order: orderId })).status).toBe(PAYMENT_TXN_STATUS.PAID);
  });

  it('records it exactly once, even when two people press it together', async () => {
    const { orderId } = await codDelivered();

    const results = await Promise.all([
      authed(seller.token).post(vendorCollect(orderId)),
      authed(admin.token).post(adminCollect(orderId)),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);

    const again = await authed(seller.token).post(vendorCollect(orderId));
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already/i);

    const payment = await Payment.findOne({ order: orderId });
    expect(payment.statusHistory.filter((h) => h.status === PAYMENT_TXN_STATUS.PAID)).toHaveLength(1);
  });

  it('settles to the seller only after the cash is collected', async () => {
    const { orderId } = await codDelivered();

    // Delivered but unpaid: the existing pipeline credits nobody.
    const early = await settlementService.recordEarningsForOrder(orderId);
    expect(early).toMatchObject({ created: false, reason: 'NO_SETTLED_PAYMENT' });
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);

    await authed(seller.token).post(vendorCollect(orderId));

    // Collection ran the same pipeline. The seller holds the cash and, with no
    // product commission and no affiliate, owes nothing: nothing is written,
    // and running it again writes nothing either.
    const after = await settlementService.recordEarningsForOrder(orderId);
    expect(after).toMatchObject({ created: false, reason: 'NOTHING_OWED' });
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);
  });
});

/* ========================================================================== *
 * Cancellation before collection
 * ========================================================================== */

describe('cancelling before the cash is collected', () => {
  it('puts the committed stock back and closes the payment — never PAID, nothing refunded', async () => {
    const before = await available(product._id);
    const { token, orderId } = await placedOrder(product, { quantity: 3 });
    await authed(token).post(`${ORDERS}/${orderId}/cod`);
    expect(await available(product._id)).toBe(before - 3);

    const res = await authed(seller.token)
      .post(`/api/v1/vendor/b2b/orders/${orderId}/cancel`)
      .send({ reason: 'Out of delivery area' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(await available(product._id)).toBe(before);
    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CANCELLED);
    expect(order.paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);

    const payment = await Payment.findOne({ order: orderId });
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.CANCELLED);
    expect(payment.refunds).toHaveLength(0);
  });

  it('keeps the customer rule: a confirmed order is not cancelled by the buyer', async () => {
    const { token, orderId } = await placedOrder(product);
    await authed(token).post(`${ORDERS}/${orderId}/cod`);

    const res = await authed(token).post(`${ORDERS}/${orderId}/cancel`).send({});
    expect(res.status).toBe(400);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });
});

/* ========================================================================== *
 * Online payments are unchanged
 * ========================================================================== */

describe('card and UPI are unchanged', () => {
  for (const method of ['UPI', 'CARD']) {
    it(`${method} still opens a gateway attempt through the provider`, async () => {
      const { token, orderId } = await placedOrder(product);
      const res = await authed(token)
        .post(PAYMENTS)
        .send({ orderId, method, idempotencyKey: `online-${method}-1` });

      expect(res.status).toBe(200);
      const payment = await Payment.findById(res.body.data.payment.paymentId);
      expect(payment).toMatchObject({ method, provider: 'mock', status: PAYMENT_TXN_STATUS.PENDING });
      expect(payment.providerPaymentId).toMatch(/^mock_pay_/);
    });
  }

  it('refuses COD through the online payment route, and online payment of a COD order', async () => {
    const { token, orderId } = await placedOrder(product);

    const viaGateway = await authed(token).post(PAYMENTS).send({ orderId, method: 'COD', idempotencyKey: 'cod-via-gateway' });
    expect(viaGateway.status).toBe(400);

    await authed(token).post(`${ORDERS}/${orderId}/cod`);
    const online = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI', idempotencyKey: 'upi-after-cod' });
    expect(online.status).toBe(409);
    expect(await Payment.countDocuments({ order: orderId, provider: 'mock' })).toBe(0);
  });

  it('still refuses an unsigned claim of payment on an online attempt', async () => {
    const { token, orderId } = await placedOrder(product);
    const opened = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI', idempotencyKey: 'unsigned-claim' });

    const claim = await authed(token)
      .post(`${PAYMENTS}/${opened.body.data.payment.paymentId}/verify`)
      .send({ providerPayload: { outcome: 'PAID' } });
    expect(claim.body.data.verified).toBe(false);
    expect((await Order.findById(orderId)).paymentStatus).not.toBe(PAYMENT_STATUS.VERIFIED);
  });
});
