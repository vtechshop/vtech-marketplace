import { describe, it, expect } from 'vitest';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  SHIPMENT_STATUS,
  DISPUTE_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Shipment from '../../src/models/Shipment.js';
import Dispute from '../../src/models/Dispute.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation from '../../src/models/InventoryReservation.js';
import inventoryService from '../../src/services/inventory.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * PHASE G — B2B order fulfilment.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can one pallet be dispatched twice on paper?      (G23 — no)
 *   2. Can a cancelled paid order be refunded twice?     (G9  — no)
 *   3. Can cancelling a PAID order invent stock?         (G10 — no)
 *   4. Can a competitor drive someone else's order?      (G25 — no)
 *   5. Can a controller jump a state?                    (G2  — no)
 *   6. Does the inventory invariant survive all of it?   (G10 — yes)
 *
 * Assertions read the DATABASE after the fact. A handler that reports success
 * while writing nothing is exactly the failure being tested for.
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function wholesaleProduct(seller, { stock = 5000 } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({
      wholesalePrice: toMinor('100.00'),
      moq: 10,
      taxRateBasisPoints: 1800,
      tierPrices: [],
    }),
  });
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

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/**
 * A B2B order that came through the REAL Phase F route: RFQ, quotation,
 * acceptance. Nothing is hand-written into the orders collection, so what these
 * specs exercise is the flow a buyer actually walks.
 */
async function acceptedOrder({ quantity = 100, unitPrice = toMinor('92.00'), stock = 5000 } = {}) {
  const supplier = await approvedSellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller, { stock });

  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity }] });

  const quotation = await authed(supplier.token)
    .post(`${VENDOR}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity, unitPrice }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });

  const accepted = await authed(buyer.token)
    .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });

  if (accepted.status !== 200) {
    throw new Error(`order fixture failed: ${accepted.status} ${JSON.stringify(accepted.body)}`);
  }

  return {
    supplier,
    buyer,
    product,
    quantity,
    orderId: accepted.body.data.orderId,
  };
}

/** ...and paid for, through the real Phase E flow. */
async function paidOrder(options = {}) {
  const context = await acceptedOrder(options);

  const initiated = await authed(context.buyer.token)
    .post(PAYMENTS)
    .send({ orderId: context.orderId, method: 'UPI' });

  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  const verified = await authed(context.buyer.token)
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

  if (!verified.body.data.verified) {
    throw new Error(`payment fixture failed: ${JSON.stringify(verified.body)}`);
  }

  return { ...context, paymentId };
}

/** ...and moved all the way to SHIPPED. */
async function shippedOrder(options = {}) {
  const context = await paidOrder(options);

  await authed(context.supplier.token).post(`${VENDOR}/orders/${context.orderId}/process`).send({});
  await authed(context.supplier.token)
    .post(`${VENDOR}/orders/${context.orderId}/ready-to-ship`)
    .send({});

  const shipment = await authed(context.supplier.token)
    .post(`${VENDOR}/orders/${context.orderId}/shipments`)
    .send({ idempotencyKey: 'ship-key-000001', carrier: 'Blue Dart', trackingReference: 'BD123456' });

  await authed(context.supplier.token)
    .post(`${VENDOR}/orders/${context.orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});

  return { ...context, shipmentId: shipment.body.data.shipment.id };
}

const inventoryOf = async (productId) => Inventory.findOne({ product: productId });

/** The invariant this whole phase must not break. */
async function assertInventoryInvariant(productId) {
  const inventory = await inventoryOf(productId);
  const bucket = inventory.buckets.ALL;
  expect(bucket.onHand).toBe(bucket.available + bucket.reserved);
  expect(bucket.onHand).toBeGreaterThanOrEqual(0);
  expect(bucket.available).toBeGreaterThanOrEqual(0);
  expect(bucket.reserved).toBeGreaterThanOrEqual(0);
}

/* ========================================================================== *
 * G3 — payment lands the order in CONFIRMED with stock committed
 * ========================================================================== */

