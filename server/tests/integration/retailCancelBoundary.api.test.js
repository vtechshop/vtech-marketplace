import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import inventoryService from '../../src/services/inventory.service.js';

/**
 * ==========================================================================
 *  THE RETAIL CANCEL ROUTE CANCELS RETAIL ORDERS
 * ==========================================================================
 *
 * `POST /customer/orders/:id/cancel` sits behind `ORDER_READ_OWN` alone. The
 * wholesale route additionally requires `B2B_ORDER_PLACE`. Both resolve the
 * order by id and owner, so a buyer WITHOUT `B2B_ORDER_PLACE` could cancel a
 * wholesale order through the retail door — the permission the wholesale desk
 * exists to enforce, bypassed by using the other one.
 *
 * It is a PERMISSION bypass, not a state one: `CUSTOMER_CANCELLABLE` (PENDING,
 * PAYMENT_PENDING) is a strict subset of `BUYER_CANCELLABLE`, so no wider
 * window is reachable. What is skipped is `fulfillmentService.cancelB2BOrder`,
 * which is what knows how a wholesale cancellation unwinds — the refund, the
 * restock, and the cash-on-delivery branch.
 *
 * `getForCustomer` is deliberately NOT narrowed: the same lookup authorises
 * paying for an order, and a wholesale order is paid through
 * `/customer/payments`. Narrowing it would stop wholesale orders being paid for
 * at all.
 */

const RETAIL_ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';

/* -------------------------------------------------------------------------- */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stocked(product, units = 5000) {
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': units, 'buckets.ALL.available': units } },
  );
}

/** A real wholesale order, through the quotation flow that creates them. */
async function wholesaleOrder(supplier, { quantity = 100 } = {}) {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  const buyer = { ...account, addressId: address.body.data.address.id };

  const product = await makeProduct({
    seller: supplier.seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product);

  const rfq = await authed(buyer.token)
    .post(`${BUYER_B2B}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity }] });

  const quotation = await authed(supplier.token)
    .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity, unitPrice: toMinor('92.00') }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });

  const accepted = await authed(buyer.token)
    .post(`${BUYER_B2B}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);

  return { buyer, supplier, orderId: accepted.body.data.orderId, product };
}

/** A real retail order, unpaid, still inside the retail cancellation window. */
async function retailOrder(seller, { role = ROLES.CUSTOMER } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product, 500);

  const shopper = await registerAndLogin({ role });
  const address = await authed(shopper.token).post(ADDRESSES).send(addressInput());
  await authed(shopper.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
  const placed = await authed(shopper.token)
    .post(RETAIL_ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);

  return { shopper, orderId: placed.body.data.order.id, product };
}

/** Everything a refused cancellation must leave alone. */
async function snapshot(orderId) {
  const order = await Order.findById(orderId);
  return {
    status: order.status,
    paymentStatus: order.paymentStatus,
    cancelledAt: order.cancelledAt ?? null,
    stockReserved: order.stockReserved,
    reservationId: order.reservationId ? String(order.reservationId) : null,
    refundedAmount: order.refundedAmount,
    payments: await Payment.countDocuments({ order: orderId }),
    ledgerRows: await SettlementLedgerEntry.countDocuments({}),
    heldReservations: await InventoryReservation.countDocuments({
      order: orderId,
      status: 'HELD',
    }),
  };
}

/* ========================================================================== *
 * 1. A wholesale order is not cancellable through the retail door
 * ========================================================================== */

describe('POST /customer/orders/:id/cancel', () => {
  it('refuses a wholesale order, and changes nothing', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);

    const order = await Order.findById(orderId);
    expect(order.channel).toBe(CHANNELS.B2B);
    // The state the retail rule would otherwise have accepted.
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);

    const before = await snapshot(orderId);

    // THE REGRESSION: this cancelled a wholesale order behind ORDER_READ_OWN
    // alone, skipping the wholesale unwind entirely.
    const refused = await authed(buyer.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'through the retail door' });

    expect(refused.status).toBe(404);
    expect(await snapshot(orderId)).toEqual(before);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('discloses nothing about the wholesale order it refused', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);
    const order = await Order.findById(orderId);

    const refused = await authed(buyer.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'x' });
    const body = JSON.stringify(refused.body);

    expect(body).not.toContain(order.orderNumber);
    expect(body).not.toContain(String(order.totals.grandTotal));
    expect(body).not.toContain(order.status);
  });

  it('answers it exactly as it answers an order that is not theirs', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);
    const other = await wholesaleOrder(supplier);

    const mineButWholesale = await authed(buyer.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'x' });
    const notMine = await authed(buyer.token)
      .post(`${RETAIL_ORDERS}/${other.orderId}/cancel`)
      .send({ reason: 'x' });

    expect(mineButWholesale.status).toBe(notMine.status);
    expect(mineButWholesale.body.message).toBe(notMine.body.message);
  });
});

/* ========================================================================== *
 * 2. The wholesale door still works
 * ========================================================================== */

describe('the wholesale cancellation route', () => {
  it('still cancels the same order for a buyer who holds the permission', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);

    const cancelled = await authed(buyer.token)
      .post(`${BUYER_B2B}/orders/${orderId}/cancel`)
      .send({ reason: 'through the right door' });

    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
  });

  it('gives the held stock back, as it always did', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId, product } = await wholesaleOrder(supplier);

    const before = (await Inventory.findOne({ product: product._id })).buckets.ALL;
    expect(before.reserved).toBeGreaterThan(0);

    await authed(buyer.token).post(`${BUYER_B2B}/orders/${orderId}/cancel`).send({ reason: 'x' });

    const after = (await Inventory.findOne({ product: product._id })).buckets.ALL;
    expect(after.reserved).toBe(0);
    expect(after.available).toBe(before.available + before.reserved);
  });
});

/* ========================================================================== *
 * 3. Retail cancellation is untouched
 * ========================================================================== */

describe('retail cancellation still behaves exactly as before', () => {
  it('cancels a retail order inside its window', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId } = await retailOrder(supplier.seller);

    const cancelled = await authed(shopper.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'changed my mind' });

    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
  });

  it('gives a cancelled retail order its held stock back', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId, product } = await retailOrder(supplier.seller);

    await authed(shopper.token).post(`${RETAIL_ORDERS}/${orderId}/cancel`).send({ reason: 'x' });

    const after = (await Inventory.findOne({ product: product._id })).buckets.ALL;
    expect(after.reserved).toBe(0);
  });

  it('still refuses another customer’s retail order', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await retailOrder(supplier.seller);
    const stranger = await registerAndLogin();

    const refused = await authed(stranger.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'x' });

    expect(refused.status).toBe(404);
    expect((await Order.findById(orderId)).status).not.toBe(ORDER_STATUS.CANCELLED);
  });

  it('still refuses a signed-out caller', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await retailOrder(supplier.seller);

    expect((await api().post(`${RETAIL_ORDERS}/${orderId}/cancel`).send({})).status).toBe(401);
  });
});

/* ========================================================================== *
 * 4. The shared lookup stays channel-agnostic, on purpose
 * ========================================================================== */

describe('paying for a wholesale order still works', () => {
  it('opens a payment through the customer payments route', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);

    // This resolves the order through the SAME `getForCustomer` lookup. Had the
    // channel been enforced there instead, a wholesale order could never be
    // paid for.
    const opened = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });

    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.data.payment.paymentId).toBeTruthy();
  });

  it('still lets the buyer read the wholesale order on its own desk', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);

    const read = await authed(buyer.token).get(`${BUYER_B2B}/orders/${orderId}`);
    expect(read.status).toBe(200);
  });
});
