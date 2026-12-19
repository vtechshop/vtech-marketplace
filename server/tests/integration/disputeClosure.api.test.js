import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  PAYMENT_STATUS,
  DISPUTE_STATUS,
  DISPUTE_OUTCOME,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Dispute from '../../src/models/Dispute.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import inventoryService from '../../src/services/inventory.service.js';
import { orderStateMachine } from '../../src/domain/order.stateMachine.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  WHERE AN ORDER GOES WHEN ITS DISPUTE CLOSES
 * ==========================================================================
 *
 * A dispute freezes its order at DISPUTED. A dispute can be raised from
 * SHIPPED, IN_TRANSIT, DELIVERED or REFUND_REQUESTED — and the state machine
 * only knew the way back to DELIVERED. So an order disputed before it arrived
 * could never leave DISPUTED: its dispute was withdrawn or decided, the refund
 * (if any) was paid, and the order stayed frozen for ever. Nothing failed; the
 * restore simply returned without a word.
 *
 * Every existing test closed its dispute on a DELIVERED order, and none
 * asserted where the order ended up, which is how it went unseen.
 *
 * What must hold, for EVERY state a dispute can be raised from:
 *
 *   withdrawn, decided for the seller, or a partial allowance
 *       -> the order is back exactly where it stood
 *   refunded in full — however that came about
 *       -> the order ends at REFUNDED, and can never be confirmed delivered
 *   in all of them
 *       -> the order is no longer linked to a dispute in progress
 *       -> the dispute is never left closed with its order still frozen
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR = '/api/v1/vendor/b2b';
const ADMIN = '/api/v1/admin';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

/* -------------------------------------------------------------------------- *
 * Fixtures — the same real flow the fulfilment suite builds its orders with
 * -------------------------------------------------------------------------- */

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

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


/**
 * An order resting in one of the states a dispute can be raised from.
 *
 * SHIPPED, DELIVERED and REFUND_REQUESTED are reached through the endpoints.
 * IN_TRANSIT cannot be: no endpoint leaves an order there — a tracking event
 * moves the SHIPMENT, and confirming delivery walks the order through
 * IN_TRANSIT to DELIVERED in one step. The state exists, a dispute may be
 * raised from it, and the way back must work, so it is entered here by the same
 * state machine the services use.
 */
async function orderIn(state) {
  const context = await shippedOrder();
  const { buyer, orderId } = context;

  if (state === ORDER_STATUS.IN_TRANSIT) {
    const order = await Order.findById(orderId);
    orderStateMachine.assertTransition(order.status, ORDER_STATUS.IN_TRANSIT);
    order.status = ORDER_STATUS.IN_TRANSIT;
    order.statusHistory.push({ status: ORDER_STATUS.IN_TRANSIT, at: new Date(), note: 'In transit' });
    await order.save();
  }
  if (state === ORDER_STATUS.DELIVERED || state === ORDER_STATUS.REFUND_REQUESTED) {
    const delivered = await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
  }
  if (state === ORDER_STATUS.REFUND_REQUESTED) {
    const asked = await authed(buyer.token)
      .post(`${BUYER}/orders/${orderId}/refund-request`)
      .send({ reason: 'A third of the cartons arrived crushed.' });
    expect(asked.status, JSON.stringify(asked.body)).toBeLessThan(300);
  }

  expect((await Order.findById(orderId)).status, 'the fixture did not reach its state').toBe(state);
  return context;
}

