import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, ORDER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Shipment from '../../src/models/Shipment.js';
import Inventory from '../../src/models/Inventory.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';

/**
 * ==========================================================================
 *  THE WHOLESALE ORDER DESK ANSWERS FOR WHOLESALE ORDERS
 * ==========================================================================
 *
 * `listOrders` on this router has always passed `channel: CHANNELS.B2B`, so the
 * buyer's wholesale LIST was scoped. The single-order read was not: it resolved
 * on the id and the owner alone, so a buyer holding B2B permissions could read
 * their own RETAIL order through `GET /customer/b2b/orders/:id` — order number,
 * grand total and status included.
 *
 * The account matters: these routes authorise on the CALLER's permissions, so a
 * plain CUSTOMER is stopped by RBAC and never reaches the gap. Only the order's
 * own channel can stop a buyer who legitimately holds both.
 *
 * The discriminator is `Order.channel` — `'B2C' | 'B2B'`, indexed, set by both
 * creation paths. Nothing new is introduced here.
 */

const RETAIL_ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';

/* -------------------------------------------------------------------------- */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stocked(product, units = 500) {
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': units, 'buckets.ALL.available': units } },
  );
}

/** A real retail order, placed by an account that also holds B2B permissions. */
async function retailOrder(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product);

  const shopper = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(shopper.token).post(ADDRESSES).send(addressInput());
  await authed(shopper.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
  const placed = await authed(shopper.token)
    .post(RETAIL_ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);

  return { shopper, orderId: placed.body.data.order.id, product };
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
  await stocked(product, 5000);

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

  return { buyer, orderId: accepted.body.data.orderId };
}

/** Everything a rejected read must leave exactly as it was. */
async function snapshot(orderId) {
  const order = await Order.findById(orderId);
  return {
    status: order.status,
    paymentStatus: order.paymentStatus,
    cancelledAt: order.cancelledAt ?? null,
    refundedAmount: order.refundedAmount,
    refundRequestedAt: order.refundRequestedAt ?? null,
    payments: await Payment.countDocuments({ order: orderId }),
    shipments: await Shipment.countDocuments({ order: orderId }),
    ledgerRows: await SettlementLedgerEntry.countDocuments({}),
    available: (await Inventory.findOne({ product: order.items[0].product }))?.buckets?.ALL
      ?.available,
  };
}

/* ========================================================================== *
 * 1. The discriminator itself
 * ========================================================================== */

describe('Order.channel', () => {
  it('is B2C on a retail order and B2B on a quotation-accepted one', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId: retailId } = await retailOrder(supplier.seller);
    const { orderId: wholesaleId } = await wholesaleOrder(supplier);

    expect((await Order.findById(retailId)).channel).toBe(CHANNELS.B2C);
    expect((await Order.findById(wholesaleId)).channel).toBe(CHANNELS.B2B);
  });
});

/* ========================================================================== *
 * 2. What the wholesale detail endpoint answers
 * ========================================================================== */

describe('GET /customer/b2b/orders/:id', () => {
  it('returns the buyer’s own wholesale order', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await wholesaleOrder(supplier);

    const read = await authed(buyer.token).get(`${BUYER_B2B}/orders/${orderId}`);

    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.data.order.id).toBe(orderId);
    expect(read.body.data).toHaveProperty('canCancel');
    expect(read.body.data).toHaveProperty('shipments');
  });

  it('refuses the same buyer’s own RETAIL order', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId } = await retailOrder(supplier.seller);

    // THE REGRESSION: 200, with the whole retail order in the body.
    const read = await authed(shopper.token).get(`${BUYER_B2B}/orders/${orderId}`);
    expect(read.status).toBe(404);
  });

  it('discloses nothing about the retail order it refused', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId } = await retailOrder(supplier.seller);
    const order = await Order.findById(orderId);

    const read = await authed(shopper.token).get(`${BUYER_B2B}/orders/${orderId}`);
    const body = JSON.stringify(read.body);

    expect(body).not.toContain(order.orderNumber);
    expect(body).not.toContain(String(order.totals.grandTotal));
    expect(body).not.toContain(order.status);
    expect(body).not.toContain(String(order.sellers[0]));
    expect(read.body?.data?.order ?? null).toBeNull();
  });

  it('answers a retail order exactly as it answers someone else’s order', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId: retailId } = await retailOrder(supplier.seller);
    const { orderId: strangersId } = await wholesaleOrder(supplier);

    const mineButRetail = await authed(shopper.token).get(`${BUYER_B2B}/orders/${retailId}`);
    const notMine = await authed(shopper.token).get(`${BUYER_B2B}/orders/${strangersId}`);

    // Indistinguishable: the caller cannot tell which order exists.
    expect(mineButRetail.status).toBe(notMine.status);
    expect(mineButRetail.body.message).toBe(notMine.body.message);
  });

  it('still refuses another buyer’s wholesale order', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await wholesaleOrder(supplier);
    const stranger = await registerAndLogin({ role: ROLES.B2B_BUYER });

    expect((await authed(stranger.token).get(`${BUYER_B2B}/orders/${orderId}`)).status).toBe(404);
  });

  it('still refuses a signed-out caller', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await wholesaleOrder(supplier);

    expect((await api().get(`${BUYER_B2B}/orders/${orderId}`)).status).toBe(401);
  });
});

