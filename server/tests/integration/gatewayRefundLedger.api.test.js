import { describe, it, expect } from 'vitest';
import { authed, api, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, PAYMENT_TXN_STATUS, PAYMENT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import PaymentEvent from '../../src/models/PaymentEvent.js';
import Inventory from '../../src/models/Inventory.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import paymentService from '../../src/services/payment.service.js';
import { signResult, signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import razorpayProvider from '../../src/services/payment/providers/razorpay.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  A GATEWAY REFUND MUST REACH THE LEDGER
 * ==========================================================================
 *
 * The reversal machinery is not in question and is not touched here:
 * `settlement.service.reverseForOrder` already pro-rates a refund across the
 * order's SELLER_EARNING entries, already refuses to reverse twice, and
 * `settlement.subscribers` already calls it on ORDER_EVENTS.REFUNDED. The
 * admin-initiated refund reaches all of that correctly, and settlement.api
 * proves it.
 *
 * WHAT DID NOT REACH IT is a refund the GATEWAY tells us about — the customer
 * who charges back, or a refund issued in the provider's own dashboard.
 *
 *   razorpay.provider.parseWebhookEvent saw `payload.refund.entity` and
 *   reported `PROVIDER_OUTCOME.PAID`, discarding the refund entity entirely —
 *   its id, its amount, all of it. `handleWebhook` then handed PAID to
 *   `applyOutcome`, which re-reads the payment, finds it already terminal, and
 *   returns `{ changed: false }`. The event was filed as processed.
 *
 * Net effect: money left the business, and nothing in the financial records
 * knew. `payment.refundedAmount` stayed 0, no ORDER_EVENTS.REFUNDED was
 * emitted, no SELLER_REVERSAL was written, and the seller stayed credited for
 * a sale that had been given back.
 *
 * The fix teaches the webhook path to RECOGNISE a refund and record it through
 * the same code the admin refund uses, so one accounting path serves both.
 * No second ledger, and the reversal arithmetic is untouched.
 */

const BUYER = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const PAYMENTS = '/api/v1/customer/payments';
const ADDRESSES = '/api/v1/customer/addresses';
const WEBHOOK = '/api/v1/payments/webhook/mock';

/* -------------------------------------------------------------------------- *
 * Arranging a real, settled sale
 * -------------------------------------------------------------------------- */

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

async function wholesaleProduct(seller, { stock = 5000 } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, tierPrices: [] }),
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

/**
 * A delivered, paid, SETTLED order — seller earning and platform fee booked.
 * DELIVERED is what triggers settlement (settlement.subscribers.js).
 */
async function settledOrder({ quantity = 100, unitPrice = toMinor('92.00') } = {}) {
  const supplier = await approvedSellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller);

  const rfq = await authed(buyer.token)
    .post(`${BUYER}/rfqs`)
    .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity }] });

  const quotation = await authed(supplier.token)
    .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
    .send({
      lines: [{ productId: product.id, quantity, unitPrice }],
      terms: { deliveryDays: 14, paymentTerms: '30 days net' },
      submit: true,
    });

  const accepted = await authed(buyer.token)
    .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
    .send({ shippingAddressId: buyer.addressId });
  const orderId = accepted.body.data.orderId;

  const initiated = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  const paymentId = initiated.body.data.payment.paymentId;
  const payment = await Payment.findById(paymentId);

  await authed(buyer.token)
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

  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});
  const shipment = await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments`)
    .send({ idempotencyKey: `k-ship-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-R-1' });
  await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});
  await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

  return { supplier, buyer, orderId, paymentId, payment: await Payment.findById(paymentId) };
}

/* -------------------------------------------------------------------------- *
 * Reading the canonical records
 * -------------------------------------------------------------------------- */

const entriesOf = (orderId, type) => SettlementLedgerEntry.find({ order: orderId, type });

async function totalOf(orderId, type) {
  const rows = await entriesOf(orderId, type);
  return rows.reduce((sum, row) => sum + row.amount, 0);
}

/**
 * The seller's net position, from the balance cache.
 *
 * `SellerBalance` is a cache of the ledger, not the record — held, payable and
 * processing together are what the seller is owed. Summed rather than read
 * singly because a reversal moves money between those buckets, and the claim
 * being made is about the total.
 */