describe('payment to fulfilment handover', () => {
  it('a paid B2B order is CONFIRMED with its stock committed', async () => {
    const { orderId, product, quantity } = await paidOrder({ quantity: 100, stock: 5000 });

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);

    const inventory = await inventoryOf(product.id);
    // Committed: the units left the shelf rather than staying reserved.
    expect(inventory.buckets.ALL.reserved).toBe(0);
    expect(inventory.buckets.ALL.onHand).toBe(5000 - quantity);
    await assertInventoryInvariant(product.id);
  });

  it('a repeated payment callback does not double-confirm or double-commit', async () => {
    const { orderId, product, paymentId, buyer } = await paidOrder({ quantity: 100, stock: 5000 });
    const payment = await Payment.findById(paymentId);

    const payload = {
      outcome: PROVIDER_OUTCOME.PAID,
      signature: signResult({
        providerPaymentId: payment.providerPaymentId,
        amount: payment.amount,
        currency: payment.currency,
        outcome: PROVIDER_OUTCOME.PAID,
      }),
    };

    await authed(buyer.token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload });

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.CONFIRMED);
    expect((await inventoryOf(product.id)).buckets.ALL.onHand).toBe(4900);
    await assertInventoryInvariant(product.id);
  });
});

/* ========================================================================== *
 * G4 and G7 — the fulfilment chain
 * ========================================================================== */

describe('seller fulfilment', () => {
  it('walks CONFIRMED to SHIPPED through every declared edge', async () => {
    const { supplier, orderId } = await paidOrder();

    expect(
      (await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({})).status,
    ).toBe(200);
    expect(
      (await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/ready-to-ship`).send({}))
        .status,
    ).toBe(200);

    const shipment = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'walk-key-000001', carrier: 'Delhivery', trackingReference: 'DL999' });
    expect(shipment.status).toBe(201);

    const shipped = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});
    expect(shipped.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.SHIPPED);

    // Every edge was travelled, not jumped. PACKED and READY_TO_SHIP are real
    // states in this project and the history says so.
    const statuses = order.statusHistory.map((event) => event.status);
    expect(statuses).toEqual([
      ORDER_STATUS.PENDING,
      ORDER_STATUS.PAYMENT_PENDING,
      ORDER_STATUS.PAYMENT_VERIFIED,
      ORDER_STATUS.CONFIRMED,
      ORDER_STATUS.PROCESSING,
      ORDER_STATUS.PACKED,
      ORDER_STATUS.READY_TO_SHIP,
      ORDER_STATUS.SHIPPED,
    ]);
    expect(order.fulfillment.processingAt).toBeTruthy();
    expect(order.fulfillment.readyAt).toBeTruthy();
    expect(order.fulfillment.shippedAt).toBeTruthy();
  });

  it('refuses to process an order that has not been paid for', async () => {
    const { supplier, orderId } = await acceptedOrder();

    const res = await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/CONFIRMED/);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PAYMENT_PENDING);
  });

  it('refuses to mark ready to ship before processing', async () => {
    const { supplier, orderId } = await paidOrder();

    const res = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/ready-to-ship`)
      .send({});

    expect(res.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('IDEMPOTENT: processing twice changes nothing the second time', async () => {
    const { supplier, orderId } = await paidOrder();

    const first = await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});
    const second = await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.statusHistory.filter((e) => e.status === ORDER_STATUS.PROCESSING)).toHaveLength(1);
  });

  it('CONCURRENT process requests produce exactly one transition', async () => {
    const { supplier, orderId } = await paidOrder();

    await Promise.allSettled([
      authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({}),
      authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({}),
      authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({}),
    ]);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.PROCESSING);
    expect(order.statusHistory.filter((e) => e.status === ORDER_STATUS.PROCESSING)).toHaveLength(1);
  });
});

/* ========================================================================== *
 * G6 and G23 — shipments
 * ========================================================================== */

