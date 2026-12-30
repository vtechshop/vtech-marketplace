import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, addressInput } from '../helpers/factories.js';
import {
  ORDER_STATUS,
  PAYMENT_STATUS,
  PAYMENT_TXN_STATUS,
  LEDGER_DIRECTION,
  LEDGER_ENTRY_TYPE,
  PRODUCT_STATUS,
  CHANNELS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import Commission from '../../src/models/Commission.js';
import mongoose from 'mongoose';
import inventoryService from '../../src/services/inventory.service.js';
import settlementService from '../../src/services/settlement.service.js';
import fulfillmentService from '../../src/services/fulfillment.service.js';
import paymentService from '../../src/services/payment.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * ==========================================================================
 *  A COLLECTED COD ORDER CAN BE UNWOUND
 * ==========================================================================
 *
 * Two defects met on the same order, and together they meant a cash sale could
 * never be undone at all.
 *
 *   1. THE REFUND SEAM REFUSED IT. `fulfillment.refundOrder` found the COD
 *      payment PAID like any other and handed it to `paymentService.refund`,
 *      which refuses a COD payment outright — there is no gateway transfer to
 *      reverse. The 409 was swallowed by `cancelB2BOrder` and aborted
 *      `dispute.resolve` outright. The buyer's cash was never returned and
 *      nothing recorded that it was owed.
 *
 *   2. THE LEDGER NEVER UNWOUND IT. A COD order whose cash the SELLER collected
 *      is settled as a PLATFORM_FEE debit with NO SELLER_EARNING beside it —
 *      they already hold the proceeds. `reverseForOrder` looked for earnings
 *      alone and answered `NOT_SETTLED`, so the commission debit survived the
 *      sale being undone: the platform kept its fee on a cancelled order and
 *      the seller went on owing it.
 *
 *      (Product sales now carry no commission; the debit a seller-held COD sale
 *      leaves today is the seller-funded AFFILIATE_DEDUCTION, unwound the same way.)
 *
 * WHAT CASH MEANS HERE. Notes cannot be sent back down a wire, so a COD refund
 * is recorded in two steps: OWED (a PENDING refund, `refundedAmount` untouched)
 * and RETURNED (COMPLETED, `refundedAmount` moves, ORDER_EVENTS.REFUNDED
 * emitted). Nothing in the system claims the buyer has their money until
 * somebody holding it says they gave it back.
 */

const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/mock';
const vendorCollect = (id) => `/api/v1/vendor/b2b/orders/${id}/cod/collect`;
const adminCollect = (id) => `/api/v1/admin/orders/${id}/cod/collect`;
const vendorConfirmRefund = (id) => `/api/v1/vendor/b2b/orders/${id}/cod/refund/confirm`;
const adminConfirmRefund = (id) => `/api/v1/admin/orders/${id}/cod/refund/confirm`;

/* -------------------------------------------------------------------------- */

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

async function stockedProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('1000.00'), retailPrice: toMinor('800.00') }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 500, 'buckets.ALL.available': 500 } },
  );
  return product;
}

async function placedOrder(product) {
  const session = await registerAndLogin();
  const address = await authed(session.token).post(ADDRESSES).send(addressInput());
  await authed(session.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  const placed = await authed(session.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return { ...session, orderId: placed.body.data.order.id };
}

/**
 * A COD order, confirmed and delivered — ready for the cash to be recorded.
 *
 * It carries an affiliate commission (as `commission.ensureForOrder` writes
 * one when an attributed order is paid). There is no product commission, so
 * the seller-funded affiliate deduction is what a seller who keeps the cash
 * owes — and what these specs see booked and unwound.
 */
async function deliveredCodOrder(product) {
  const placed = await placedOrder(product);
  const confirmed = await authed(placed.token).post(`${ORDERS}/${placed.orderId}/cod`);
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
  await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.DELIVERED } });
  const order = await Order.findById(placed.orderId);
  await Commission.create({
    affiliate: new mongoose.Types.ObjectId(),
    referral: new mongoose.Types.ObjectId(),
    order: order._id,
    orderNumber: order.orderNumber,
    channel: order.channel,
    basisAmount: order.totals.subtotal,
    rateBasisPoints: 500,
    amount: Math.round(order.totals.subtotal * 0.05),
    currency: order.currency,
    status: 'PENDING',
  });
  return placed;
}

/** An online card order, paid through the real signed webhook, then delivered. */
async function deliveredOnlineOrder(product) {
  const placed = await placedOrder(product);
  const opened = await authed(placed.token)
    .post(PAYMENTS)
    .send({ orderId: placed.orderId, method: 'UPI', idempotencyKey: `on-${placed.orderId}` });
  const payment = await Payment.findById(opened.body.data.payment.paymentId);
  const raw = JSON.stringify({
    id: `evt_${placed.orderId}`,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: 'ref_online',
    amount: payment.amount,
    currency: payment.currency,
  });
  const hook = await api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
  expect(hook.status).toBe(200);
  await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.DELIVERED } });
  return placed;
}