/** That order, with a dispute raised on it by its buyer. */
async function disputedFrom(state) {
  const context = await orderIn(state);
  const opened = await authed(context.buyer.token).post(`${BUYER}/disputes`).send({
    orderId: context.orderId,
    reason: 'DAMAGED',
    description: 'Several cartons arrived crushed and the goods inside are unusable.',
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);

  const order = await Order.findById(context.orderId);
  expect(order.status).toBe(ORDER_STATUS.DISPUTED);
  expect(order.statusBeforeDispute).toBe(state);
  expect(order.dispute?.toString()).toBe(opened.body.data.dispute.id);

  const payment = await Payment.findById(context.paymentId);
  return { ...context, disputeId: opened.body.data.dispute.id, paid: payment.amount };
}

const withdraw = (context) =>
  authed(context.buyer.token).post(`${BUYER}/disputes/${context.disputeId}/withdraw`).send({ reason: 'Sorted directly.' });

const resolveAs = (admin, context, body) =>
  authed(admin.token).post(`${ADMIN}/disputes/${context.disputeId}/resolve`).send(body);

/** The order is out of its dispute: not frozen, not linked, nothing remembered. */
async function expectReleasedTo(context, status) {
  const order = await Order.findById(context.orderId);
  expect(order.status, 'the order is not where its dispute should have left it').toBe(status);
  expect(order.status).not.toBe(ORDER_STATUS.DISPUTED);
  expect(order.statusBeforeDispute, 'the state before the dispute is still remembered').toBeNull();
  expect(order.dispute, 'the order is still linked to its closed dispute').toBeNull();

  // And as the buyer and the supplier are shown it: no dispute in progress.
  const asBuyer = await authed(context.buyer.token).get(`${BUYER}/orders/${context.orderId}`);
  expect(asBuyer.status).toBe(200);
  expect(asBuyer.body.data.order.status).toBe(status);
  expect(asBuyer.body.data.order.disputeId).toBeNull();
  const asSupplier = await authed(context.supplier.token).get(`${VENDOR}/orders/${context.orderId}`);
  expect(asSupplier.status).toBe(200);
  expect(asSupplier.body.data.order.status).toBe(status);
  expect(asSupplier.body.data.order.disputeId ?? null).toBeNull();
  return { order, asBuyer: asBuyer.body.data, asSupplier: asSupplier.body.data };
}

const paymentOf = (context) => Payment.findById(context.paymentId);
const ORIGINS = [
  ORDER_STATUS.SHIPPED,
  ORDER_STATUS.IN_TRANSIT,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.REFUND_REQUESTED,
];
/** ₹1,000.00 — comfortably less than any order here is worth. */
const ALLOWANCE = toMinor('1000.00');

/* ========================================================================== *
 * 1. The state machine
 * ========================================================================== */

describe('the order state machine: out of DISPUTED', () => {
  it('leads back to every state a dispute can be raised from', () => {
    for (const origin of ORIGINS) {
      expect(orderStateMachine.can(origin, ORDER_STATUS.DISPUTED), `${origin} -> DISPUTED`).toBe(true);
      expect(orderStateMachine.can(ORDER_STATUS.DISPUTED, origin), `DISPUTED -> ${origin}`).toBe(true);
    }
  });

  it('still ends at REFUNDED, and REFUNDED still leads nowhere', () => {
    expect(orderStateMachine.can(ORDER_STATUS.DISPUTED, ORDER_STATUS.REFUNDED)).toBe(true);
    for (const next of [ORDER_STATUS.SHIPPED, ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DELIVERED, ORDER_STATUS.DISPUTED]) {
      expect(orderStateMachine.can(ORDER_STATUS.REFUNDED, next), `REFUNDED -> ${next}`).toBe(false);
    }
  });

  it('opens no way back to anything before the goods moved', () => {
    for (const earlier of [
      ORDER_STATUS.PENDING,
      ORDER_STATUS.PAYMENT_PENDING,
      ORDER_STATUS.CONFIRMED,
      ORDER_STATUS.PROCESSING,
      ORDER_STATUS.PACKED,
      ORDER_STATUS.READY_TO_SHIP,
      ORDER_STATUS.CANCELLED,
    ]) {
      expect(orderStateMachine.can(ORDER_STATUS.DISPUTED, earlier), `DISPUTED -> ${earlier}`).toBe(false);
    }
  });
});

/* ========================================================================== *
 * 2. The matrix
 * ========================================================================== */

for (const origin of ORIGINS) {
  describe(`a dispute raised while the order is ${origin}`, () => {
    it(`withdrawn: the order is ${origin} again`, async () => {
      const context = await disputedFrom(origin);

      const res = await withdraw(context);

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await Dispute.findById(context.disputeId)).status).toBe(DISPUTE_STATUS.CLOSED);
      await expectReleasedTo(context, origin);
      // No decision was made, so no money moved.
      expect((await paymentOf(context)).refundedAmount ?? 0).toBe(0);
    });

    it(`decided for the seller: the order is ${origin} again, and no money moved`, async () => {
      const admin = await adminAccount();
      const context = await disputedFrom(origin);

      const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED, note: 'Not substantiated.' });

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await Dispute.findById(context.disputeId)).status).toBe(DISPUTE_STATUS.REJECTED);
      const { order } = await expectReleasedTo(context, origin);
      expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
      const payment = await paymentOf(context);
      expect(payment.refundedAmount ?? 0).toBe(0);
      expect(payment.refunds).toHaveLength(0);
    });

    it(`a partial allowance: the order is ${origin} again, and the rest is still owed to the seller`, async () => {
      const admin = await adminAccount();
      const context = await disputedFrom(origin);
      expect(context.paid).toBeGreaterThan(ALLOWANCE);

      const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.PARTIAL, refundAmount: ALLOWANCE });

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.refunded).toBe(ALLOWANCE);
      expect((await Dispute.findById(context.disputeId)).status).toBe(DISPUTE_STATUS.RESOLVED);
      const { order } = await expectReleasedTo(context, origin);
      // Money came back, but not all of it: the order is not a refunded order.
      expect(order.refundedAmount).toBe(ALLOWANCE);
      expect(order.paymentStatus).toBe(PAYMENT_STATUS.VERIFIED);
      const payment = await paymentOf(context);
      expect(payment.refundedAmount).toBe(ALLOWANCE);
      expect(payment.refundableAmount).toBe(context.paid - ALLOWANCE);
      expect(payment.refunds).toHaveLength(1);
    });

    it('refunded in full: the order ends at REFUNDED', async () => {
      const admin = await adminAccount();
      const context = await disputedFrom(origin);

      const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.BUYER_FAVOURED, note: 'Damage confirmed.' });

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.refunded).toBe(context.paid);
      expect((await Dispute.findById(context.disputeId)).status).toBe(DISPUTE_STATUS.RESOLVED);
      const { order } = await expectReleasedTo(context, ORDER_STATUS.REFUNDED);
      expect(order.refundedAmount).toBe(context.paid);
      expect(order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
      const payment = await paymentOf(context);
      expect(payment.refundedAmount).toBe(context.paid);
      expect(payment.refundableAmount).toBe(0);
      expect(payment.refunds).toHaveLength(1);
      // It did not pass back through where it stood on the way.
      const after = order.statusHistory.slice(order.statusHistory.map((e) => e.status).lastIndexOf(ORDER_STATUS.DISPUTED) + 1);
      expect(after.map((entry) => entry.status)).toEqual([ORDER_STATUS.REFUNDED]);
    });
  });
}

