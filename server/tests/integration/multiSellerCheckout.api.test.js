import { describe, it, expect, beforeEach, vi } from 'vitest';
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
import Cart from '../../src/models/Cart.js';
import Payment from '../../src/models/Payment.js';
import PaymentEvent from '../../src/models/PaymentEvent.js';
import PaymentGroup from '../../src/models/PaymentGroup.js';
import CheckoutGroup from '../../src/models/CheckoutGroup.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService, { groupStatus } from '../../src/services/payment.service.js';
import settlementService from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { clearRecoveryCache } from '../../src/services/paymentRecovery.service.js';
import mockProvider, {
  signResult,
  signWebhookBody,
  __setMockGatewayStatus,
  __resetMockGateway,
} from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { MULTI_SELLER_CART } from '../../src/domain/singleSellerOrder.js';
import { OWNER_GATED_MIGRATIONS, partitionPending } from '../../scripts/lib/migrationGates.js';

/**
 * ==========================================================================
 *  MULTI-SELLER CHECKOUT — ONE PAYMENT, AN ORDER PER SELLER
 * ==========================================================================
 *
 * A cart holding two sellers' goods becomes two ordinary single-seller orders
 * tied by a CheckoutGroup, paid with ONE gateway payment (PaymentGroup) that
 * holds one Payment per order. The questions, roughly by what a wrong answer
 * costs:
 *
 *   - is the customer charged once, for exactly the sum of the orders?
 *   - does a redelivered webhook, or a verify racing it, settle anything twice?
 *   - does refunding one seller's order touch the other seller's money?
 *   - can one seller see or act on the other's order?
 *   - is anything placed when the switch is off, or by an old client?
 *
 * Every assertion reads the DATABASE afterwards.
 */

const flags = vi.hoisted(() => ({ preview: ['multiSellerCheckout'] }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    default: {
      ...actual.default,
      get featurePreview() {
        return flags.preview;
      },
    },
  };
});

const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const CHECKOUTS = '/api/v1/customer/checkouts';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const VENDOR = '/api/v1/vendor/b2b';
const WEBHOOK = '/api/v1/payments/webhook/mock';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function adminAccount() {
  const account = await registerAndLogin();
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function vendorAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function retailProduct(seller, { stock = 50, ...overrides } = {}) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig(overrides) });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { trackInventory: true, 'buckets.ALL.onHand': stock, 'buckets.ALL.available': stock } },
  );
  return product;
}

const stockOf = async (product) => (await Inventory.findOne({ product: product._id }).lean()).buckets.ALL;

/** A customer with an address and these products in their cart, two of each. */
async function shopper(products) {
  const customer = await registerAndLogin();
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    const added = await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
    expect(added.status, JSON.stringify(added.body)).toBeLessThan(300);
  }
  return { ...customer, addressId: address.body.data.address.id };
}

const place = (customer, body = { splitBySeller: true }) =>
  authed(customer.token).post(ORDERS).send({ shippingAddressId: customer.addressId, ...body });

/** Two sellers, one product each, a customer with both in the cart, placed as a checkout. */
async function placedCheckout({ stock = 50, deliveryA, deliveryB } = {}) {
  const alice = await vendorAccount();
  const bob = await vendorAccount();
  const drill = await retailProduct(alice.seller, {
    stock,
    ...(deliveryA !== undefined && { deliveryChargeMinor: deliveryA }),
  });
  const helmet = await retailProduct(bob.seller, {
    stock,
    ...(deliveryB !== undefined && { deliveryChargeMinor: deliveryB }),
  });
  const customer = await shopper([drill, helmet]);
  const placed = await place(customer);
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const { checkout, orders } = placed.body.data;
  return { alice, bob, drill, helmet, customer, checkout, orders, checkoutId: checkout.id };
}

const openPayment = (customer, checkoutId, key = `chk-key-${checkoutId}`) =>
  authed(customer.token).post(`${CHECKOUTS}/${checkoutId}/payments`).send({ method: 'UPI', idempotencyKey: key });

async function groupFor(paymentId) {
  const part = await Payment.findById(paymentId);
  return PaymentGroup.findById(part.paymentGroup);
}

/** What the gateway signs for the group: its own id, its whole amount. */
async function signedResult(paymentId, outcome = PROVIDER_OUTCOME.PAID) {
  const group = await groupFor(paymentId);
  return {
    outcome,
    signature: signResult({
      providerPaymentId: group.providerPaymentId,
      amount: group.amount,
      currency: group.currency,
      outcome,
    }),
  };
}