async function netBalanceOf(sellerId) {
  const balance = await SellerBalance.findOne({ seller: sellerId });
  if (!balance) return 0;
  return balance.held + balance.payable + balance.processing;
}

/** Post a signed webhook, exactly as the gateway would. */
async function postWebhook(event) {
  const raw = JSON.stringify(event);
  return api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
}

/** The gateway telling us a refund it processed — not a payment outcome. */
function refundEvent(payment, { amount, refundId, eventId }) {
  return {
    id: eventId,
    type: 'refund.processed',
    paymentId: payment.providerPaymentId,
    status: PROVIDER_OUTCOME.REFUNDED,
    refund: { providerRefundId: refundId, amount },
    amount,
    currency: payment.currency,
  };
}

/* ========================================================================== *
 * 1. The sale books what it should — the baseline the reversal acts on
 * ========================================================================== */

describe('a paid, delivered sale', () => {
  it('books the seller earning and the platform fee', async () => {
    const { supplier, orderId } = await settledOrder();

    const earning = await totalOf(orderId, 'SELLER_EARNING');
    const fee = await totalOf(orderId, 'PLATFORM_FEE');

    expect(earning).toBeGreaterThan(0);
    expect(fee).toBeGreaterThan(0);

    expect(await netBalanceOf(supplier.seller._id)).toBeGreaterThan(0);
  });
});

/* ========================================================================== *
 * 2. The defect, at the point it starts
 * ========================================================================== */

describe('the gateway’s own refund callback', () => {
  it('is parsed as a refund, carrying the refund’s id and amount', () => {
    // A Razorpay `refund.processed` payload, in its real shape.
    const parsed = razorpayProvider.parseWebhookEvent({
      body: {
        event: 'refund.processed',
        payload: {
          payment: { entity: { id: 'pay_ABC', order_id: 'order_ABC', status: 'refunded', amount: 920_000 } },
          refund: { entity: { id: 'rfnd_XYZ', amount: 920_000, payment_id: 'pay_ABC' } },
        },
      },
      headers: { 'x-razorpay-event-id': 'evt_1' },
    });

    // THE REGRESSION: this said PAID, and the refund entity was thrown away.
    expect(parsed.status).toBe(PROVIDER_OUTCOME.REFUNDED);
    expect(parsed.refund).toEqual({ providerRefundId: 'rfnd_XYZ', amount: 920_000, status: 'COMPLETED' });
    // The amount reported is the REFUND's, not the payment's — the two are only
    // equal for a full refund, and confusing them is how a partial refund
    // becomes a full one.
    expect(parsed.amount).toBe(920_000);
  });

  it('still reports an ordinary capture as PAID, untouched', () => {
    const parsed = razorpayProvider.parseWebhookEvent({
      body: {
        event: 'payment.captured',
        payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1', status: 'captured', amount: 500 } } },
      },
      headers: {},
    });

    expect(parsed.status).toBe(PROVIDER_OUTCOME.PAID);
    expect(parsed.refund ?? null).toBeNull();
  });
});

/* ========================================================================== *
 * 3. The accounting consequence — the whole point
 * ========================================================================== */