/* ========================================================================== *
 * 3. A refused read moves nothing
 * ========================================================================== */

describe('a refused cross-channel read', () => {
  it('leaves order, payment, shipment, inventory and ledger untouched', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId } = await retailOrder(supplier.seller);

    const before = await snapshot(orderId);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      const read = await authed(shopper.token).get(`${BUYER_B2B}/orders/${orderId}`);
      expect(read.status).toBe(404);
    }

    expect(await snapshot(orderId)).toEqual(before);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });
});

/* ========================================================================== *
 * 4. Everything around it is unchanged
 * ========================================================================== */

describe('the routes either side of it', () => {
  it('the retail detail endpoint still returns the retail order', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId } = await retailOrder(supplier.seller);

    const read = await authed(shopper.token).get(`${RETAIL_ORDERS}/${orderId}`);

    expect(read.status).toBe(200);
    expect(read.body.data.order.id).toBe(orderId);
  });

  it('the wholesale list still shows wholesale orders and hides retail ones', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId: wholesaleId } = await wholesaleOrder(supplier);
    const { shopper, orderId: retailId } = await retailOrder(supplier.seller);

    const mine = await authed(buyer.token).get(`${BUYER_B2B}/orders`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((order) => order.id)).toContain(wholesaleId);

    const theirs = await authed(shopper.token).get(`${BUYER_B2B}/orders`);
    expect(theirs.body.data.map((order) => order.id)).not.toContain(retailId);
  });

  it('the seller can still read the wholesale order from their own desk', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await wholesaleOrder(supplier);

    const read = await authed(supplier.token).get(`${VENDOR_B2B}/orders/${orderId}`);
    expect(read.status).toBe(200);
  });
});

/* ========================================================================== *
 * 5. The other direction: the RETAIL list does not show wholesale orders
 *
 * Everything above closes the wholesale desk to retail orders. The retail
 * history had the mirror-image gap: it listed on the owner alone, so a buyer's
 * wholesale orders appeared there too, beside retail actions the server refuses
 * for them. The LIST is now retail only. The single-order lookup behind it is
 * deliberately NOT narrowed — a wholesale order is read and paid for through it.
 * ========================================================================== */

