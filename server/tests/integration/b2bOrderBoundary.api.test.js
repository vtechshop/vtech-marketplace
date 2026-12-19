import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Shipment from '../../src/models/Shipment.js';
import Inventory from '../../src/models/Inventory.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import { signResult, signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  A WHOLESALE ENDPOINT ANSWERS FOR WHOLESALE ORDERS
 * ==========================================================================
 *
 * `Order.channel` has always been the discriminator — `'B2C' | 'B2B'`, indexed,
 * set at creation by both paths. The `/customer/b2b/orders` LIST used it. The
 * single-order lookup behind every other endpoint on that surface did not: it
 * filtered on the id and the owner alone, so a buyer's RETAIL order answered
 * the wholesale endpoints.
 *
 * That is not only a leak, because the two channels cancel by different rules
 * ON PURPOSE (docs/B2B_FULFILLMENT.md): retail stops at PAYMENT_PENDING, and
 * wholesale runs to PROCESSING, because a negotiated order carries a commitment
 * a basket does not. With no channel filter the wider rule could be applied to
 * the narrower channel's order — a CONFIRMED retail order that
 * `/customer/orders/:id/cancel` had just refused was cancelled AND REFUNDED
 * through `/customer/b2b/orders/:id/cancel`. One order, two routes, two
 * answers, and real money moved on the wrong one.
 *
 * Neither cancellation rule is changed here. Each is simply confined to the
 * channel it was written for.
 */

const RETAIL_ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/mock';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';

/* -------------------------------------------------------------------------- */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function stocked(product, units = 500) {
  const inv = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inv._id },
    { $set: { 'buckets.ALL.onHand': units, 'buckets.ALL.available': units } },
  );
}

async function retailProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product);
  return product;
}

async function wholesaleProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product, 5000);
  return product;
}

/**
 * A RETAIL order placed by an account that also holds B2B permissions.
 *
 * That combination is the whole point: the wholesale routes authorise on the
 * caller's permissions, so a plain CUSTOMER is stopped by RBAC and never
 * reaches the gap. Only the order's own channel can stop this buyer.
 */
async function paidRetailOrder(seller, { role = ROLES.B2B_BUYER } = {}) {
  const product = await retailProduct(seller);
  const shopper = await registerAndLogin({ role });
  const address = await authed(shopper.token).post(ADDRESSES).send(addressInput());
  await authed(shopper.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });

  const placed = await authed(shopper.token)
    .post(RETAIL_ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;

  const opened = await authed(shopper.token)
    .post(PAYMENTS)
    .send({ orderId, method: 'UPI', idempotencyKey: `retail-${orderId}` });
  const payment = await Payment.findById(opened.body.data.payment.paymentId);
  const raw = JSON.stringify({
    id: `evt_${orderId}`,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: 'ref_retail',
    amount: payment.amount,
    currency: payment.currency,
  });
  const hook = await api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
  expect(hook.status).toBe(200);

  return { shopper, orderId, product };
}