describe('a full refund arriving from the gateway', () => {
  it('reverses the seller earning and the platform fee', async () => {
    const { supplier, orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    const fee = await totalOf(orderId, 'PLATFORM_FEE');

    const posted = await postWebhook(
      refundEvent(payment, { amount: payment.amount, refundId: 'rfnd_full_1', eventId: 'evt_full_1' }),
    );
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);

    // The payment now says what is true.
    const settled = await Payment.findById(payment._id);
    expect(settled.refundedAmount).toBe(payment.amount);
    expect(settled.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect(settled.refunds).toHaveLength(1);
    expect(settled.refunds[0].providerRefundId).toBe('rfnd_full_1');
    expect(settled.refunds[0].status).toBe('COMPLETED');

    // THE REGRESSION: all of this stayed at zero.
    expect(await totalOf(orderId, 'SELLER_REVERSAL')).toBe(earned);
    expect(await totalOf(orderId, 'PLATFORM_FEE_REVERSAL')).toBe(fee);

    // And the seller is no longer owed for a sale that came back.
    expect(await netBalanceOf(supplier.seller._id)).toBe(0);

    const order = await Order.findById(orderId);
    expect(order.paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
  });

  it('reverses only the refunded share of a partial refund', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    const half = Math.floor(payment.amount / 2);

    await postWebhook(
      refundEvent(payment, { amount: half, refundId: 'rfnd_half_1', eventId: 'evt_half_1' }),
    );

    const settled = await Payment.findById(payment._id);
    expect(settled.refundedAmount).toBe(half);
    // A partially refunded payment is NOT refunded outright.
    expect(settled.status).toBe(PAYMENT_TXN_STATUS.PAID);

    const reversed = await totalOf(orderId, 'SELLER_REVERSAL');
    expect(reversed).toBeGreaterThan(0);
    expect(reversed).toBeLessThan(earned);
  });
});

/* ========================================================================== *
 * 4. Idempotency — the property that keeps money right under retries
 * ========================================================================== */

describe('replays and retries', () => {
  it('does not reverse twice when the same callback is delivered again', async () => {
    const { orderId, payment } = await settledOrder();

    const event = refundEvent(payment, {
      amount: payment.amount,
      refundId: 'rfnd_dupe_1',
      eventId: 'evt_dupe_1',
    });

    const first = await postWebhook(event);
    const second = await postWebhook(event);

    expect(first.status).toBe(200);
    // Accepted, so the gateway stops retrying — but nothing happened twice.
    expect(second.status).toBe(200);

    const settled = await Payment.findById(payment._id);
    expect(settled.refunds).toHaveLength(1);
    expect(settled.refundedAmount).toBe(payment.amount);

    const reversals = await entriesOf(orderId, 'SELLER_REVERSAL');
    const earned = await totalOf(orderId, 'SELLER_EARNING');
    expect(await totalOf(orderId, 'SELLER_REVERSAL')).toBe(earned);
    expect(reversals.length).toBeGreaterThan(0);
  });

  it('does not double-record when the gateway confirms a refund we issued', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');

    // An administrator refunds through our own endpoint first.
    const issued = await paymentService.refund({
      paymentId: payment._id,
      reason: 'Admin issued',
      idempotencyKey: 'admin-refund-0001',
    });
    expect(issued.refunded).toBe(true);

    const afterAdmin = await Payment.findById(payment._id);
    const providerRefundId = afterAdmin.refunds[0].providerRefundId;

    // The gateway then calls back about that SAME refund.
    await postWebhook(
      refundEvent(payment, {
        amount: payment.amount,
        refundId: providerRefundId,
        eventId: 'evt_echo_1',
      }),
    );

    const settled = await Payment.findById(payment._id);
    // One refund, not two — matched on the gateway's own refund id.
    expect(settled.refunds).toHaveLength(1);
    expect(settled.refundedAmount).toBe(payment.amount);
    expect(await totalOf(orderId, 'SELLER_REVERSAL')).toBe(earned);
  });

  it('files the callback as processed so the gateway stops retrying', async () => {
    const { payment } = await settledOrder();

    await postWebhook(
      refundEvent(payment, { amount: payment.amount, refundId: 'rfnd_filed_1', eventId: 'evt_filed_1' }),
    );

    const event = await PaymentEvent.findOne({ eventId: 'evt_filed_1' });
    expect(event).not.toBeNull();
    expect(event.processedAt).not.toBeNull();
  });
});

/* ========================================================================== *
 * 5. What must NOT move the financial records
 * ========================================================================== */