/* ========================================================================== *
 * 3. "In full" is read from the money, not from the name of the outcome
 * ========================================================================== */

describe('what counts as refunded in full', () => {
  it('a PARTIAL award that returns everything left ends the order at REFUNDED', async () => {
    const admin = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);

    const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.PARTIAL, refundAmount: context.paid });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.refunded).toBe(context.paid);
    await expectReleasedTo(context, ORDER_STATUS.REFUNDED);
    expect((await paymentOf(context)).refundableAmount).toBe(0);
  });

  it('a PARTIAL award one paisa short of everything does not', async () => {
    const admin = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);

    const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.PARTIAL, refundAmount: context.paid - 1 });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await expectReleasedTo(context, ORDER_STATUS.SHIPPED);
    expect((await paymentOf(context)).refundableAmount).toBe(1);
  });

  it('a dispute decided for the seller on an order ALREADY refunded in full still ends at REFUNDED', async () => {
    const admin = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    // The whole payment is refunded from the payments desk while the dispute is open.
    const refund = await authed(admin.token)
      .post(`${ADMIN}/payments/${context.paymentId}/refund`)
      .send({ reason: 'Refunded while the case was open', idempotencyKey: `closure-${context.orderId}` });
    expect(refund.status, JSON.stringify(refund.body)).toBeLessThan(300);
    expect((await paymentOf(context)).refundableAmount).toBe(0);

    const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Nobody has paid for this order any more, so it does not go back to SHIPPED.
    await expectReleasedTo(context, ORDER_STATUS.REFUNDED);
    expect((await paymentOf(context)).refunds).toHaveLength(1);
  });
});

/* ========================================================================== *
 * 4. A refunded order is over
 * ========================================================================== */