/** An UNPAID retail order, still in the retail cancellation window. */
async function pendingRetailOrder(seller) {
  const product = await retailProduct(seller);
  const shopper = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(shopper.token).post(ADDRESSES).send(addressInput());
  await authed(shopper.token).post(`${CART}/items`).send({ productId: product.id, quantity: 1 });
  const placed = await authed(shopper.token)
    .post(RETAIL_ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  return { shopper, orderId: placed.body.data.order.id };
}

/** A genuine WHOLESALE order, paid, so it sits at CONFIRMED. */
async function paidWholesaleOrder(supplier, { quantity = 100 } = {}) {
  const buyerAccount = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(buyerAccount.token).post(ADDRESSES).send(addressInput());
  const buyer = { ...buyerAccount, addressId: address.body.data.address.id };
  const product = await wholesaleProduct(supplier.seller);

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
  const orderId = accepted.body.data.orderId;

  const initiated = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const payment = await Payment.findById(initiated.body.data.payment.paymentId);
  await authed(buyer.token)
    .post(`${PAYMENTS}/${payment._id}/verify`)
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

  return { buyer, supplier, orderId, product };
}

/** Everything a rejected cross-channel call must leave alone. */
async function snapshot(orderId) {
  const order = await Order.findById(orderId);
  const payment = await Payment.findOne({ order: orderId });
  return {
    status: order.status,
    paymentStatus: order.paymentStatus,
    cancelledAt: order.cancelledAt ?? null,
    refundedAmount: order.refundedAmount,
    paymentTxnStatus: payment?.status ?? null,
    paymentRefunds: payment?.refunds?.length ?? 0,
    shipments: await Shipment.countDocuments({ order: orderId }),
    ledgerRows: await SettlementLedgerEntry.countDocuments({}),
    available: (await Inventory.findOne({ product: order.items[0].product }))?.buckets?.ALL
      ?.available,
  };
}

/* ========================================================================== *
 * 1. A retail order is not a wholesale order
 * ========================================================================== */

describe('a retail order presented to the wholesale buyer endpoints', () => {
  /**
   * NOW CLOSED, BY THE OTHER HALF OF THIS INTEGRATION.
   *
   * This read used to be pinned at 200 with a note that scoping it needed the
   * channel passed from `buyerOrders.controller.js`, which is Person 1-owned —
   * that change is the read boundary integrated alongside this one. With both
   * halves present the whole wholesale surface answers for wholesale orders
   * only, so the pin flips to what it always should have been.
   *
   * `b2bOrderReadBoundary.api.test.js` covers the read in full; this keeps the
   * one assertion here so the combined contract is legible from either file.
   */
  it('is not readable either — the read boundary closes with it', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);

    const read = await authed(shopper.token).get(`${BUYER_B2B}/orders/${orderId}`);
    expect(read.status).toBe(404);
  });

  it('cannot be cancelled under the wider wholesale rule', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);

    const order = await Order.findById(orderId);
    expect(order.channel).toBe(CHANNELS.B2C);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);

    // Its own route refuses it: retail stops at PAYMENT_PENDING.
    const retail = await authed(shopper.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'retail route' });
    expect(retail.status).toBeGreaterThanOrEqual(400);

    // THE REGRESSION: the wholesale route accepted it, cancelled it and
    // refunded the payment, because CONFIRMED is in BUYER_CANCELLABLE.
    const before = await snapshot(orderId);
    const wholesale = await authed(shopper.token)
      .post(`${BUYER_B2B}/orders/${orderId}/cancel`)
      .send({ reason: 'wholesale route' });

    expect(wholesale.status).toBe(404);
    expect(await snapshot(orderId)).toEqual(before);
  });

  it('cannot be refund-requested through the wholesale route', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);
    const before = await snapshot(orderId);

    const refund = await authed(shopper.token)
      .post(`${BUYER_B2B}/orders/${orderId}/refund-request`)
      .send({ reason: 'not wholesale' });

    // THE REGRESSION: this marked a retail order REFUND_REQUESTED.
    expect(refund.status).toBe(404);
    expect(await snapshot(orderId)).toEqual(before);
  });

  /**
   * Confirm-delivery is NOT scoped, on purpose. Phase O mounted the retail
   * route onto the same service call because DELIVERED is what triggers
   * settlement and a B2C order had no other way to reach it
   * (modules/customer/orders/orders.routes.js). Scoping the shared lookup would
   * silently take retail settlement away again — which is exactly what an
   * earlier version of this fix did, and what the O2 journey caught.
   */
  it('is still confirm-deliverable, because retail settlement depends on it', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);

    const confirmed = await authed(shopper.token)
      .post(`${BUYER_B2B}/orders/${orderId}/confirm-delivery`)
      .send({});

    // 409 (wrong state — nothing was dispatched), never 404.
    expect(confirmed.status).toBe(409);
  });

  it('never appears in the wholesale order list', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);

    const list = await authed(shopper.token).get(`${BUYER_B2B}/orders`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((order) => order.id)).not.toContain(orderId);
  });
});

/* ========================================================================== *
 * 2. Rejection moves nothing
 * ========================================================================== */