async function postWebhook(event) {
  const raw = JSON.stringify(event);
  return api().post(WEBHOOK).set('Content-Type', 'application/json').set('X-Mock-Signature', signWebhookBody(raw)).send(raw);
}

async function captureByWebhook(paymentId, { id = `evt_${paymentId}`, amount } = {}) {
  const group = await groupFor(paymentId);
  return postWebhook({
    id,
    type: 'payment.captured',
    paymentId: group.providerPaymentId,
    status: 'PAID',
    reference: `ref_${group._id}`,
    amount: amount ?? group.amount,
    currency: group.currency,
  });
}

const partsOf = async (checkoutId) => {
  const checkout = await CheckoutGroup.findById(checkoutId);
  return Payment.find({ order: { $in: checkout.orders } }).sort({ createdAt: 1 });
};

let admin;

beforeEach(async () => {
  flags.preview = ['multiSellerCheckout'];
  platformSettingsService.invalidate();
  clearRecoveryCache();
  __resetMockGateway();
  admin = await adminAccount();
  // Available through FEATURE_PREVIEW (mocked above); an administrator turns it on.
  const on = await authed(admin.token).patch('/api/v1/admin/features/multiSellerCheckout').send({ enabled: true });
  expect(on.status, JSON.stringify(on.body)).toBe(200);
  platformSettingsService.invalidate();
});

/* ========================================================================== *
 * Who may place one
 * ========================================================================== */

describe('placing a multi-seller cart', () => {
  it('is refused, writing nothing, when the switch is off — even for a client that can split', async () => {
    const off = await authed(admin.token).patch('/api/v1/admin/features/multiSellerCheckout').send({ enabled: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    platformSettingsService.invalidate();
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const customer = await shopper([await retailProduct(alice.seller), await retailProduct(bob.seller)]);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary?splitBySeller=true`);
    expect(summary.body.data.blockedReason).toBe(MULTI_SELLER_CART);
    expect(summary.body.data.multiSellerCheckout).toBe(false);

    const placed = await place(customer);
    expect(placed.status).toBe(409);
    expect(placed.body.errors).toEqual([{ field: 'cart', message: MULTI_SELLER_CART }]);
    expect(await Order.countDocuments({})).toBe(0);
    expect(await CheckoutGroup.countDocuments({})).toBe(0);
    expect(await InventoryReservation.countDocuments({})).toBe(0);
  });

  it('is refused for a client that does not ask to split (an app from before), with the switch on', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const customer = await shopper([await retailProduct(alice.seller), await retailProduct(bob.seller)]);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary`);
    expect(summary.body.data.blockedReason).toBe(MULTI_SELLER_CART);
    expect(summary.body.data.canPlaceOrder).toBe(false);

    const placed = await place(customer, {});
    expect(placed.status).toBe(409);
    expect(await Order.countDocuments({})).toBe(0);
    expect((await Cart.findOne({ user: customer.user.id })).items).toHaveLength(2);
  });

  it('becomes one order per seller, each priced as its own order, adding up to the summary', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const drill = await retailProduct(alice.seller, { deliveryChargeMinor: 4000 });
    const gloves = await retailProduct(alice.seller, { deliveryChargeMinor: 2500 });
    const helmet = await retailProduct(bob.seller, { deliveryChargeMinor: 6000 });
    const customer = await shopper([drill, helmet, gloves]);

    const summary = await authed(customer.token).get(`${ORDERS}/checkout-summary?splitBySeller=true`);
    expect(summary.status).toBe(200);
    const shown = summary.body.data;
    expect(shown.multiSellerCheckout).toBe(true);
    expect(shown.blockedReason).toBeNull();
    expect(shown.canPlaceOrder).toBe(true);
    expect(shown.sellerGroups.map((group) => group.sellerGroup)).toEqual([1, 2]);
    // Delivery: the seller's highest charge, once per seller — the existing rule.
    expect(shown.sellerGroups[0].totals.deliveryTotal).toBe(4000);
    expect(shown.sellerGroups[1].totals.deliveryTotal).toBe(6000);
    expect(shown.totals.deliveryTotal).toBe(10000);
    expect(shown.sellerGroups.reduce((sum, group) => sum + group.totals.grandTotal, 0)).toBe(shown.totals.grandTotal);
    expect(JSON.stringify(shown)).not.toContain(String(alice.seller._id));

    const placed = await place(customer);
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const { order, checkout, orders } = placed.body.data;
    expect(order).toBeNull();
    expect(orders).toHaveLength(2);
    expect(checkout.sellerCount).toBe(2);
    expect(checkout.totals.grandTotal).toBe(shown.totals.grandTotal);

    const stored = await Order.find({ 'checkout.group': checkout.id }).sort({ 'checkout.sellerIndex': 1 });
    expect(stored.map((child) => child.sellers.map(String))).toEqual([
      [String(alice.seller._id)],
      [String(bob.seller._id)],
    ]);
    expect(stored[0].items).toHaveLength(2);
    expect(stored[1].items).toHaveLength(1);
    expect(stored.map((child) => child.totals.grandTotal)).toEqual(
      shown.sellerGroups.map((group) => group.totals.grandTotal),
    );
    expect(stored.every((child) => child.status === ORDER_STATUS.PAYMENT_PENDING && child.stockReserved)).toBe(true);
    expect(stored.map((child) => child.checkout.sellerIndex)).toEqual([1, 2]);

    // Stock held for each, the cart emptied.
    expect((await stockOf(drill)).reserved).toBe(2);
    expect((await stockOf(helmet)).reserved).toBe(2);
    expect((await Cart.findOne({ user: customer.user.id })).items).toHaveLength(0);
  });

  it('writes nothing at all when one seller is short of stock', async () => {
    const alice = await vendorAccount();
    const bob = await vendorAccount();
    const drill = await retailProduct(alice.seller);
    const helmet = await retailProduct(bob.seller, { stock: 1 });
    const customer = await shopper([drill, helmet]);

    const placed = await place(customer);
    expect(placed.status).toBeGreaterThanOrEqual(400);
    expect(await Order.countDocuments({})).toBe(0);
    expect(await CheckoutGroup.countDocuments({})).toBe(0);
    expect((await stockOf(drill)).reserved).toBe(0);
    expect((await Cart.findOne({ user: customer.user.id })).items).toHaveLength(2);
  });

  it('leaves a single-seller cart exactly as before: one order, no checkout', async () => {
    const alice = await vendorAccount();
    const customer = await shopper([await retailProduct(alice.seller)]);
    const placed = await place(customer);
    expect(placed.status).toBe(201);
    expect(placed.body.data.order.id).toBeTruthy();
    expect(placed.body.data.order.checkout).toBeNull();
    expect(placed.body.data.checkout).toBeUndefined();
    expect(await CheckoutGroup.countDocuments({})).toBe(0);
  });
});