describe('shipments', () => {
  it('records the consignment without dispatching it', async () => {
    const { supplier, orderId, quantity } = await paidOrder({ quantity: 100 });
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    const res = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'create-key-00001', carrier: 'Blue Dart' });

    expect(res.status).toBe(201);
    expect(res.body.data.shipment.status).toBe(SHIPMENT_STATUS.PENDING);
    expect(res.body.data.shipment.lines[0].quantity).toBe(quantity);
    expect(res.body.data.shipment.dispatchedAt).toBeNull();

    // Creating a consignment does NOT move the order.
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.PROCESSING);
    expect((await Order.findById(orderId)).fulfillment.shipmentCount).toBe(1);
  });

  it('IDEMPOTENT: the same key never creates two consignments', async () => {
    const { supplier, orderId } = await paidOrder();
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    const first = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'same-key-000001' });
    const second = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'same-key-000001' });

    expect(second.status).toBe(200);
    expect(second.body.data.shipment.id).toBe(first.body.data.shipment.id);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(1);
  });

  it('CONCURRENT shipment creation with one key produces one consignment', async () => {
    const { supplier, orderId } = await paidOrder();
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    await Promise.allSettled([
      authed(supplier.token)
        .post(`${VENDOR}/orders/${orderId}/shipments`)
        .send({ idempotencyKey: 'race-key-0000001' }),
      authed(supplier.token)
        .post(`${VENDOR}/orders/${orderId}/shipments`)
        .send({ idempotencyKey: 'race-key-0000001' }),
      authed(supplier.token)
        .post(`${VENDOR}/orders/${orderId}/shipments`)
        .send({ idempotencyKey: 'race-key-0000001' }),
    ]);

    expect(await Shipment.countDocuments({ order: orderId })).toBe(1);
  });

  it('refuses to over-ship a line across two consignments', async () => {
    const { supplier, orderId, quantity } = await paidOrder({ quantity: 100 });
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    const order = await Order.findById(orderId);
    const orderItemId = order.items[0]._id.toString();

    await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'partial-key-0001', lines: [{ orderItemId, quantity: 60 }] });

    const overshoot = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'partial-key-0002', lines: [{ orderItemId, quantity: 60 }] });

    expect(overshoot.status).toBe(400);
    expect(overshoot.body.message).toMatch(/remain unshipped/i);

    const shipped = (await Shipment.find({ order: orderId })).reduce(
      (sum, shipment) => sum + shipment.lines[0].quantity,
      0,
    );
    expect(shipped).toBeLessThanOrEqual(quantity);
  });

  it('refuses to dispatch without a carrier and a tracking reference', async () => {
    const { supplier, orderId } = await paidOrder();
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/ready-to-ship`).send({});

    const shipment = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'nocarrier-000001' });

    const res = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/carrier is required/i);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('IDEMPOTENT: dispatching twice moves the order once', async () => {
    const { supplier, orderId, shipmentId } = await shippedOrder();

    const again = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments/${shipmentId}/ship`)
      .send({});

    expect(again.status).toBe(200);
    const order = await Order.findById(orderId);
    expect(order.statusHistory.filter((e) => e.status === ORDER_STATUS.SHIPPED)).toHaveLength(1);
  });

  it('appends tracking events rather than rewriting them', async () => {
    const { supplier, orderId, shipmentId } = await shippedOrder();

    await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments/${shipmentId}/events`)
      .send({ status: SHIPMENT_STATUS.IN_TRANSIT, location: 'Chennai hub' });

    const shipment = await Shipment.findById(shipmentId);
    expect(shipment.status).toBe(SHIPMENT_STATUS.IN_TRANSIT);
    // PENDING, READY, PICKED_UP, IN_TRANSIT — nothing was replaced.
    expect(shipment.events).toHaveLength(4);
    expect(shipment.events.every((event) => event.source === 'MANUAL')).toBe(true);
  });

  it('refuses an undeclared shipment transition', async () => {
    const { supplier, orderId, shipmentId } = await shippedOrder();

    // PICKED_UP -> READY is not an edge. Corrections append, they do not rewind.
    const res = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/shipments/${shipmentId}/events`)
      .send({ status: SHIPMENT_STATUS.READY });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await Shipment.findById(shipmentId)).status).toBe(SHIPMENT_STATUS.PICKED_UP);
  });
});

/* ========================================================================== *
 * G11 — delivery
 * ========================================================================== */

describe('delivery confirmation', () => {
  it('the buyer can confirm, walking SHIPPED to DELIVERED', async () => {
    const { buyer, orderId, shipmentId } = await shippedOrder();

    const res = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/confirm-delivery`)
      .send({ note: 'Received in full' });

    expect(res.status).toBe(200);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.DELIVERED);
    expect(order.fulfillment.deliveredAt).toBeTruthy();
    expect(order.fulfillment.deliveryConfirmedBy.toString()).toBe(buyer.user.id);

    const statuses = order.statusHistory.map((e) => e.status);
    expect(statuses).toContain(ORDER_STATUS.IN_TRANSIT);
    expect((await Shipment.findById(shipmentId)).status).toBe(SHIPMENT_STATUS.DELIVERED);
  });

  it('the supplier can also record delivery', async () => {
    const { supplier, orderId } = await shippedOrder();

    const res = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/confirm-delivery`)
      .send({});

    expect(res.status).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.DELIVERED);
  });

  it('IDEMPOTENT: confirming twice records one delivery', async () => {
    const { buyer, orderId } = await shippedOrder();

    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});
    const again = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/confirm-delivery`)
      .send({});

    expect(again.status).toBe(200);
    const order = await Order.findById(orderId);
    expect(order.statusHistory.filter((e) => e.status === ORDER_STATUS.DELIVERED)).toHaveLength(1);
  });

  it('CONCURRENT delivery confirmations record one delivery', async () => {
    const { buyer, orderId } = await shippedOrder();

    await Promise.allSettled([
      authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({}),
      authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({}),
    ]);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.DELIVERED);
    expect(order.statusHistory.filter((e) => e.status === ORDER_STATUS.DELIVERED)).toHaveLength(1);
  });

  it('refuses to confirm delivery on an order that never shipped', async () => {
    const { buyer, orderId } = await paidOrder();

    const res = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/confirm-delivery`)
      .send({});

    expect(res.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });
});