/** One account holding both: a retail order and a wholesale order of its own. */
async function buyerWithBoth(supplier) {
  const { buyer, orderId: wholesaleId } = await wholesaleOrder(supplier);

  const product = await makeProduct({
    seller: supplier.seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product);

  await authed(buyer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
  const placed = await authed(buyer.token).post(RETAIL_ORDERS).send({ shippingAddressId: buyer.addressId });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);

  return { buyer, wholesaleId, retailId: placed.body.data.order.id };
}

describe('GET /customer/orders — the retail history', () => {
  it('lists the retail order and leaves the wholesale one out', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, wholesaleId, retailId } = await buyerWithBoth(supplier);

    // The account really does own one of each.
    expect((await Order.findById(wholesaleId)).channel).toBe(CHANNELS.B2B);
    expect((await Order.findById(retailId)).channel).toBe(CHANNELS.B2C);
    expect(await Order.countDocuments({ user: buyer.user.id })).toBe(2);

    const list = await authed(buyer.token).get(RETAIL_ORDERS);

    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).toEqual([retailId]);
    expect(list.body.data.map((order) => order.channel)).toEqual([CHANNELS.B2C]);
    expect(list.body.data.map((order) => order.id)).not.toContain(wholesaleId);
  });

  it('counts and pages retail orders only', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, retailId } = await buyerWithBoth(supplier);

    const first = await authed(buyer.token).get(RETAIL_ORDERS).query({ page: 1, limit: 1 });
    expect(first.body.data.map((order) => order.id)).toEqual([retailId]);
    expect(first.body.meta.pagination).toMatchObject({ page: 1, limit: 1, total: 1, totalPages: 1 });
    expect(first.body.meta.pagination.hasNextPage).toBe(false);

    // There is no second page for the wholesale order to be hiding on.
    const second = await authed(buyer.token).get(RETAIL_ORDERS).query({ page: 2, limit: 1 });
    expect(second.status).toBe(200);
    expect(second.body.data).toEqual([]);
    expect(second.body.meta.pagination.total).toBe(1);
  });

  it('leaves it out under a status filter too', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, wholesaleId, retailId } = await buyerWithBoth(supplier);

    // Both orders are awaiting payment, so the status alone would match both.
    expect((await Order.findById(wholesaleId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
    expect((await Order.findById(retailId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);

    const list = await authed(buyer.token).get(RETAIL_ORDERS).query({ status: ORDER_STATUS.PAYMENT_PENDING });
    expect(list.body.data.map((order) => order.id)).toEqual([retailId]);
    expect(list.body.meta.pagination.total).toBe(1);
  });

  it('still lists an order written before `channel` existed', async () => {
    const supplier = await approvedSellerAccount();
    const { shopper, orderId } = await retailOrder(supplier.seller);

    // As such an order is stored: with no `channel` at all. The schema default
    // only applies when a document is created, so this is done on the stored
    // document itself, past the model.
    await Order.collection.updateOne({ _id: (await Order.findById(orderId))._id }, { $unset: { channel: '' } });
    expect((await Order.collection.findOne({ orderNumber: (await Order.findById(orderId)).orderNumber })).channel).toBeUndefined();

    const list = await authed(shopper.token).get(RETAIL_ORDERS);
    expect(list.body.data.map((order) => order.id)).toEqual([orderId]);
    expect(list.body.meta.pagination.total).toBe(1);
  });

  it('keeps the wholesale list exactly as it was', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, wholesaleId, retailId } = await buyerWithBoth(supplier);

    const list = await authed(buyer.token).get(`${BUYER_B2B}/orders`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).toEqual([wholesaleId]);
    expect(list.body.data.map((order) => order.id)).not.toContain(retailId);
  });
});

describe('a wholesale order outside the retail list', () => {
  it('is still read through GET /customer/orders/:id by its owner', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, wholesaleId } = await buyerWithBoth(supplier);

    const read = await authed(buyer.token).get(`${RETAIL_ORDERS}/${wholesaleId}`);

    expect(read.status).toBe(200);
    expect(read.body.data.order.id).toBe(wholesaleId);
    expect(read.body.data.order.channel).toBe(CHANNELS.B2B);
  });

  it('is still paid for through the existing payment flow', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, wholesaleId } = await buyerWithBoth(supplier);
    const order = await Order.findById(wholesaleId);

    const options = await authed(buyer.token).get(`${RETAIL_ORDERS}/${wholesaleId}/payment-options`);
    expect(options.status).toBe(200);

    const payment = await authed(buyer.token)
      .post('/api/v1/customer/payments')
      .send({ orderId: wholesaleId, method: 'UPI' });

    expect(payment.status, JSON.stringify(payment.body)).toBe(200);
    const stored = await Payment.findById(payment.body.data.payment.paymentId);
    expect(stored.order.toString()).toBe(wholesaleId);
    expect(stored.amount).toBe(order.totals.grandTotal);
  });

  it('is still refused to another buyer through that lookup', async () => {
    const supplier = await approvedSellerAccount();
    const { wholesaleId } = await buyerWithBoth(supplier);
    const stranger = await registerAndLogin({ role: ROLES.B2B_BUYER });

    const read = await authed(stranger.token).get(`${RETAIL_ORDERS}/${wholesaleId}`);
    expect(read.status).toBe(404);

    const list = await authed(stranger.token).get(RETAIL_ORDERS);
    expect(list.body.data).toEqual([]);
  });
});