const rowsOf = (orderId) => SettlementLedgerEntry.find({ order: orderId }).lean();
const typesOf = async (orderId) => (await rowsOf(orderId)).map((r) => r.type).sort();

/** The ledger's own definition of a seller's position: the signed sum. */
async function ledgerPosition(orderId) {
  const rows = await rowsOf(orderId);
  return rows.reduce((s, r) => s + (r.direction === LEDGER_DIRECTION.CREDIT ? r.amount : -r.amount), 0);
}

async function cachedBalance(sellerId) {
  const b = await SellerBalance.findOne({ seller: sellerId }).lean();
  return (b?.held ?? 0) + (b?.payable ?? 0);
}

const paymentOf = (orderId) => Payment.findOne({ order: orderId });

let admin;
let seller;
let product;

beforeEach(async () => {
  platformSettingsService.invalidate();
  admin = await adminAccount();
  seller = await sellerAccount();
  product = await stockedProduct(seller.seller);
  await authed(admin.token)
    .patch('/api/v1/admin/settings')
    .send({ cod: { enabled: true, maxOrderAmount: null } });
  platformSettingsService.invalidate();
});

/* ========================================================================== *
 * 1. Collection still records who holds the cash
 * ========================================================================== */

describe('collecting the cash', () => {
  it('records the seller as the holder, and books only the affiliate deduction owed', async () => {
    const buyer = await deliveredCodOrder(product);
    const collected = await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    expect(collected.status, JSON.stringify(collected.body)).toBe(200);

    const order = await Order.findById(buyer.orderId);
    expect(order.payment.cashHeldBy).toBe('SELLER');
    expect((await paymentOf(buyer.orderId)).status).toBe(PAYMENT_TXN_STATUS.PAID);

    // The seller already holds the proceeds, so only what they owe is written.
    expect(await typesOf(buyer.orderId)).toEqual([LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION]);
    expect(await ledgerPosition(buyer.orderId)).toBeLessThan(0);
  });

  it('records the platform as the holder, and settles like a card sale', async () => {
    const buyer = await deliveredCodOrder(product);
    const collected = await authed(admin.token).post(adminCollect(buyer.orderId)).send({});
    expect(collected.status).toBe(200);

    expect((await Order.findById(buyer.orderId)).payment.cashHeldBy).toBe('PLATFORM');
    expect(await typesOf(buyer.orderId)).toEqual([
      LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION,
      LEDGER_ENTRY_TYPE.SELLER_EARNING,
    ]);
  });
});

/* ========================================================================== *
 * 2. The refund seam takes the cash path
 * ========================================================================== */

describe('unwinding a collected COD sale', () => {
  it('records the cash as OWED rather than asking a gateway to send it', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    const order = await Order.findById(buyer.orderId);

    // THE REGRESSION: this threw 409 "cannot be refunded online".
    const result = await fulfillmentService.refundOrder(order, {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });

    expect(result.pending).toBe(true);
    expect(result.reason).toBe('COD_CASH_REFUND_PENDING');

    const payment = await paymentOf(buyer.orderId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refunds[0].status).toBe('PENDING');
    expect(payment.refunds[0].providerRefundId).toBeNull();
    expect(payment.refunds[0].amount).toBe(payment.amount);

    // NOT returned yet, and the records say so.
    expect(payment.refundedAmount).toBe(0);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PAID);
    const fresh = await Order.findById(buyer.orderId);
    expect(fresh.paymentStatus).not.toBe(PAYMENT_STATUS.REFUNDED);
    expect(fresh.refundRequestedAt).not.toBeNull();
  });

  it('never reaches the payment gateway for cash', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    const payment = await paymentOf(buyer.orderId);

    // The provider registry has no `cod` member; a gateway call would throw.
    const result = await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });
    expect(result.pending).toBe(true);

    const after = await paymentOf(buyer.orderId);
    expect(after.provider).toBe(payment.provider);
    // No gateway refund id was invented for money no gateway moved.
    expect(after.refunds.every((entry) => entry.providerRefundId === null)).toBe(true);
  });

  it('completes only when somebody states the cash went back', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });

    const confirmed = await authed(seller.token).post(vendorConfirmRefund(buyer.orderId)).send({});
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);

    const payment = await paymentOf(buyer.orderId);
    expect(payment.refunds[0].status).toBe('COMPLETED');
    expect(payment.refunds[0].completedAt).not.toBeNull();
    expect(payment.refundedAmount).toBe(payment.amount);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
    expect((await Order.findById(buyer.orderId)).paymentStatus).toBe(PAYMENT_STATUS.REFUNDED);
  });
});