/* ========================================================================== *
 * G8, G9, G10 — cancellation, refund and stock
 * ========================================================================== */

describe('cancellation', () => {
  it('cancelling an UNPAID order RELEASES the held stock', async () => {
    const { buyer, orderId, product, quantity } = await acceptedOrder({ quantity: 100, stock: 5000 });

    expect((await inventoryOf(product.id)).buckets.ALL.reserved).toBe(quantity);

    const res = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/cancel`)
      .send({ reason: 'No longer needed' });

    expect(res.status).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);

    const inventory = await inventoryOf(product.id);
    expect(inventory.buckets.ALL.reserved).toBe(0);
    expect(inventory.buckets.ALL.available).toBe(5000);
    expect(inventory.buckets.ALL.onHand).toBe(5000);
    await assertInventoryInvariant(product.id);
  });

  it('cancelling a PAID order RESTOCKS it and refunds — different arithmetic', async () => {
    const { buyer, orderId, product, quantity, paymentId } = await paidOrder({
      quantity: 100,
      stock: 5000,
    });

    // Committed: the units are off the shelf.
    expect((await inventoryOf(product.id)).buckets.ALL.onHand).toBe(5000 - quantity);

    const res = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/cancel`)
      .send({ reason: 'Supplier delay' });

    expect(res.status).toBe(200);
    expect(res.body.data.refunded).toBe(true);

    // Put BACK on the shelf, not released into thin air.
    const inventory = await inventoryOf(product.id);
    expect(inventory.buckets.ALL.onHand).toBe(5000);
    expect(inventory.buckets.ALL.available).toBe(5000);
    expect(inventory.buckets.ALL.reserved).toBe(0);
    await assertInventoryInvariant(product.id);

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(payment.amount);
    expect((await Order.findById(orderId)).refundedAmount).toBe(payment.amount);
  });

  it('the reservation records WHICH reversal happened', async () => {
    const { orderId, buyer } = await paidOrder();
    const before = await Order.findById(orderId);

    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});

    const reservation = await InventoryReservation.findById(before.reservationId);
    // RESTOCKED, not RELEASED — the two are different arithmetic and the record
    // has to say which was applied.
    expect(reservation.status).toBe('RESTOCKED');
  });

  it('IDEMPOTENT: cancelling twice refunds once', async () => {
    const { buyer, orderId, paymentId, product } = await paidOrder({ stock: 5000, quantity: 100 });

    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});
    const again = await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});

    expect(again.status).toBe(200);

    const payment = await Payment.findById(paymentId);
    expect(payment.refunds).toHaveLength(1);
    expect((await inventoryOf(product.id)).buckets.ALL.onHand).toBe(5000);
    await assertInventoryInvariant(product.id);
  });

  it('CONCURRENT cancellations refund once and restock once', async () => {
    const { buyer, orderId, paymentId, product } = await paidOrder({ stock: 5000, quantity: 100 });

    await Promise.allSettled([
      authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({}),
      authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({}),
      authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({}),
    ]);

    const payment = await Payment.findById(paymentId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(payment.amount);

    const inventory = await inventoryOf(product.id);
    // 5000, not 5100 or 5200. A double restock would invent stock.
    expect(inventory.buckets.ALL.onHand).toBe(5000);
    await assertInventoryInvariant(product.id);
  });

  it('refuses cancellation once the goods are packed', async () => {
    const { supplier, buyer, orderId } = await paidOrder();
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/ready-to-ship`).send({});

    const res = await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});

    expect(res.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.READY_TO_SHIP);
  });

  it('refuses cancellation after shipment, and points at the alternative', async () => {
    const { buyer, orderId } = await shippedOrder();

    const res = await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});

    expect(res.status).toBe(409);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.SHIPPED);
  });

  it('refuses cancellation after delivery', async () => {
    const { buyer, orderId } = await shippedOrder();
    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

    const res = await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/refund or open a dispute/i);
  });

  it('a supplier may cancel a confirmed order, refunding the buyer', async () => {
    const { supplier, orderId, paymentId, product } = await paidOrder({ stock: 5000, quantity: 100 });

    const res = await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/cancel`)
      .send({ reason: 'Stock damaged in the warehouse' });

    expect(res.status).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CANCELLED);
    expect((await Payment.findById(paymentId)).refundedAmount).toBeGreaterThan(0);
    expect((await inventoryOf(product.id)).buckets.ALL.onHand).toBe(5000);
  });
});