describe('a refund callback that is not trustworthy', () => {
  it('is refused without a valid signature, and nothing is written', async () => {
    const { orderId, payment } = await settledOrder();
    const earned = await totalOf(orderId, 'SELLER_EARNING');

    const raw = JSON.stringify(
      refundEvent(payment, { amount: payment.amount, refundId: 'rfnd_forged', eventId: 'evt_forged' }),
    );
    const forged = await api()
      .post(WEBHOOK)
      .set('Content-Type', 'application/json')
      .set('X-Mock-Signature', 'not-a-real-signature')
      .send(raw);

    expect(forged.status).toBe(401);

    const settled = await Payment.findById(payment._id);
    expect(settled.refundedAmount).toBe(0);
    expect(settled.refunds).toHaveLength(0);
    expect(await totalOf(orderId, 'SELLER_REVERSAL')).toBe(0);
    expect(await totalOf(orderId, 'SELLER_EARNING')).toBe(earned);
  });

  it('cannot refund more than was paid', async () => {
    const { orderId, payment } = await settledOrder();

    await postWebhook(
      refundEvent(payment, {
        amount: payment.amount * 2,
        refundId: 'rfnd_over_1',
        eventId: 'evt_over_1',
      }),
    );

    const settled = await Payment.findById(payment._id);
    expect(settled.refundedAmount).toBeLessThanOrEqual(payment.amount);

    const earned = await totalOf(orderId, 'SELLER_EARNING');
    expect(await totalOf(orderId, 'SELLER_REVERSAL')).toBeLessThanOrEqual(earned);
  });

  it('is ignored for a payment that was never paid', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);

    const rfq = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });
    const quotation = await authed(supplier.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('92.00') }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const initiated = await authed(buyer.token)
      .post(PAYMENTS)
      .send({ orderId: accepted.body.data.orderId, method: 'UPI' });
    const pending = await Payment.findById(initiated.body.data.payment.paymentId);
    expect(pending.status).not.toBe(PAYMENT_TXN_STATUS.PAID);

    await postWebhook(
      refundEvent(pending, { amount: pending.amount, refundId: 'rfnd_unpaid', eventId: 'evt_unpaid' }),
    );

    const settled = await Payment.findById(pending._id);
    expect(settled.refundedAmount).toBe(0);
    expect(settled.refunds).toHaveLength(0);
    expect(settled.status).not.toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });

  it('is accepted-but-ignored for a payment this system does not know', async () => {
    const unknown = await postWebhook({
      id: 'evt_unknown_1',
      type: 'refund.processed',
      paymentId: 'mock_pay_does_not_exist',
      status: PROVIDER_OUTCOME.REFUNDED,
      refund: { providerRefundId: 'rfnd_unknown', amount: 100 },
      amount: 100,
      currency: 'INR',
    });

    expect(unknown.status).toBe(200);
    expect(unknown.body.data?.reason ?? unknown.body.reason).toBe('UNKNOWN_PAYMENT');
  });
});

/* ========================================================================== *
 * 6. The untouched paths
 * ========================================================================== */

describe('nothing else changes', () => {
  it('an ordinary PAID webhook still settles the payment exactly as before', async () => {
    const supplier = await approvedSellerAccount();
    const buyer = await b2bBuyer();
    const product = await wholesaleProduct(supplier.seller);

    const rfq = await authed(buyer.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 50 }] });
    const quotation = await authed(supplier.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 50, unitPrice: toMinor('92.00') }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });
    const accepted = await authed(buyer.token)
      .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
      .send({ shippingAddressId: buyer.addressId });

    const initiated = await authed(buyer.token)
      .post(PAYMENTS)
      .send({ orderId: accepted.body.data.orderId, method: 'UPI' });
    const payment = await Payment.findById(initiated.body.data.payment.paymentId);

    const posted = await postWebhook({
      id: 'evt_plain_paid',
      type: 'payment.captured',
      paymentId: payment.providerPaymentId,
      status: PROVIDER_OUTCOME.PAID,
      reference: 'ref_plain',
      amount: payment.amount,
      currency: payment.currency,
    });

    expect(posted.status).toBe(200);
    const settled = await Payment.findById(payment._id);
    expect(settled.status).toBe(PAYMENT_TXN_STATUS.PAID);
    expect(settled.refundedAmount).toBe(0);
    expect(settled.refunds).toHaveLength(0);
  });

  it('a cash-on-delivery payment is still refused an online refund', async () => {
    const { payment } = await settledOrder();
    await Payment.updateOne({ _id: payment._id }, { $set: { method: 'COD' } });

    await expect(
      paymentService.refund({
        paymentId: payment._id,
        reason: 'should be refused',
        idempotencyKey: 'cod-refund-0001',
      }),
    ).rejects.toThrow(/cash-on-delivery/i);
  });
});