/* ========================================================================== *
 * 3. The ledger unwinds — the part that never happened at all
 * ========================================================================== */

describe('the settlement reversal', () => {
  it('gives back the affiliate deduction on a seller-held COD sale', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});

    const owed = await ledgerPosition(buyer.orderId);
    expect(owed).toBeLessThan(0); // the seller owes the affiliate deduction

    // THE REGRESSION: this answered NOT_SETTLED and wrote nothing.
    const reversal = await settlementService.reverseForOrder(buyer.orderId, {
      full: true,
      reason: 'Order cancelled',
    });

    expect(reversal.changed).toBe(true);
    expect(await typesOf(buyer.orderId)).toEqual([
      LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION,
      LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL,
    ]);
    // Nothing is owed on a sale that was undone.
    expect(await ledgerPosition(buyer.orderId)).toBe(0);
    expect(await cachedBalance(seller.seller._id)).toBe(0);
  });

  it('reverses a platform-held COD sale on both sides', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(admin.token).post(adminCollect(buyer.orderId)).send({});

    const reversal = await settlementService.reverseForOrder(buyer.orderId, {
      full: true,
      reason: 'Order cancelled',
    });

    expect(reversal.changed).toBe(true);
    expect(await typesOf(buyer.orderId)).toEqual([
      LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION,
      LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL,
      LEDGER_ENTRY_TYPE.SELLER_EARNING,
      LEDGER_ENTRY_TYPE.SELLER_REVERSAL,
    ]);
    expect(await ledgerPosition(buyer.orderId)).toBe(0);
    expect(await cachedBalance(seller.seller._id)).toBe(0);
  });

  it('mutates no historical row — a reversal is a new compensating entry', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    const before = await rowsOf(buyer.orderId);
    const feeRow = before.find((r) => r.type === LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION);

    await settlementService.reverseForOrder(buyer.orderId, { full: true, reason: 'Order cancelled' });

    const after = await rowsOf(buyer.orderId);
    const sameFeeRow = after.find((r) => String(r._id) === String(feeRow._id));
    expect(sameFeeRow.amount).toBe(feeRow.amount);
    expect(sameFeeRow.direction).toBe(feeRow.direction);

    const credit = after.find((r) => r.type === LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL);
    expect(credit.direction).toBe(LEDGER_DIRECTION.CREDIT);
    expect(String(credit.reverses)).toBe(String(feeRow._id));
  });
});

/* ========================================================================== *
 * 4. Idempotency — cash must never be reversed twice
 * ========================================================================== */

describe('doing it twice', () => {
  it('records one debt however many times the refund is requested', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});

    for (let attempt = 0; attempt < 3; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
        reason: 'Order cancelled',
        keySuffix: 'cancel',
      });
    }

    const payment = await paymentOf(buyer.orderId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(0);
  });

  it('reverses the ledger exactly once however many times it is asked', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});

    await settlementService.reverseForOrder(buyer.orderId, { full: true, reason: 'once' });
    await settlementService.reverseForOrder(buyer.orderId, { full: true, reason: 'twice' });
    await settlementService.reverseForOrder(buyer.orderId, { full: true, reason: 'thrice' });

    const reversals = (await rowsOf(buyer.orderId)).filter(
      (r) => r.type === LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL,
    );
    expect(reversals).toHaveLength(1);
    expect(await ledgerPosition(buyer.orderId)).toBe(0);
    expect(await cachedBalance(seller.seller._id)).toBe(0);
  });

  it('confirms the returned cash once, and refuses a second confirmation', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });

    const first = await authed(seller.token).post(vendorConfirmRefund(buyer.orderId)).send({});
    expect(first.status).toBe(200);
    const second = await authed(seller.token).post(vendorConfirmRefund(buyer.orderId)).send({});
    expect(second.status).toBe(409);

    const payment = await paymentOf(buyer.orderId);
    expect(payment.refunds).toHaveLength(1);
    expect(payment.refundedAmount).toBe(payment.amount);
  });

  it('does not reverse again when the completed refund raises its own event', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});

    // Cancellation reverses first...
    await settlementService.reverseForOrder(buyer.orderId, { full: true, reason: 'Order cancelled' });
    await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });
    // ...then the cash goes back, which emits ORDER_EVENTS.REFUNDED.
    await authed(seller.token).post(vendorConfirmRefund(buyer.orderId)).send({});

    const reversals = (await rowsOf(buyer.orderId)).filter(
      (r) => r.type === LEDGER_ENTRY_TYPE.AFFILIATE_DEDUCTION_REVERSAL,
    );
    expect(reversals).toHaveLength(1);
    expect(await ledgerPosition(buyer.orderId)).toBe(0);
  });
});