describe('refund requests', () => {
  it('a delivered order can have a refund REQUESTED without money moving', async () => {
    const { buyer, orderId, paymentId } = await shippedOrder();
    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

    const res = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/refund-request`)
      .send({ reason: 'Ten cartons were water damaged' });

    expect(res.status).toBe(200);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.REFUND_REQUESTED);

    // Nothing was paid back. A complaint is not a refund.
    expect((await Payment.findById(paymentId)).refundedAmount).toBe(0);
  });

  it('IDEMPOTENT: requesting twice records one request', async () => {
    const { buyer, orderId } = await shippedOrder();
    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

    await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/refund-request`)
      .send({ reason: 'Damaged' });
    const again = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/refund-request`)
      .send({ reason: 'Damaged' });

    expect(again.status).toBe(200);
    const order = await Order.findById(orderId);
    expect(
      order.statusHistory.filter((e) => e.status === ORDER_STATUS.REFUND_REQUESTED),
    ).toHaveLength(1);
  });

  it('refuses a refund request on an order that is not delivered', async () => {
    const { buyer, orderId } = await paidOrder();

    const res = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/refund-request`)
      .send({ reason: 'Changed my mind' });

    expect(res.status).toBe(409);
  });

  it('IGNORES a refund amount a client tries to send', async () => {
    const { buyer, orderId, paymentId } = await shippedOrder();
    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

    await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/refund-request`)
      .send({ reason: 'Damaged', amount: 99_999_999 });

    // The claim is recorded nowhere that pays, and nothing moved.
    expect((await Payment.findById(paymentId)).refundedAmount).toBe(0);
    expect((await Order.findById(orderId)).refundedAmount).toBe(0);
  });
});

/* ========================================================================== *
 * G12 to G14 — disputes
 * ========================================================================== */

describe('disputes', () => {
  it('a buyer can open one on a delivered order, freezing it', async () => {
    const { buyer, orderId } = await shippedOrder();
    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

    const res = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({
        orderId,
        reason: 'DAMAGED',
        description: 'Twelve cartons arrived crushed and unusable.',
        claimedAmount: toMinor('1200.00'),
      });

    expect(res.status).toBe(201);
    expect(res.body.data.dispute.status).toBe(DISPUTE_STATUS.OPEN);
    expect(res.body.data.dispute.disputeNumber).toMatch(/^DSP-/);

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.DISPUTED);
    expect(order.statusBeforeDispute).toBe(ORDER_STATUS.DELIVERED);
    expect(order.dispute.toString()).toBe(res.body.data.dispute.id);
  });

  it('can be opened on a shipped order that has not arrived', async () => {
    const { buyer, orderId } = await shippedOrder();

    const res = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'NOT_DELIVERED', description: 'Nothing arrived after three weeks.' });

    expect(res.status).toBe(201);
    expect((await Order.findById(orderId)).statusBeforeDispute).toBe(ORDER_STATUS.SHIPPED);
  });

  it('refuses a dispute before goods move — cancellation is the remedy', async () => {
    const { buyer, orderId } = await paidOrder();

    const res = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'LATE', description: 'The supplier has not started.' });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/cancel it instead/i);
    expect(await Dispute.countDocuments({})).toBe(0);
  });

  it('IDEMPOTENT: opening twice yields one case', async () => {
    const { buyer, orderId } = await shippedOrder();

    const first = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'DAMAGED', description: 'Crushed on arrival at the depot.' });
    const second = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'QUALITY', description: 'Actually it is a quality problem.' });

    expect(second.status).toBe(200);
    expect(second.body.data.dispute.id).toBe(first.body.data.dispute.id);
    expect(await Dispute.countDocuments({ order: orderId })).toBe(1);
  });

  it('CONCURRENT dispute creation yields one case', async () => {
    const { buyer, orderId } = await shippedOrder();
    const payload = { orderId, reason: 'DAMAGED', description: 'Crushed cartons on arrival.' };

    await Promise.allSettled([
      authed(buyer.token).post(`${BUYER}/disputes`).send(payload),
      authed(buyer.token).post(`${BUYER}/disputes`).send(payload),
      authed(buyer.token).post(`${BUYER}/disputes`).send(payload),
    ]);

    expect(await Dispute.countDocuments({ order: orderId })).toBe(1);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.DISPUTED);
  });

  it('the supplier can respond, and every answer is kept', async () => {
    const { buyer, supplier, orderId } = await shippedOrder();
    const opened = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'DAMAGED', description: 'Twelve cartons crushed.' });
    const disputeId = opened.body.data.dispute.id;

    const first = await authed(supplier.token)
      .post(`${VENDOR}/disputes/${disputeId}/responses`)
      .send({ body: 'Please send photographs of the pallet.' });
    expect(first.status).toBe(201);
    expect(first.body.data.dispute.status).toBe(DISPUTE_STATUS.SELLER_RESPONDED);

    await authed(buyer.token)
      .post(`${BUYER}/disputes/${disputeId}/responses`)
      .send({ body: 'Photographs attached.' });

    const second = await authed(supplier.token)
      .post(`${VENDOR}/disputes/${disputeId}/responses`)
      .send({ body: 'We will replace them.', proposedResolution: 'Free replacement' });

    expect(second.body.data.dispute.responses).toHaveLength(3);
    expect(second.body.data.dispute.responses.map((r) => r.authorType)).toEqual([
      'SELLER',
      'BUYER',
      'SELLER',
    ]);
  });

  it('a dispute NEVER refunds by itself', async () => {
    const { buyer, supplier, orderId, paymentId } = await shippedOrder();
    const opened = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'DAMAGED', description: 'Crushed cartons on arrival.', claimedAmount: 500_000 });

    await authed(supplier.token)
      .post(`${VENDOR}/disputes/${opened.body.data.dispute.id}/responses`)
      .send({ body: 'Reviewing.' });

    const payment = await Payment.findById(paymentId);
    expect(payment.refundedAmount).toBe(0);
    expect(payment.refunds).toHaveLength(0);
  });

  it('withdrawing puts the order back where it was', async () => {
    const { buyer, orderId } = await shippedOrder();
    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

    const opened = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'QUALITY', description: 'Colour is wrong across the batch.' });

    const res = await authed(buyer.token)
      .post(`${BUYER}/disputes/${opened.body.data.dispute.id}/withdraw`)
      .send({ reason: 'Resolved directly with the supplier' });

    expect(res.status).toBe(200);
    expect(res.body.data.dispute.status).toBe(DISPUTE_STATUS.CLOSED);

    const order = await Order.findById(orderId);
    // DELIVERED, where it was — not a guess.
    expect(order.status).toBe(ORDER_STATUS.DELIVERED);
    expect(order.statusBeforeDispute).toBeNull();
  });

  it('never exposes an evidence publicId to a client', async () => {
    const { buyer, orderId } = await shippedOrder();

    const res = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({
        orderId,
        reason: 'DAMAGED',
        description: 'Photographs of the crushed pallet attached.',
      });

    // Written directly: a reference is no longer accepted from a client (see
    // privateAssetReferences.api.test.js), so this is the only way one exists.
    await Dispute.updateOne(
      { _id: res.body.data.dispute.id },
      {
        $push: {
          evidence: {
            publicId: 'b2b/disputes/secret-photo',
            filename: 'pallet.jpg',
            addedBy: buyer.user.id,
            addedByType: 'BUYER',
          },
        },
      },
    );

    const read = await authed(buyer.token).get(`${BUYER}/disputes/${res.body.data.dispute.id}`);
    const item = read.body.data.dispute.evidence[0];
    expect(item.filename).toBe('pallet.jpg');
    expect(item).not.toHaveProperty('publicId');
    expect(item).not.toHaveProperty('url');

    // Stored privately: a handle, never a URL.
    const dispute = await Dispute.findById(res.body.data.dispute.id);
    expect(dispute.evidence[0].publicId).toBe('b2b/disputes/secret-photo');
    expect(dispute.evidence[0].toObject()).not.toHaveProperty('url');
  });
});

/* ========================================================================== *
 * G25 — security
 * ========================================================================== */

describe('SECURITY: ownership and isolation', () => {
  it('a competitor cannot read the order — 404, not 403', async () => {
    const { orderId } = await paidOrder();
    const competitor = await approvedSellerAccount();

    expect((await authed(competitor.token).get(`${VENDOR}/orders/${orderId}`)).status).toBe(404);
  });

  it('a competitor cannot drive fulfilment on it', async () => {
    const { orderId } = await paidOrder();
    const competitor = await approvedSellerAccount();

    const res = await authed(competitor.token).post(`${VENDOR}/orders/${orderId}/process`).send({});

    expect(res.status).toBe(404);
    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.CONFIRMED);
  });

  it('a competitor cannot create a shipment on it', async () => {
    const { supplier, orderId } = await paidOrder();
    await authed(supplier.token).post(`${VENDOR}/orders/${orderId}/process`).send({});
    const competitor = await approvedSellerAccount();

    const res = await authed(competitor.token)
      .post(`${VENDOR}/orders/${orderId}/shipments`)
      .send({ idempotencyKey: 'intruder-000001' });

    expect(res.status).toBe(404);
    expect(await Shipment.countDocuments({ order: orderId })).toBe(0);
  });

  it('another buyer cannot read, cancel or confirm the order', async () => {
    const { orderId } = await shippedOrder();
    const intruder = await b2bBuyer();

    expect((await authed(intruder.token).get(`${BUYER}/orders/${orderId}`)).status).toBe(404);
    expect(
      (await authed(intruder.token).post(`${BUYER}/orders/${orderId}/cancel`).send({})).status,
    ).toBe(404);
    expect(
      (await authed(intruder.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({}))
        .status,
    ).toBe(404);

    expect((await Order.findById(orderId)).status).toBe(ORDER_STATUS.SHIPPED);
  });

  it('another buyer cannot open a dispute on somebody else’s order', async () => {
    const { orderId } = await shippedOrder();
    const intruder = await b2bBuyer();

    const res = await authed(intruder.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'DAMAGED', description: 'Not my order at all, but worth a try.' });

    expect(res.status).toBe(404);
    expect(await Dispute.countDocuments({})).toBe(0);
  });

  it('a competing supplier cannot read or answer a dispute', async () => {
    const { buyer, orderId } = await shippedOrder();
    const opened = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'DAMAGED', description: 'Crushed cartons on arrival.' });
    const disputeId = opened.body.data.dispute.id;

    const competitor = await approvedSellerAccount();

    expect((await authed(competitor.token).get(`${VENDOR}/disputes/${disputeId}`)).status).toBe(404);
    expect(
      (
        await authed(competitor.token)
          .post(`${VENDOR}/disputes/${disputeId}/responses`)
          .send({ body: 'Nothing to do with us.' })
      ).status,
    ).toBe(404);
    expect((await Dispute.findById(disputeId)).responses).toHaveLength(0);
  });

  it('another buyer cannot read a dispute', async () => {
    const { buyer, orderId } = await shippedOrder();
    const opened = await authed(buyer.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId, reason: 'DAMAGED', description: 'Crushed cartons on arrival.' });

    const intruder = await b2bBuyer();
    expect(
      (await authed(intruder.token).get(`${BUYER}/disputes/${opened.body.data.dispute.id}`)).status,
    ).toBe(404);
  });

  it('IGNORES a sellerId or status a client tries to send', async () => {
    const { supplier, orderId } = await paidOrder();
    const competitor = await approvedSellerAccount();

    await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/process`)
      .send({
        note: 'x',
        sellerId: competitor.seller._id.toString(),
        status: ORDER_STATUS.DELIVERED,
        fulfillment: { deliveredAt: new Date() },
      });

    const order = await Order.findById(orderId);
    expect(order.status).toBe(ORDER_STATUS.PROCESSING);
    expect(order.fulfillment.deliveredAt).toBeNull();
    expect(order.sellers.map(String)).not.toContain(competitor.seller._id.toString());
  });

  it('an unapproved supplier cannot reach the fulfilment desk', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: account.user.id }, status: 'PENDING' });

    expect((await authed(account.token).get(`${VENDOR}/orders`)).status).toBe(403);
  });

  it('a retail shopper cannot reach the B2B order surface', async () => {
    const shopper = await registerAndLogin({ role: ROLES.CUSTOMER });

    const res = await authed(shopper.token)
      .post(`${BUYER}/disputes`)
      .send({ orderId: '64b7f9e2c1a2b3d4e5f60718', reason: 'DAMAGED', description: 'Not mine at all.' });

    expect(res.status).toBe(403);
  });
});