describe('an order refunded in full through its dispute', () => {
  async function refundedFromShipped() {
    const admin = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.BUYER_FAVOURED });
    expect(res.status).toBe(200);
    await expectReleasedTo(context, ORDER_STATUS.REFUNDED);
    return { ...context, admin };
  }

  it('cannot be confirmed delivered by the buyer', async () => {
    const context = await refundedFromShipped();

    const res = await authed(context.buyer.token).post(`${BUYER}/orders/${context.orderId}/confirm-delivery`).send({});

    expect(res.status).toBe(409);
    expect((await Order.findById(context.orderId)).status).toBe(ORDER_STATUS.REFUNDED);
  });

  it('cannot be recorded as delivered by the supplier', async () => {
    const context = await refundedFromShipped();

    const res = await authed(context.supplier.token).post(`${VENDOR}/orders/${context.orderId}/confirm-delivery`).send({});

    expect(res.status).toBe(409);
    expect((await Order.findById(context.orderId)).status).toBe(ORDER_STATUS.REFUNDED);
  });

  it('offers neither side anything further to do', async () => {
    const context = await refundedFromShipped();

    const asBuyer = (await authed(context.buyer.token).get(`${BUYER}/orders/${context.orderId}`)).body.data;
    expect(asBuyer).toMatchObject({
      canCancel: false,
      canConfirmDelivery: false,
      canRequestRefund: false,
      canDispute: false,
    });
    const asSupplier = (await authed(context.supplier.token).get(`${VENDOR}/orders/${context.orderId}`)).body.data;
    expect(asSupplier).toMatchObject({ canProcess: false, canReadyToShip: false, canShip: false, canCancel: false });

    // And the server refuses each of them, whatever the flags say.
    const base = `${VENDOR}/orders/${context.orderId}`;
    for (const step of ['process', 'ready-to-ship', 'cancel']) {
      const res = await authed(context.supplier.token).post(`${base}/${step}`).send({});
      expect(res.status, `the supplier could ${step} a refunded order`).toBeGreaterThanOrEqual(400);
    }
    expect((await authed(context.buyer.token).post(`${BUYER}/orders/${context.orderId}/cancel`).send({})).status).toBeGreaterThanOrEqual(400);
    expect((await Order.findById(context.orderId)).status).toBe(ORDER_STATUS.REFUNDED);
  });

  it('was refunded exactly once, for exactly what was paid', async () => {
    const context = await refundedFromShipped();

    const payment = await paymentOf(context);
    expect(payment.refunds.map((refund) => refund.amount)).toEqual([context.paid]);
    expect(payment.refundedAmount).toBe(payment.amount);
  });

  it('deciding it again refunds nothing more and moves nothing', async () => {
    const context = await refundedFromShipped();
    const before = (await Order.findById(context.orderId)).statusHistory.length;

    const again = await resolveAs(context.admin, context, { outcome: DISPUTE_OUTCOME.BUYER_FAVOURED });
    const reversed = await resolveAs(context.admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED });

    expect(again.status).toBe(200);
    expect(reversed.status).toBe(200);
    // The standing decision, not the second one.
    expect((await Dispute.findById(context.disputeId)).resolution.outcome).toBe(DISPUTE_OUTCOME.BUYER_FAVOURED);
    const order = await Order.findById(context.orderId);
    expect(order.status).toBe(ORDER_STATUS.REFUNDED);
    expect(order.statusHistory).toHaveLength(before);
    const payment = await paymentOf(context);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(context.paid);
  });

  it('CONCURRENT decisions refund once and release the order once', async () => {
    const admin = await adminAccount();
    const second = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);

    const answers = await Promise.all([
      resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.BUYER_FAVOURED }),
      resolveAs(second, context, { outcome: DISPUTE_OUTCOME.BUYER_FAVOURED }),
    ]);

    expect(answers.map((res) => res.status)).toEqual([200, 200]);
    const { order } = await expectReleasedTo(context, ORDER_STATUS.REFUNDED);
    expect(order.statusHistory.filter((entry) => entry.status === ORDER_STATUS.REFUNDED)).toHaveLength(1);
    const payment = await paymentOf(context);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(context.paid);
  });
});

/* ========================================================================== *
 * 5. A released order carries on
 * ========================================================================== */