/* ========================================================================== *
 * One payment
 * ========================================================================== */

describe('paying a checkout once', () => {
  it('opens ONE gateway payment for the sum, with each order’s own part, and reuses it', async () => {
    const { customer, checkoutId, checkout, orders } = await placedCheckout();

    const opened = await openPayment(customer, checkoutId);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const { payment } = opened.body.data;
    expect(payment.amount).toBe(checkout.totals.grandTotal);
    expect(payment.checkoutId).toBe(checkoutId);
    expect(payment.orderIds.sort()).toEqual(orders.map((order) => order.id).sort());

    const groups = await PaymentGroup.find({});
    expect(groups).toHaveLength(1);
    expect(groups[0].amount).toBe(checkout.totals.grandTotal);
    expect(groups[0].providerPaymentId).toMatch(/^mock_pay_/);

    const parts = await partsOf(checkoutId);
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      const order = orders.find((child) => child.id === String(part.order));
      expect(part.amount).toBe(order.totals.grandTotal);
      expect(String(part.paymentGroup)).toBe(String(groups[0]._id));
      expect(part.status).toBe(PAYMENT_TXN_STATUS.PENDING);
      // The gateway id belongs to the group alone (unique index).
      expect(part.providerPaymentId).toBeNull();
      // eslint-disable-next-line no-await-in-loop
      expect((await Order.findById(part.order)).payment.paymentId.toString()).toBe(String(part._id));
    }

    // A second press, another key: the same attempt, nothing new.
    const again = await openPayment(customer, checkoutId, 'chk-other-key-1');
    expect(again.status).toBe(200);
    expect(again.body.data.payment.reused).toBe(true);
    expect(await PaymentGroup.countDocuments({})).toBe(1);
    expect(await Payment.countDocuments({})).toBe(2);

    // Paying one order on its own while the checkout payment is open is refused.
    const single = await authed(customer.token).post(PAYMENTS).send({ orderId: orders[0].id, method: 'UPI' });
    expect(single.status).toBe(200);
    expect(single.body.data.payment.reused).toBe(true);
    expect(single.body.data.payment.amount).toBe(checkout.totals.grandTotal);
    expect(await Payment.countDocuments({})).toBe(2);
  });

  it('a verified capture confirms every order; a resend and the webhook change nothing more', async () => {
    const { customer, checkoutId, drill, helmet } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const leadId = opened.body.data.payment.paymentId;

    const payload = await signedResult(leadId);
    const verified = await authed(customer.token).post(`${PAYMENTS}/${leadId}/verify`).send({ providerPayload: payload });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body.data.verified).toBe(true);

    const parts = await partsOf(checkoutId);
    expect(parts.map((part) => part.status)).toEqual([PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.PAID]);
    const orders = await Order.find({ 'checkout.group': checkoutId });
    expect(orders.every((order) => order.status === ORDER_STATUS.CONFIRMED)).toBe(true);
    expect(orders.every((order) => order.paymentStatus === PAYMENT_STATUS.VERIFIED)).toBe(true);
    // Stock committed once per order.
    expect((await stockOf(drill)).reserved).toBe(0);
    expect((await stockOf(drill)).onHand).toBe(48);
    expect((await stockOf(helmet)).onHand).toBe(48);

    // The same browser result again, and the gateway's webhook twice.
    await authed(customer.token).post(`${PAYMENTS}/${leadId}/verify`).send({ providerPayload: payload });
    const first = await captureByWebhook(leadId, { id: 'evt_dup_1' });
    const second = await captureByWebhook(leadId, { id: 'evt_dup_1' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await PaymentEvent.countDocuments({ eventId: 'evt_dup_1' })).toBe(1);

    expect((await stockOf(drill)).onHand).toBe(48);
    expect((await stockOf(helmet)).onHand).toBe(48);
    const after = await partsOf(checkoutId);
    expect(after.map((part) => part.status)).toEqual([PAYMENT_TXN_STATUS.PAID, PAYMENT_TXN_STATUS.PAID]);
    expect(after.every((part) => part.statusHistory.filter((entry) => entry.status === 'PAID').length === 1)).toBe(true);

    // And there is nothing left to pay.
    const view = await authed(customer.token).get(`${CHECKOUTS}/${checkoutId}`);
    expect(view.body.data.checkout.amountDue).toBe(0);
    expect(view.body.data.payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    const reopen = await openPayment(customer, checkoutId, 'chk-after-paid');
    expect(reopen.status).toBe(409);
  });

  it('a signed webhook alone confirms every order', async () => {
    const { customer, checkoutId } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const hook = await captureByWebhook(opened.body.data.payment.paymentId);
    expect(hook.status).toBe(200);
    const orders = await Order.find({ 'checkout.group': checkoutId });
    expect(orders.every((order) => order.paymentStatus === PAYMENT_STATUS.VERIFIED)).toBe(true);
  });

  it('a capture of the wrong amount confirms nothing', async () => {
    const { customer, checkoutId, orders } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    // Exactly one order's share — the attack a group payment invites.
    await captureByWebhook(opened.body.data.payment.paymentId, { amount: orders[0].totals.grandTotal });

    const stored = await Order.find({ 'checkout.group': checkoutId });
    expect(stored.every((order) => order.paymentStatus !== PAYMENT_STATUS.VERIFIED)).toBe(true);
    expect((await partsOf(checkoutId)).every((part) => part.status === PAYMENT_TXN_STATUS.FAILED)).toBe(true);
  });

  it('an unsigned browser claim changes nothing', async () => {
    const { customer, checkoutId } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const res = await authed(customer.token)
      .post(`${PAYMENTS}/${opened.body.data.payment.paymentId}/verify`)
      .send({ providerPayload: { outcome: 'PAID', signature: 'forged' } });
    expect(res.status).toBe(200);
    expect(res.body.data.verified).toBe(false);
    expect((await partsOf(checkoutId)).every((part) => part.status === PAYMENT_TXN_STATUS.PENDING)).toBe(true);
  });

  it('cancelling the payment cancels every part and releases each order’s stock', async () => {
    const { customer, checkoutId, drill, helmet } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const cancelled = await authed(customer.token)
      .post(`${PAYMENTS}/${opened.body.data.payment.paymentId}/cancel`)
      .send({});
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await partsOf(checkoutId)).every((part) => part.status === PAYMENT_TXN_STATUS.CANCELLED)).toBe(true);
    expect((await stockOf(drill)).reserved).toBe(0);
    expect((await stockOf(helmet)).reserved).toBe(0);
  });

  it('an expired attempt is asked about as the group: unpaid expires both, then a retry opens a new one', async () => {
    const { customer, checkoutId, drill } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const past = new Date(Date.now() - 60_000);
    await Payment.updateMany({}, { $set: { expiresAt: past } });
    await PaymentGroup.updateMany({}, { $set: { expiresAt: past } });

    const swept = await paymentService.expireStaleAttempts();
    expect(swept.expired).toBe(2);
    expect((await partsOf(checkoutId)).every((part) => part.status === PAYMENT_TXN_STATUS.FAILED)).toBe(true);
    expect((await stockOf(drill)).reserved).toBe(0);

    clearRecoveryCache();
    const retry = await openPayment(customer, checkoutId, 'chk-retry-key-1');
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(retry.body.data.payment.reused).toBe(false);
    expect(await PaymentGroup.countDocuments({})).toBe(2);
    expect((await stockOf(drill)).reserved).toBe(2);
    expect(opened.body.data.payment.paymentGroupId).not.toBe(retry.body.data.payment.paymentGroupId);
  });

  it('an expired attempt the gateway says was paid is captured for every order', async () => {
    const { customer, checkoutId } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const group = await groupFor(opened.body.data.payment.paymentId);
    __setMockGatewayStatus(group.providerPaymentId, { status: PROVIDER_OUTCOME.PAID, reference: 'ref_late', amount: group.amount });
    const past = new Date(Date.now() - 60_000);
    await Payment.updateMany({}, { $set: { expiresAt: past } });

    const swept = await paymentService.expireStaleAttempts();
    expect(swept.captured).toBe(2);
    const orders = await Order.find({ 'checkout.group': checkoutId });
    expect(orders.every((order) => order.paymentStatus === PAYMENT_STATUS.VERIFIED)).toBe(true);
  });

  it('a closed group attempt the gateway may have captured blocks a second payment', async () => {
    const { customer, checkoutId } = await placedCheckout();
    const opened = await openPayment(customer, checkoutId);
    const group = await groupFor(opened.body.data.payment.paymentId);
    // Closed here, captured there: exactly what recovery exists to catch.
    await Payment.updateMany({}, { $set: { status: PAYMENT_TXN_STATUS.FAILED, expiresAt: new Date(Date.now() - 60_000) } });
    __setMockGatewayStatus(group.providerPaymentId, { status: PROVIDER_OUTCOME.PAID, amount: group.amount });
    clearRecoveryCache();

    // The mock asks nobody about a closed attempt; Razorpay does
    // (`requiresGatewayConfirmedRecovery`). Behave as Razorpay for this case.
    mockProvider.requiresGatewayConfirmedRecovery = true;
    try {
      const retry = await openPayment(customer, checkoutId, 'chk-blocked-1');
      expect(retry.status, JSON.stringify(retry.body)).toBe(409);
      expect(await PaymentGroup.countDocuments({})).toBe(1);

      // Asked about as the GROUP: once the gateway says it was not paid, it may be paid again.
      __setMockGatewayStatus(group.providerPaymentId, { status: PROVIDER_OUTCOME.FAILED });
      clearRecoveryCache();
      const allowed = await openPayment(customer, checkoutId, 'chk-blocked-2');
      expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    } finally {
      delete mockProvider.requiresGatewayConfirmedRecovery;
    }
  });

  it('works out one status from the parts', () => {
    const s = (...statuses) => groupStatus(statuses.map((status) => ({ status })));
    expect(s('PENDING', 'PENDING')).toBe('PENDING');
    expect(s('PAID', 'PAID')).toBe('PAID');
    expect(s('PAID', 'REFUNDED')).toBe('PAID');
    expect(s('REFUNDED', 'REFUNDED')).toBe('REFUNDED');
    expect(s('FAILED', 'CANCELLED')).toBe('FAILED');
    expect(s('CANCELLED', 'CANCELLED')).toBe('CANCELLED');
  });
});