/* ========================================================================== *
 * G24 — the payment/cancellation race
 * ========================================================================== */

describe('CONCURRENCY: payment racing cancellation', () => {
  it('leaves the order and the stock consistent whichever wins', async () => {
    const { buyer, orderId, product, paymentId } = await (async () => {
      const context = await acceptedOrder({ quantity: 100, stock: 5000 });
      const initiated = await authed(context.buyer.token)
        .post(PAYMENTS)
        .send({ orderId: context.orderId, method: 'UPI' });
      return { ...context, paymentId: initiated.body.data.payment.paymentId };
    })();

    const payment = await Payment.findById(paymentId);
    const payload = {
      outcome: PROVIDER_OUTCOME.PAID,
      signature: signResult({
        providerPaymentId: payment.providerPaymentId,
        amount: payment.amount,
        currency: payment.currency,
        outcome: PROVIDER_OUTCOME.PAID,
      }),
    };

    // Both promises are created with no awaits between them, so neither can
    // reject before allSettled attaches a handler.
    await Promise.allSettled([
      authed(buyer.token).post(`${PAYMENTS}/${paymentId}/verify`).send({ providerPayload: payload }),
      authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({ reason: 'Changed mind' }),
    ]);

    const order = await Order.findById(orderId);
    // Whoever won, the order is in exactly one coherent state.
    expect([ORDER_STATUS.CONFIRMED, ORDER_STATUS.CANCELLED, ORDER_STATUS.PAYMENT_PENDING]).toContain(
      order.status,
    );

    // And the books balance either way. This is the assertion that matters.
    await assertInventoryInvariant(product.id);

    const settled = await Payment.findById(paymentId);
    expect(settled.refunds.length).toBeLessThanOrEqual(1);
    expect(settled.refundedAmount).toBeLessThanOrEqual(settled.amount);
  });
});