describe('a refused cross-channel call', () => {
  it('changes no status, no payment, no stock, no shipment and no ledger row', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);

    const before = await snapshot(orderId);

    await authed(shopper.token).get(`${BUYER_B2B}/orders/${orderId}`);
    await authed(shopper.token).post(`${BUYER_B2B}/orders/${orderId}/cancel`).send({ reason: 'x' });
    await authed(shopper.token)
      .post(`${BUYER_B2B}/orders/${orderId}/refund-request`)
      .send({ reason: 'x' });

    const after = await snapshot(orderId);
    expect(after).toEqual(before);
    expect(after.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(after.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
    expect(after.paymentRefunds).toBe(0);
  });
});

/* ========================================================================== *
 * 3. The wholesale contract is unchanged
 * ========================================================================== */

describe('a genuine wholesale order', () => {
  it('is still readable and cancellable by its buyer at CONFIRMED', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await paidWholesaleOrder(supplier);

    const order = await Order.findById(orderId);
    expect(order.channel).toBe(CHANNELS.B2B);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);

    const read = await authed(buyer.token).get(`${BUYER_B2B}/orders/${orderId}`);
    expect(read.status).toBe(200);
    expect(read.body.data.canCancel).toBe(true);

    const cancelled = await authed(buyer.token)
      .post(`${BUYER_B2B}/orders/${orderId}/cancel`)
      .send({ reason: 'changed our forecast' });

    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
  });

  it('is still refused once the supplier has packed it — the documented boundary', async () => {
    const supplier = await approvedSellerAccount();
    const { buyer, orderId } = await paidWholesaleOrder(supplier);

    await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
    // PROCESSING is the last cancellable state for a buyer.
    const atBoundary = await authed(buyer.token).get(`${BUYER_B2B}/orders/${orderId}`);
    expect(atBoundary.body.data.canCancel).toBe(true);

    await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});
    const past = await Order.findById(orderId);
    expect(past.status).toBe(ORDER_STATUS.READY_TO_SHIP);

    const refused = await authed(buyer.token)
      .post(`${BUYER_B2B}/orders/${orderId}/cancel`)
      .send({ reason: 'too late' });

    expect(refused.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('is still hidden from a different buyer', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await paidWholesaleOrder(supplier);
    const stranger = await registerAndLogin({ role: ROLES.B2B_BUYER });

    expect((await authed(stranger.token).get(`${BUYER_B2B}/orders/${orderId}`)).status).toBe(404);
    expect(
      (await authed(stranger.token).post(`${BUYER_B2B}/orders/${orderId}/cancel`).send({})).status,
    ).toBe(404);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('is still driven normally by its own supplier', async () => {
    const supplier = await approvedSellerAccount();
    const { orderId } = await paidWholesaleOrder(supplier);

    const read = await authed(supplier.token).get(`${VENDOR_B2B}/orders/${orderId}`);
    expect(read.status).toBe(200);

    const processing = await authed(supplier.token)
      .post(`${VENDOR_B2B}/orders/${orderId}/process`)
      .send({});
    expect(processing.status).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PROCESSING);
  });

  it('is still hidden from a different supplier', async () => {
    const supplier = await approvedSellerAccount();
    const stranger = await approvedSellerAccount();
    const { orderId } = await paidWholesaleOrder(supplier);

    expect((await authed(stranger.token).get(`${VENDOR_B2B}/orders/${orderId}`)).status).toBe(404);
    expect(
      (await authed(stranger.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({}))
        .status,
    ).toBe(404);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });
});

/* ========================================================================== *
 * 4. The retail contract is unchanged
 * ========================================================================== */

describe('retail cancellation still behaves exactly as before', () => {
  it('cancels an order that is still in the retail window', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await pendingRetailOrder(seller.seller);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.PAYMENT_PENDING);

    const cancelled = await authed(shopper.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'changed my mind' });

    expect(cancelled.status).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
  });

  it('still refuses one that has passed it', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller);

    const refused = await authed(shopper.token)
      .post(`${RETAIL_ORDERS}/${orderId}/cancel`)
      .send({ reason: 'too late' });

    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('still lets a plain customer read their own retail order', async () => {
    const seller = await approvedSellerAccount();
    const { shopper, orderId } = await paidRetailOrder(seller.seller, { role: ROLES.CUSTOMER });

    const read = await authed(shopper.token).get(`${RETAIL_ORDERS}/${orderId}`);
    expect(read.status).toBe(200);
    expect(read.body.data.order.id).toBe(orderId);
  });
});