describe('an order put back where it stood', () => {
  it('after a withdrawal from SHIPPED, can be confirmed delivered', async () => {
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    await withdraw(context);
    const { asBuyer } = await expectReleasedTo(context, ORDER_STATUS.SHIPPED);
    expect(asBuyer.canConfirmDelivery).toBe(true);

    const res = await authed(context.buyer.token).post(`${BUYER}/orders/${context.orderId}/confirm-delivery`).send({});

    expect(res.status).toBe(200);
    expect((await Order.findById(context.orderId)).status).toBe(ORDER_STATUS.DELIVERED);
  });

  it('after a decision for the seller on SHIPPED, the supplier can record delivery', async () => {
    const admin = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED });
    await expectReleasedTo(context, ORDER_STATUS.SHIPPED);

    const res = await authed(context.supplier.token).post(`${VENDOR}/orders/${context.orderId}/confirm-delivery`).send({});

    expect(res.status).toBe(200);
    expect((await Order.findById(context.orderId)).status).toBe(ORDER_STATUS.DELIVERED);
  });

  it('after a partial allowance on SHIPPED, is delivered with the allowance still deducted', async () => {
    const admin = await adminAccount();
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.PARTIAL, refundAmount: ALLOWANCE });
    await expectReleasedTo(context, ORDER_STATUS.SHIPPED);

    const res = await authed(context.buyer.token).post(`${BUYER}/orders/${context.orderId}/confirm-delivery`).send({});

    expect(res.status).toBe(200);
    const order = await Order.findById(context.orderId);
    expect(order.status).toBe(ORDER_STATUS.DELIVERED);
    expect(order.refundedAmount).toBe(ALLOWANCE);
    const payment = await paymentOf(context);
    expect(payment.refundedAmount).toBe(ALLOWANCE);
    expect(payment.refundableAmount).toBe(context.paid - ALLOWANCE);
    expect(payment.refunds).toHaveLength(1);
  });

  it('is not offered "open a dispute" a second time', async () => {
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    await withdraw(context);

    const { asBuyer } = await expectReleasedTo(context, ORDER_STATUS.SHIPPED);

    // The link is gone, but the order has had its dispute: the offer was only
    // ever made on an order that never had one, and that has not changed.
    expect(asBuyer.canDispute).toBe(false);
    expect(await Dispute.countDocuments({ order: context.orderId })).toBe(1);
  });
});

/* ========================================================================== *
 * 6. Never half closed
 * ========================================================================== */

describe('a dispute whose order cannot be released', () => {
  /** An order frozen with a remembered state DISPUTED has no way back to. */
  async function unreleasable() {
    const context = await disputedFrom(ORDER_STATUS.SHIPPED);
    await Order.updateOne({ _id: context.orderId }, { $set: { statusBeforeDispute: ORDER_STATUS.CONFIRMED } });
    return context;
  }

  it('is not recorded as decided: the dispute stays live and the order stays frozen', async () => {
    const admin = await adminAccount();
    const context = await unreleasable();

    const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED });

    expect(res.status, 'an unreleasable order was reported as settled').toBeGreaterThanOrEqual(400);
    const dispute = await Dispute.findById(context.disputeId);
    expect(Dispute.LIVE).toContain(dispute.status);
    expect(dispute.resolution?.outcome ?? null).toBeNull();
    const order = await Order.findById(context.orderId);
    expect(order.status).toBe(ORDER_STATUS.DISPUTED);
    expect(order.dispute?.toString()).toBe(context.disputeId);
  });

  it('is not recorded as withdrawn either', async () => {
    const context = await unreleasable();

    const res = await withdraw(context);

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(Dispute.LIVE).toContain((await Dispute.findById(context.disputeId)).status);
    expect((await Order.findById(context.orderId)).status).toBe(ORDER_STATUS.DISPUTED);
  });

  it('can still be decided once the order is releasable again — and then closes whole', async () => {
    const admin = await adminAccount();
    const context = await unreleasable();
    expect((await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED })).status).toBeGreaterThanOrEqual(400);

    await Order.updateOne({ _id: context.orderId }, { $set: { statusBeforeDispute: ORDER_STATUS.SHIPPED } });
    const res = await resolveAs(admin, context, { outcome: DISPUTE_OUTCOME.SELLER_FAVOURED });

    expect(res.status).toBe(200);
    expect((await Dispute.findById(context.disputeId)).status).toBe(DISPUTE_STATUS.REJECTED);
    await expectReleasedTo(context, ORDER_STATUS.SHIPPED);
  });
});