/* ========================================================================== *
 * Each seller's order is its own
 * ========================================================================== */

async function paidCheckout(options) {
  const placed = await placedCheckout(options);
  const opened = await openPayment(placed.customer, placed.checkoutId);
  const leadId = opened.body.data.payment.paymentId;
  const verified = await authed(placed.customer.token)
    .post(`${PAYMENTS}/${leadId}/verify`)
    .send({ providerPayload: await signedResult(leadId) });
  expect(verified.body.data.verified).toBe(true);
  const orders = await Order.find({ 'checkout.group': placed.checkoutId }).sort({ 'checkout.sellerIndex': 1 });
  const parts = await Promise.all(orders.map((order) => Payment.findOne({ order: order._id })));
  return { ...placed, orderA: orders[0], orderB: orders[1], partA: parts[0], partB: parts[1], leadId };
}

describe('each seller’s order stays its own', () => {
  it('a seller sees only their own order, and nothing about the checkout or the other seller', async () => {
    const { alice, bob, orderA, orderB } = await paidCheckout();

    const own = await authed(alice.token).get(`${VENDOR}/orders/${orderA._id}`);
    expect(own.status).toBe(200);
    const text = JSON.stringify(own.body);
    expect(text).not.toContain(String(orderB._id));
    expect(text).not.toContain(String(bob.seller._id));
    expect(text).not.toMatch(/CHK-/);

    const other = await authed(alice.token).get(`${VENDOR}/orders/${orderB._id}`);
    expect(other.status).toBe(404);

    const list = await authed(alice.token).get(`${VENDOR}/orders?channel=B2C`);
    const ids = (list.body.data.items ?? list.body.data).map((order) => order.id);
    expect(ids).toContain(String(orderA._id));
    expect(ids).not.toContain(String(orderB._id));
  });

  it('one seller processing their order leaves the other’s untouched, and cannot process it', async () => {
    const { alice, orderA, orderB } = await paidCheckout();

    const processed = await authed(alice.token).post(`${VENDOR}/orders/${orderA._id}/process`).send({});
    expect(processed.status, JSON.stringify(processed.body)).toBe(200);
    expect((await Order.findById(orderA._id)).status).toBe(ORDER_STATUS.PROCESSING);
    expect((await Order.findById(orderB._id)).status).toBe(ORDER_STATUS.CONFIRMED);

    const theirs = await authed(alice.token).post(`${VENDOR}/orders/${orderB._id}/process`).send({});
    expect(theirs.status).toBe(404);
    expect((await Order.findById(orderB._id)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('refunding one seller’s order refunds only that share, and never moves the other seller’s earnings', async () => {
    const { alice, bob, orderA, orderB, partA, partB } = await paidCheckout();

    // Both delivered and settled, each to its own seller.
    await Order.updateMany({ _id: { $in: [orderA._id, orderB._id] } }, { $set: { status: ORDER_STATUS.DELIVERED } });
    await settlementService.recordEarningsForOrder(orderA._id);
    await settlementService.recordEarningsForOrder(orderB._id);
    const bobRowsBefore = await SettlementLedgerEntry.find({ seller: bob.seller._id }).lean();
    expect(bobRowsBefore.length).toBeGreaterThan(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderA._id, seller: alice.seller._id })).toBeGreaterThan(0);

    // More than order A's share is refused: the cap is the order's, not the group's.
    await expect(
      paymentService.refund({
        paymentId: partA._id,
        amount: partA.amount + 1,
        idempotencyKey: 'refund-a-too-much',
        actorId: admin.user.id,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });

    const refunded = await paymentService.refund({
      paymentId: partA._id,
      idempotencyKey: 'refund-a-in-full',
      actorId: admin.user.id,
    });
    expect(refunded.refunded).toBe(true);
    expect(refunded.amount).toBe(partA.amount);

    expect((await Payment.findById(partA._id)).status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect((await Payment.findById(partB._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect((await Payment.findById(partB._id)).refundedAmount).toBe(0);
    expect((await Order.findById(orderA._id)).paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
    expect((await Order.findById(orderB._id)).paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);

    // Bob's ledger is exactly as it was.
    const bobRowsAfter = await SettlementLedgerEntry.find({ seller: bob.seller._id }).lean();
    expect(bobRowsAfter.map((row) => String(row._id)).sort()).toEqual(bobRowsBefore.map((row) => String(row._id)).sort());
    // And no row of anyone's points at order B beyond what was there.
    expect(await SettlementLedgerEntry.countDocuments({ order: orderB._id, seller: { $ne: bob.seller._id } })).toBe(0);

    // The gateway's callback about the same refund is recognised, not applied again.
    const group = await PaymentGroup.findById(partA.paymentGroup);
    const refundRow = (await Payment.findById(partA._id)).refunds[0];
    const hook = await postWebhook({
      id: 'evt_refund_a',
      type: 'refund.processed',
      paymentId: group.providerPaymentId,
      status: 'REFUNDED',
      refund: { providerRefundId: refundRow.providerRefundId, amount: refundRow.amount, status: 'COMPLETED' },
    });
    expect(hook.status).toBe(200);
    expect((await Payment.findById(partA._id)).refunds).toHaveLength(1);
    expect((await Payment.findById(partB._id)).refunds).toHaveLength(0);
    expect((await PaymentGroup.findById(group._id)).unattributedRefunds).toHaveLength(0);
  });

  it('a refund made at the gateway that names no order is kept for an operator and refunds nobody', async () => {
    const { partA, partB } = await paidCheckout();
    const group = await PaymentGroup.findById(partA.paymentGroup);

    const hook = await postWebhook({
      id: 'evt_refund_unknown',
      type: 'refund.processed',
      paymentId: group.providerPaymentId,
      status: 'REFUNDED',
      refund: { providerRefundId: 'rfnd_dashboard_1', amount: 1000, status: 'COMPLETED' },
    });
    expect(hook.status).toBe(200);

    expect((await Payment.findById(partA._id)).refundedAmount).toBe(0);
    expect((await Payment.findById(partB._id)).refundedAmount).toBe(0);
    const stored = await PaymentGroup.findById(group._id);
    expect(stored.unattributedRefunds).toHaveLength(1);
    expect(stored.unattributedRefunds[0]).toMatchObject({ providerRefundId: 'rfnd_dashboard_1', amount: 1000 });

    // Redelivered: still one entry.
    await postWebhook({
      id: 'evt_refund_unknown',
      type: 'refund.processed',
      paymentId: group.providerPaymentId,
      status: 'REFUNDED',
      refund: { providerRefundId: 'rfnd_dashboard_1', amount: 1000, status: 'COMPLETED' },
    });
    expect((await PaymentGroup.findById(group._id)).unattributedRefunds).toHaveLength(1);
  });

  it('the admin can list one checkout’s orders together and sees which part each is', async () => {
    const { checkoutId, orderA, orderB } = await paidCheckout();
    const list = await authed(admin.token).get(`/api/v1/admin/orders?checkoutId=${checkoutId}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const items = list.body.data.items ?? list.body.data;
    expect(items.map((order) => order.id).sort()).toEqual([String(orderA._id), String(orderB._id)].sort());
    expect(items.every((order) => order.checkout?.id === checkoutId)).toBe(true);
  });

  it('the admin sees, on each part, the ONE gateway attempt to reconcile it by', async () => {
    const { partA, partB } = await paidCheckout();
    const group = await PaymentGroup.findById(partA.paymentGroup);

    for (const part of [partA, partB]) {
      const read = await authed(admin.token).get(`/api/v1/admin/payments/${part._id}`);
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      const { payment } = read.body.data;
      // The part's own amount; the gateway's id is the group's, beside it.
      expect(payment.amount).toBe(part.amount);
      expect(payment.providerPaymentId).toBeNull();
      expect(payment.paymentGroup).toMatchObject({
        id: String(group._id),
        providerPaymentId: group.providerPaymentId,
        amount: partA.amount + partB.amount,
        paymentIds: [String(partA._id), String(partB._id)],
      });
    }
  });

  it('a payment of one order alone carries no group', async () => {
    const vendor = await vendorAccount();
    const product = await retailProduct(vendor.seller);
    const customer = await shopper([product]);
    const placed = await place(customer);
    const orderId = placed.body.data.order.id;
    const opened = await authed(customer.token)
      .post(PAYMENTS)
      .send({ orderId, method: 'UPI', idempotencyKey: `single-${orderId}` });
    expect(opened.status, JSON.stringify(opened.body)).toBeLessThan(400);

    const read = await authed(admin.token).get(`/api/v1/admin/payments/${opened.body.data.payment.paymentId}`);
    expect(read.status).toBe(200);
    expect(read.body.data.payment.paymentGroup).toBeNull();
    expect(read.body.data.payment.providerPaymentId).toMatch(/^mock_pay_/);
  });
});

/* ========================================================================== *
 * The customer's view, and ownership
 * ========================================================================== */

describe('the checkout, as its customer sees it', () => {
  it('lists each seller’s order, and is not found by anyone else', async () => {
    const { customer, checkoutId, orders } = await placedCheckout();

    const view = await authed(customer.token).get(`${CHECKOUTS}/${checkoutId}`);
    expect(view.status).toBe(200);
    expect(view.body.data.orders.map((order) => order.id)).toEqual(orders.map((order) => order.id));
    expect(view.body.data.checkout.amountDue).toBe(view.body.data.checkout.totals.grandTotal);
    expect(view.body.data.paymentRecovery.retryEligible).toBe(true);

    const stranger = await registerAndLogin();
    for (const path of ['', '/payment-options', '/payments']) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(stranger.token).get(`${CHECKOUTS}/${checkoutId}${path}`);
      expect(res.status).toBe(404);
    }
    const pay = await openPayment(stranger, checkoutId);
    expect(pay.status).toBe(404);
    const cod = await authed(stranger.token).post(`${CHECKOUTS}/${checkoutId}/cod`);
    expect(cod.status).toBe(404);
    expect(await PaymentGroup.countDocuments({})).toBe(0);
  });

  it('each order carries its place in the checkout', async () => {
    const { customer, checkoutId, orders } = await placedCheckout();
    const detail = await authed(customer.token).get(`${ORDERS}/${orders[1].id}`);
    expect(detail.body.data.order.checkout).toMatchObject({ id: checkoutId, sellerIndex: 2, sellerCount: 2 });
  });
});

/* ========================================================================== *
 * Cash on delivery
 * ========================================================================== */

describe('cash on delivery for a checkout', () => {
  const enableCod = (maxOrderAmount = null) =>
    authed(admin.token).patch('/api/v1/admin/settings').send({ cod: { enabled: true, maxOrderAmount } });

  it('confirms every order at once, each with its own cash record for its own seller', async () => {
    expect((await enableCod()).status).toBe(200);
    const { customer, checkoutId, drill, helmet } = await placedCheckout();

    const options = await authed(customer.token).get(`${CHECKOUTS}/${checkoutId}/payment-options`);
    expect(options.body.data.methods.find((method) => method.method === 'COD').available).toBe(true);

    const confirmed = await authed(customer.token).post(`${CHECKOUTS}/${checkoutId}/cod`);
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);

    const orders = await Order.find({ 'checkout.group': checkoutId });
    expect(orders.every((order) => order.status === ORDER_STATUS.CONFIRMED)).toBe(true);
    expect(orders.every((order) => order.payment.method === PAYMENT_METHOD.COD)).toBe(true);
    const cash = await Payment.find({ method: PAYMENT_METHOD.COD });
    expect(cash).toHaveLength(2);
    expect(cash.every((payment) => payment.paymentGroup === null)).toBe(true);
    expect((await stockOf(drill)).onHand).toBe(48);
    expect((await stockOf(helmet)).onHand).toBe(48);

    // A second press changes nothing.
    const again = await authed(customer.token).post(`${CHECKOUTS}/${checkoutId}/cod`);
    expect(again.status).toBe(200);
    expect(await Payment.countDocuments({ method: PAYMENT_METHOD.COD })).toBe(2);
  });

  it('applies the cash ceiling to the checkout’s combined total, not just each order', async () => {
    const { customer, checkoutId, orders, checkout } = await placedCheckout();
    // Each order is under the limit; the two together are over it.
    const limit = Math.max(...orders.map((order) => order.totals.grandTotal)) + 1;
    expect(limit).toBeLessThan(checkout.totals.grandTotal);
    expect((await enableCod(limit)).status).toBe(200);
    platformSettingsService.invalidate();

    const options = await authed(customer.token).get(`${CHECKOUTS}/${checkoutId}/payment-options`);
    const cod = options.body.data.methods.find((method) => method.method === 'COD');
    expect(cod.available).toBe(false);
    expect(cod.reason).toMatch(/limit/);

    const confirmed = await authed(customer.token).post(`${CHECKOUTS}/${checkoutId}/cod`);
    expect(confirmed.status).toBe(409);
    expect(await Payment.countDocuments({ method: PAYMENT_METHOD.COD })).toBe(0);
    expect(
      (await Order.find({ 'checkout.group': checkoutId })).every((order) => order.status === ORDER_STATUS.PAYMENT_PENDING),
    ).toBe(true);
  });

  it('is refused while the online payment is open', async () => {
    expect((await enableCod()).status).toBe(200);
    const { customer, checkoutId } = await placedCheckout();
    await openPayment(customer, checkoutId);
    const confirmed = await authed(customer.token).post(`${CHECKOUTS}/${checkoutId}/cod`);
    expect(confirmed.status).toBe(409);
    expect(await Payment.countDocuments({ method: PAYMENT_METHOD.COD })).toBe(0);
  });
});

/* ========================================================================== *
 * Migration 041
 * ========================================================================== */

describe('migration 041', () => {
  it('is held until the owner names it, and builds the indexes', async () => {
    expect(OWNER_GATED_MIGRATIONS['041-checkout-group-indexes']).toBeTruthy();
    expect(partitionPending([{ name: '041-checkout-group-indexes' }], new Set()).runnable).toEqual([]);

    const migration = await import('../../migrations/041-checkout-group-indexes.js');
    expect(migration.name).toBe('041-checkout-group-indexes');
    const logger = { info: () => {}, warn: () => {} };
    await migration.up({ logger });
    await migration.up({ logger });
    const names = (await PaymentGroup.collection.indexes()).map((index) => index.name);
    expect(names).toEqual(expect.arrayContaining(['one_group_attempt_per_key', 'unique_group_provider_payment']));
    const orderIndexes = (await Order.collection.indexes()).map((index) => index.name);
    expect(orderIndexes).toContain('checkout_group_orders');
  });
});