/* ========================================================================== *
 * 5. What must be refused
 * ========================================================================== */

describe('what cannot be refunded as cash', () => {
  it('will not owe back cash that was never collected', async () => {
    const buyer = await deliveredCodOrder(product);
    const payment = await paymentOf(buyer.orderId);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.PENDING);

    const result = await paymentService.recordCashRefundDue({
      paymentId: payment._id,
      reason: 'nothing to give back',
      idempotencyKey: 'cod-uncollected-1',
    });

    expect(result.pending).toBe(false);
    expect(result.reason).toBe('CASH_NOT_COLLECTED');
    expect((await paymentOf(buyer.orderId)).refunds).toHaveLength(0);
  });

  it('refuses to owe back more than was collected', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    const payment = await paymentOf(buyer.orderId);

    await expect(
      paymentService.recordCashRefundDue({
        paymentId: payment._id,
        amount: payment.amount * 2,
        reason: 'too much',
        idempotencyKey: 'cod-over-0001',
      }),
    ).rejects.toThrow(/cannot exceed/i);

    expect((await paymentOf(buyer.orderId)).refunds).toHaveLength(0);
  });

  it('refuses a seller who is not holding the cash', async () => {
    const buyer = await deliveredCodOrder(product);
    // The PLATFORM collected it.
    await authed(admin.token).post(adminCollect(buyer.orderId)).send({});
    await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });

    const refused = await authed(seller.token).post(vendorConfirmRefund(buyer.orderId)).send({});
    expect(refused.status).toBe(409);
    expect((await paymentOf(buyer.orderId)).refundedAmount).toBe(0);

    // The platform can, because the platform has the money.
    const allowed = await authed(admin.token).post(adminConfirmRefund(buyer.orderId)).send({});
    expect(allowed.status).toBe(200);
    const payment = await paymentOf(buyer.orderId);
    expect(payment.refundedAmount).toBe(payment.amount);
  });

  it('refuses another seller’s order outright', async () => {
    const stranger = await sellerAccount();
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    await fulfillmentService.refundOrder(await Order.findById(buyer.orderId), {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });

    const refused = await authed(stranger.token).post(vendorConfirmRefund(buyer.orderId)).send({});
    expect(refused.status).toBe(404);
    expect((await paymentOf(buyer.orderId)).refundedAmount).toBe(0);
  });

  it('refuses a signed-out caller', async () => {
    const buyer = await deliveredCodOrder(product);
    expect((await api().post(vendorConfirmRefund(buyer.orderId)).send({})).status).toBe(401);
  });
});

/* ========================================================================== *
 * 6. Everything that must not have changed
 * ========================================================================== */

describe('the online path is untouched', () => {
  it('still refunds a card order through the gateway, with a gateway refund id', async () => {
    const buyer = await deliveredOnlineOrder(product);
    const order = await Order.findById(buyer.orderId);

    const result = await fulfillmentService.refundOrder(order, {
      reason: 'Order cancelled',
      keySuffix: 'cancel',
    });

    expect(result.refunded).toBe(true);
    const payment = await paymentOf(buyer.orderId);
    // Completed immediately — the gateway moved the money, not a person.
    expect(payment.refunds[0].status).toBe('COMPLETED');
    expect(payment.refunds[0].providerRefundId).toBeTruthy();
    expect(payment.refundedAmount).toBe(payment.amount);
    expect(payment.status).toBe(PAYMENT_TXN_STATUS.REFUNDED);
  });

  it('still reverses a card order’s settlement to zero', async () => {
    const buyer = await deliveredOnlineOrder(product);
    await settlementService.reverseForOrder(buyer.orderId, { full: true, reason: 'cancelled' });
    expect(await ledgerPosition(buyer.orderId)).toBe(0);
  });

  it('still refuses an online refund against a cash payment', async () => {
    const buyer = await deliveredCodOrder(product);
    await authed(seller.token).post(vendorCollect(buyer.orderId)).send({});
    const payment = await paymentOf(buyer.orderId);

    await expect(
      paymentService.refund({
        paymentId: payment._id,
        reason: 'wrong door',
        idempotencyKey: 'cod-online-0001',
      }),
    ).rejects.toThrow(/cash-on-delivery/i);
  });

  it('still has nothing to reverse on an order that never settled', async () => {
    const buyer = await deliveredCodOrder(product);
    const reversal = await settlementService.reverseForOrder(buyer.orderId, {
      full: true,
      reason: 'never settled',
    });
    expect(reversal.changed).toBe(false);
    expect(reversal.reason).toBe('NOT_SETTLED');
  });
});