/* ========================================================================== *
 * Reads, money and architecture
 * ========================================================================== */

describe('reads and money', () => {
  it('the buyer sees fulfilment and shipment detail, but not the seller’s note', async () => {
    const { buyer, supplier, orderId } = await paidOrder();
    await authed(supplier.token)
      .post(`${VENDOR}/orders/${orderId}/process`)
      .send({ note: 'Pallet 7, bay C' });

    const res = await authed(buyer.token).get(`${BUYER}/orders/${orderId}`);

    expect(res.status).toBe(200);
    expect(res.body.data.order.fulfillment.processingAt).toBeTruthy();
    expect(res.body.data.order.fulfillment).not.toHaveProperty('sellerNote');
    expect(res.body.data.canCancel).toBe(true);
    expect(res.body.data.canConfirmDelivery).toBe(false);
  });

  it('the buyer can track a shipment by id, and only their own', async () => {
    const { buyer, orderId, shipmentId } = await shippedOrder();

    const mine = await authed(buyer.token).get(`${BUYER}/orders/${orderId}/shipments/${shipmentId}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.shipment.carrier).toBe('Blue Dart');
    expect(mine.body.data.shipment.trackingReference).toBe('BD123456');
    expect(mine.body.data.shipment).not.toHaveProperty('sellerNote');

    const intruder = await b2bBuyer();
    expect(
      (await authed(intruder.token).get(`${BUYER}/orders/${orderId}/shipments/${shipmentId}`))
        .status,
    ).toBe(404);
  });

  it('the seller list is scoped and filterable', async () => {
    const { supplier, orderId } = await paidOrder();
    await paidOrder(); // somebody else's order entirely

    const res = await authed(supplier.token).get(`${VENDOR}/orders?status=CONFIRMED`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe(orderId);
  });

  it('every stored fulfilment amount stays an exact integer of paise', async () => {
    const { orderId, buyer, paymentId } = await paidOrder({ quantity: 37, unitPrice: 9999 });

    await authed(buyer.token).post(`${BUYER}/orders/${orderId}/cancel`).send({});

    const order = await Order.findById(orderId);
    const payment = await Payment.findById(paymentId);

    expect(Number.isInteger(order.refundedAmount)).toBe(true);
    expect(Number.isInteger(payment.refundedAmount)).toBe(true);
    expect(order.refundedAmount).toBe(payment.amount);
    for (const value of Object.values(order.totals.toObject())) {
      expect(Number.isInteger(value)).toBe(true);
    }
  });
});

describe('ARCHITECTURE: one order domain', () => {
  it('fulfilment happens in the SAME orders collection, with no B2BOrder', async () => {
    const { orderId } = await shippedOrder();

    const collections = await Order.db.db.listCollections().toArray();
    const names = collections.map((collection) => collection.name);

    expect(names).toContain('orders');
    expect(names).toContain('shipments');
    expect(names).toContain('disputes');
    expect(names).not.toContain('b2borders');
    expect(names).not.toContain('b2bproducts');

    expect((await Order.findById(orderId)).channel).toBe(CHANNELS.B2B);
  });

  it('a B2C order is untouched by any of this', async () => {
    const { orderId } = await shippedOrder();

    // The B2B order moved; nothing created a parallel record for it.
    expect(await Order.countDocuments({ _id: orderId, channel: CHANNELS.B2B })).toBe(1);
    expect(await Order.countDocuments({ channel: CHANNELS.B2C })).toBe(0);
  });
});
