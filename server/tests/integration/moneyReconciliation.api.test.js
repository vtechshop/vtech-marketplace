import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { authed, api, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  ORDER_STATUS,
  COMMISSION_STATUS,
  LEDGER_STATE,
  REFERRAL_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor, applyRate } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import Referral from '../../src/models/Referral.js';
import Commission from '../../src/models/Commission.js';
import AuditLog from '../../src/models/AuditLog.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import fulfillmentService from '../../src/services/fulfillment.service.js';
import commissionService from '../../src/services/commission.service.js';
import settlementService from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import {
  registerAffiliateSubscribers,
  __unregisterAffiliateSubscribers,
} from '../../src/services/affiliate.subscribers.js';
import {
  registerSettlementSubscribers,
  __unregisterSettlementSubscribers,
} from '../../src/services/settlement.subscribers.js';
import {
  runMoneyReconciliation,
  reconcileOrder,
  __resetPosition,
} from '../../src/maintenance/moneyReconciliation.js';

/**
 * ==========================================================================
 *  MONEY THAT A LOST EVENT SHOULD HAVE MOVED
 * ==========================================================================
 *
 * Commission and settlement are written by in-process subscribers, after the
 * order's own transaction commits. If the process stops in between, or a
 * handler throws, the order is paid / delivered / refunded and the money that
 * follows from it is simply absent — and nothing came back for it.
 *
 * Every test here makes that happen for real: the order goes through the real
 * endpoints with the relevant subscriber DETACHED, which is exactly the state a
 * crash leaves. Then the sweep runs, and the result is compared with what the
 * same order produces when nothing was lost.
 *
 * The sweep has no money rule of its own, so the expected figures below are
 * the services' own: the same rate, the same rounding, the same caps.
 */

const AFFILIATE = '/api/v1/affiliate';
const ADMIN = '/api/v1/admin';
const BUYER = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

const FEE_BP = 1000; // 10% — the stored setting, which no longer decides anything
/** What a product sale is actually charged: nothing (platformSettings.feeBasisPointsForChannel). */
const PRODUCT_FEE_BP = 0;

/* ========================================================================== *
 * Fixtures
 * ========================================================================== */

async function setTerms({ sellerHoldDays = 0 } = {}) {
  const settings = await PlatformSetting.current();
  settings.settlement.platformFeeBasisPoints = FEE_BP;
  settings.settlement.sellerHoldDays = sellerHoldDays;
  settings.settlement.minimumPayoutAmount = 0;
  await settings.save();
  platformSettingsService.invalidate();
}

/** What a crash between the commit and the emit leaves: nobody listening. */
const lose = {
  commission: () => __unregisterAffiliateSubscribers(),
  settlement: () => __unregisterSettlementSubscribers(),
  both: () => {
    __unregisterAffiliateSubscribers();
    __unregisterSettlementSubscribers();
  },
};
const listenAgain = () => {
  registerAffiliateSubscribers();
  registerSettlementSubscribers();
};

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
  await setTerms();
  __resetPosition();
  listenAgain();
});

afterEach(() => {
  vi.restoreAllMocks();
  listenAgain();
});

async function adminAccount() {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}

async function supplierAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function buyerAccount() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** A buyer an active affiliate referred — so their orders earn a commission. */
async function referredBuyer() {
  const admin = await adminAccount();
  const promoter = await applyAsAffiliate({ displayName: 'Test Promoter', website: 'https://example.test' });
  const { affiliateId } = promoter;

  await authed(admin.token).post(`${ADMIN}/affiliates/${affiliateId}/review`).send({ decision: 'ACTIVATE' });
  await authed(admin.token)
    .patch(`${ADMIN}/affiliates/${affiliateId}/configuration`)
    .send({ eligibleChannels: ['B2C', 'B2B'] });

  const profile = await authed(promoter.token).get(`${AFFILIATE}/me`);
  const buyer = await buyerAccount();
  const attributed = await authed(buyer.token)
    .post(`${AFFILIATE}/attribute`)
    .send({ code: profile.body.data.affiliate.referralCode });
  if (attributed.status >= 400) throw new Error(`attribution fixture failed: ${attributed.status}`);

  return { buyer, affiliateId, admin };
}

/**
 * A wholesale order taken as far as `upTo`, through the real endpoints.
 * `before` runs just ahead of the named stage — the place to detach a
 * subscriber so that stage's event goes unheard.
 */
async function order({ upTo = 'delivered', buyer: existing = null, before = {} } = {}) {
  const supplier = await supplierAccount();
  const buyer = existing ?? (await buyerAccount());

  const product = await makeProduct({
    seller: supplier.seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, taxRateBasisPoints: 1800, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne({ _id: inventory._id }, { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } });

  const rfq = await authed(buyer.token).post(`${BUYER}/rfqs`).send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });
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
  const orderId = accepted.body.data.orderId;
  if (!orderId) throw new Error(`order fixture failed: ${JSON.stringify(accepted.body)}`);

  await before.paid?.();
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

  const context = { supplier, buyer, orderId, paymentId, amount: payment.amount };
  if (upTo === 'paid') return context;

  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});
  const shipment = await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments`)
    .send({ idempotencyKey: `recon-ship-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-R-1' });
  await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});

  await before.delivered?.();
  await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

  const placed = await Order.findById(orderId);
  if (placed.status !== ORDER_STATUS.DELIVERED) throw new Error(`order fixture stopped at ${placed.status}`);
  const gross = placed.items.reduce((sum, item) => sum + item.lineSubtotal, 0);
  return { ...context, gross };
}

const refund = (admin, paymentId, amount, key) =>
  authed(admin.token)
    .post(`${ADMIN}/payments/${paymentId}/refund`)
    .send({ ...(amount !== undefined && { amount }), reason: 'test refund', idempotencyKey: key });

/** Everything the sweep may write, for one order — to compare before and after. */
async function moneyFor(orderId) {
  const [commission, entries] = await Promise.all([
    Commission.findOne({ order: orderId }).lean(),
    SettlementLedgerEntry.find({ order: orderId }).sort({ referenceKey: 1 }).lean(),
  ]);
  return {
    commission: commission && {
      status: commission.status,
      amount: commission.amount,
      reversedAmount: commission.reversedAmount,
      reversals: commission.reversals.length,
    },
    ledger: entries.map((entry) => `${entry.type}:${String(entry.seller)}:${entry.direction}:${entry.amount}:${entry.state}`),
  };
}

async function expectNoDrift(sellerId) {
  const drift = await settlementService.findBalanceDrift({ limit: 200 });
  expect(drift.filter((row) => row.sellerId === String(sellerId)), 'balance drifted from the ledger').toHaveLength(0);
}

const sweep = (options = {}) => runMoneyReconciliation({ limit: 500, after: null, ...options });

/* ========================================================================== *
 * 1 · A lost `order.paid`
 * ========================================================================== */

describe('an order that was paid while nobody was listening', () => {
  it('has no commission — and the sweep creates exactly one', async () => {
    const { buyer } = await referredBuyer();
    const { orderId } = await order({ upTo: 'paid', buyer, before: { paid: lose.commission } });
    expect(await Commission.countDocuments({ order: orderId })).toBe(0);

    const result = await sweep();

    expect(result.repairs['commission.created']).toBe(1);
    const commissions = await Commission.find({ order: orderId });
    expect(commissions).toHaveLength(1);
    expect(commissions[0].status).toBe(COMMISSION_STATUS.PENDING);
    // The referral converted, as it does when the event is heard.
    expect((await Referral.findOne({ convertedOrder: orderId })).status).toBe(REFERRAL_STATUS.CONVERTED);
  });

  it('is the commission the event would have written', async () => {
    const lost = await referredBuyer();
    const heard = await referredBuyer();
    const a = await order({ upTo: 'paid', buyer: lost.buyer, before: { paid: lose.commission } });
    listenAgain();
    const b = await order({ upTo: 'paid', buyer: heard.buyer });

    await sweep();

    const [repaired, original] = await Promise.all([moneyFor(a.orderId), moneyFor(b.orderId)]);
    expect(repaired.commission).toEqual(original.commission);
  });

  it('an order nobody referred is left with no commission', async () => {
    const { orderId } = await order({ upTo: 'paid', before: { paid: lose.commission } });

    const result = await sweep();

    expect(await Commission.countDocuments({ order: orderId })).toBe(0);
    expect(result.repairs['commission.created']).toBeUndefined();
    expect(result.unrepaired).toBe(0);
  });

  /**
   * LOCKED AT PAYMENT. The commission was decided when the payment opened, so
   * a referral retired afterwards does not take it away: the sweep writes the
   * commission the lost event would have written.
   */
  it('a referral that lapsed after the payment opened still earns the locked commission', async () => {
    const { buyer } = await referredBuyer();
    const { orderId, paymentId } = await order({ upTo: 'paid', buyer, before: { paid: lose.commission } });
    await Referral.updateOne({ customer: buyer.user.id }, { $set: { status: REFERRAL_STATUS.EXPIRED } });

    const result = await sweep();

    const payment = await Payment.findById(paymentId);
    expect(payment.affiliateCommission?.amount).toBeGreaterThan(0);
    const commission = await Commission.findOne({ order: orderId });
    expect(commission?.amount).toBe(payment.affiliateCommission.amount);
    expect(result.repairs['commission.created']).toBe(1);
    expect(result.unrepaired).toBe(0);
  });

  /** A payment opened before the lock existed keeps the old rule: reported, not repaired. */
  it('a lapsed referral on an unlocked (older) payment is not overridden: reported, not repaired', async () => {
    const { buyer } = await referredBuyer();
    const { orderId, paymentId } = await order({ upTo: 'paid', buyer, before: { paid: lose.commission } });
    await Payment.updateOne({ _id: paymentId }, { $set: { affiliateCommission: null, affiliateLockedAt: null } });
    await Referral.updateOne({ customer: buyer.user.id }, { $set: { status: REFERRAL_STATUS.EXPIRED } });

    const result = await sweep();

    expect(await Commission.countDocuments({ order: orderId })).toBe(0);
    expect(result.unrepaired).toBe(1);
    expect(result.unrepairedOrders).toEqual([{ orderId: String(orderId), reasons: ['commission.referral_lapsed'] }]);
    expect(result.failed).toBe(0);
  });
});

/* ========================================================================== *
 * 2, 4 · A lost `order.delivered`
 * ========================================================================== */

describe('an order that was delivered while nobody was listening', () => {
  it('has no settlement — and the sweep records the earning and the fee', async () => {
    const { orderId, supplier, gross } = await order({ before: { delivered: lose.settlement } });
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);

    const result = await sweep();

    expect(result.repairs['settlement.recorded']).toBe(1);
    const fee = applyRate(gross, PRODUCT_FEE_BP);
    const earning = await SettlementLedgerEntry.findOne({ order: orderId, type: 'SELLER_EARNING' });
    const platformFee = await SettlementLedgerEntry.findOne({ order: orderId, type: 'PLATFORM_FEE' });
    expect(earning.amount).toBe(gross);
    expect(earning.direction).toBe('CREDIT');
    // No commission on a product sale.
    expect(platformFee).toBeNull();
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(gross - fee);
    await expectNoDrift(supplier.seller._id);
  });

  it('is the settlement the event would have written', async () => {
    const a = await order({ before: { delivered: lose.settlement } });
    listenAgain();
    const b = await order();

    await sweep();

    const strip = (money) => money.ledger.map((row) => row.split(':').filter((_, index) => index !== 1).join(':'));
    expect(strip(await moneyFor(a.orderId))).toEqual(strip(await moneyFor(b.orderId)));
  });

  it('a PENDING commission is approved', async () => {
    const { buyer } = await referredBuyer();
    const { orderId } = await order({ buyer, before: { delivered: lose.commission } });
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.PENDING);

    const result = await sweep();

    expect(result.repairs['commission.approved']).toBe(1);
    const after = await Commission.findOne({ order: orderId });
    expect(after.status).toBe(COMMISSION_STATUS.APPROVED);
    expect(after.approvedAt).toBeInstanceOf(Date);
  });

  it('with every event lost, one pass creates, approves and settles', async () => {
    const { buyer } = await referredBuyer();
    const { orderId, supplier, gross } = await order({ buyer, before: { paid: lose.both } });

    const result = await sweep();

    expect(result.repaired).toBe(1);
    expect(result.repairs).toMatchObject({ 'commission.created': 1, 'commission.approved': 1, 'settlement.recorded': 1 });
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.APPROVED);
    // No product commission; the seller funds the affiliate's.
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(gross - (await Commission.findOne({ order: orderId })).amount);
  });

  it('an order that has moved past DELIVERED is not forced: reported, not repaired', async () => {
    const { orderId } = await order({ before: { delivered: lose.settlement } });
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.COMPLETED } });

    const result = await sweep();

    // Settlement accepts DELIVERED only. That rule is its own, and stands.
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);
    expect(result.unrepairedOrders).toEqual([{ orderId: String(orderId), reasons: ['settlement.past_delivery'] }]);
  });

  it('an order past DELIVERED that DID settle is not reported', async () => {
    const { orderId } = await order();
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.COMPLETED } });

    const result = await sweep();

    expect(result.unrepaired).toBe(0);
    expect(result.skipped).toBe(1);
  });
});

/* ========================================================================== *
 * 3, 13 · More than one seller
 * ========================================================================== */

describe('an order with two sellers', () => {
  /** A delivered order with a second seller's line on it, and nothing settled. */
  async function twoSellerOrder() {
    const context = await order({ before: { delivered: lose.settlement } });
    const second = await supplierAccount();
    const placed = await Order.findById(context.orderId).lean();
    const line = { ...placed.items[0], _id: new mongoose.Types.ObjectId(), seller: second.seller._id };
    await Order.updateOne(
      { _id: context.orderId },
      { $push: { items: line, sellers: second.seller._id } },
    );
    return { ...context, second, lineSubtotal: placed.items[0].lineSubtotal };
  }

  it('settles the seller who was missed, and writes nothing more for the one who was not', async () => {
    const { orderId, supplier, second, lineSubtotal } = await twoSellerOrder();

    // The first seller's half was written before the process stopped.
    const realCreate = SettlementLedgerEntry.create.bind(SettlementLedgerEntry);
    vi.spyOn(SettlementLedgerEntry, 'create').mockImplementation((documents, options) => {
      if (String(documents[0].seller) === String(second.seller._id)) throw new Error('process stopped here');
      return realCreate(documents, options);
    });
    await expect(settlementService.recordEarningsForOrder(orderId)).rejects.toThrow('process stopped here');
    vi.restoreAllMocks();

    const firstBefore = await SettlementLedgerEntry.find({ order: orderId, seller: supplier.seller._id }).lean();
    expect(firstBefore).toHaveLength(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, seller: second.seller._id })).toBe(0);

    const result = await sweep();

    expect(result.repairs['settlement.recorded']).toBe(1);
    const firstAfter = await SettlementLedgerEntry.find({ order: orderId, seller: supplier.seller._id }).lean();
    expect(firstAfter.map((entry) => String(entry._id)).sort()).toEqual(firstBefore.map((entry) => String(entry._id)).sort());
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, seller: second.seller._id })).toBe(1);

    const net = lineSubtotal - applyRate(lineSubtotal, PRODUCT_FEE_BP);
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(net);
    expect((await SellerBalance.findOne({ seller: second.seller._id })).payable).toBe(net);
    await expectNoDrift(supplier.seller._id);
    await expectNoDrift(second.seller._id);
  });

  it('one seller failing does not leave the other unpaid — and is said, then repaired next time', async () => {
    const { orderId, supplier, second } = await twoSellerOrder();

    // The FIRST seller's write fails this time; the second must still be written.
    const sellers = (await Order.findById(orderId).lean()).items.map((item) => String(item.seller));
    const failing = sellers[0];
    const other = failing === String(supplier.seller._id) ? second.seller._id : supplier.seller._id;
    const realCreate = SettlementLedgerEntry.create.bind(SettlementLedgerEntry);
    vi.spyOn(SettlementLedgerEntry, 'create').mockImplementation((documents, options) => {
      if (String(documents[0].seller) === failing) throw new Error('write refused');
      return realCreate(documents, options);
    });

    const first = await sweep();

    expect(first.failed).toBe(1);
    expect(first.failedOrders).toEqual([{ orderId: String(orderId), steps: ['settlement.earnings'] }]);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, seller: other })).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, seller: failing })).toBe(0);

    vi.restoreAllMocks();
    const second_ = await sweep();

    expect(second_.failed).toBe(0);
    expect(second_.repairs['settlement.recorded']).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, seller: failing })).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, seller: other })).toBe(1);
  });

  it('one order failing does not stop the next order being repaired', async () => {
    const broken = await order({ before: { delivered: lose.settlement } });
    const fine = await order({ before: { delivered: lose.settlement } });

    // The commission lookup fails for one order only. (The services are frozen
    // objects, so the failure is injected where they read, not on them.)
    const realFindOne = Commission.findOne.bind(Commission);
    vi.spyOn(Commission, 'findOne').mockImplementation((query, ...rest) => {
      if (String(query?.order) === String(broken.orderId)) throw new Error('commission lookup failed');
      return realFindOne(query, ...rest);
    });

    const result = await sweep();

    expect(result.examined).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.failedOrders).toHaveLength(1);
    expect(result.failedOrders[0].orderId).toBe(String(broken.orderId));
    expect(result.failedOrders[0].steps).toContain('commission.approve');
    /**
     * Settlement reads the commission too (the seller funds the affiliate's
     * share), so an order whose commission cannot be read is not settled on a
     * guess: its settlement waits for the next run. The next ORDER is not held up.
     */
    expect(result.failedOrders[0].steps).toContain('settlement.earnings');
    expect(await SettlementLedgerEntry.countDocuments({ order: broken.orderId })).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: fine.orderId })).toBe(1);

    vi.restoreAllMocks();
    await sweep();
    expect(await SettlementLedgerEntry.countDocuments({ order: broken.orderId })).toBe(1);
  });
});

/* ========================================================================== *
 * 5, 6, 7 · A lost cancellation or refund
 * ========================================================================== */

describe('an order cancelled or refunded while nobody was listening', () => {
  it('CANCELLED: the commission is reversed in full', async () => {
    const { buyer } = await referredBuyer();
    const { orderId, supplier } = await order({ upTo: 'paid', buyer });
    const before = await Commission.findOne({ order: orderId });
    expect(before.status).toBe(COMMISSION_STATUS.PENDING);

    lose.both();
    const cancelled = await fulfillmentService.cancelB2BOrder(orderId, { sellerId: supplier.seller._id, reason: 'Out of stock' });
    expect(cancelled.changed).toBe(true);
    expect((await Commission.findOne({ order: orderId })).reversedAmount).toBe(0);

    const result = await sweep();

    expect(result.repairs['commission.reversed']).toBe(1);
    const after = await Commission.findOne({ order: orderId });
    expect(after.status).toBe(COMMISSION_STATUS.REVERSED);
    expect(after.reversedAmount).toBe(before.amount);
    expect(after.netAmount).toBe(0);
  });

  it('CANCELLED with no commission yet: none is created only to be reversed', async () => {
    const { buyer } = await referredBuyer();
    const { orderId, supplier } = await order({ upTo: 'paid', buyer, before: { paid: lose.both } });
    await fulfillmentService.cancelB2BOrder(orderId, { sellerId: supplier.seller._id, reason: 'Out of stock' });

    await sweep();

    expect(await Commission.countDocuments({ order: orderId })).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);
  });

  it('REFUNDED in part: the commission gives back the same proportion, once', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId, amount } = await order({ buyer });
    const before = await Commission.findOne({ order: orderId });

    lose.both();
    expect((await refund(admin, paymentId, Math.floor(amount / 2), 'recon-half-commission')).status).toBeLessThan(300);
    expect((await Commission.findOne({ order: orderId })).reversedAmount).toBe(0);

    const result = await sweep();

    expect(result.repairs['commission.reversed']).toBe(1);
    const after = await Commission.findOne({ order: orderId });
    const payment = await Payment.findById(paymentId);
    const placed = await Order.findById(orderId);
    const fractionBp = Math.min(10_000, Math.round((payment.refundedAmount * 10_000) / placed.totals.grandTotal));
    expect(after.reversedAmount).toBe(applyRate(before.amount, fractionBp));
    expect(after.reversedAmount).toBeLessThan(before.amount);
    expect(after.reversals).toHaveLength(1);
  });

  it('REFUNDED in part, twice, both unheard: the reversal is cumulative and capped', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId, amount } = await order({ buyer });
    const before = await Commission.findOne({ order: orderId });
    const quarter = Math.floor(amount / 4);

    lose.both();
    await refund(admin, paymentId, quarter, 'recon-quarter-1');
    await sweep();
    const afterFirst = (await Commission.findOne({ order: orderId })).reversedAmount;

    await refund(admin, paymentId, amount - quarter, 'recon-the-rest');
    await sweep();

    const after = await Commission.findOne({ order: orderId });
    expect(afterFirst).toBeGreaterThan(0);
    expect(afterFirst).toBeLessThan(before.amount);
    expect(after.reversedAmount).toBe(before.amount);
    expect(after.status).toBe(COMMISSION_STATUS.REVERSED);
  });

  it('REFUNDED in part: the settlement gives back the same proportion', async () => {
    const admin = await adminAccount();
    const { orderId, paymentId, amount, supplier, gross } = await order();
    const net = gross - applyRate(gross, PRODUCT_FEE_BP);
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(net);

    lose.both();
    await refund(admin, paymentId, Math.floor(amount / 2), 'recon-half-settlement');
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_REVERSAL' })).toBe(0);

    const result = await sweep();

    expect(result.repairs['settlement.reversed']).toBe(1);
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBeGreaterThan(net * 0.45);
    expect(balance.payable).toBeLessThan(net * 0.55);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_REVERSAL' })).toBe(1);
    await expectNoDrift(supplier.seller._id);
  });

  it('REFUNDED in full: the settlement goes to zero and no further', async () => {
    const admin = await adminAccount();
    const { orderId, paymentId, supplier, gross } = await order();

    lose.both();
    await refund(admin, paymentId, undefined, 'recon-full-settlement');
    await sweep();
    await sweep();
    await sweep();

    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(0);
    const reversed = await SettlementLedgerEntry.find({ order: orderId, type: 'SELLER_REVERSAL' });
    expect(reversed.reduce((sum, entry) => sum + entry.amount, 0)).toBe(gross);
    await expectNoDrift(supplier.seller._id);
  });

  it('delivery AND refund both unheard: earnings first, then the reversal — the right net', async () => {
    const admin = await adminAccount();
    const lost = await order({ before: { delivered: lose.both } });
    await refund(admin, lost.paymentId, Math.floor(lost.amount / 2), 'recon-order-lost');

    listenAgain();
    const heard = await order();
    await refund(admin, heard.paymentId, Math.floor(heard.amount / 2), 'recon-order-heard');

    const result = await sweep();

    expect(result.repairs).toMatchObject({ 'settlement.recorded': 1, 'settlement.reversed': 1 });
    const [a, b] = await Promise.all([
      SellerBalance.findOne({ seller: lost.supplier.seller._id }),
      SellerBalance.findOne({ seller: heard.supplier.seller._id }),
    ]);
    expect(a.payable).toBe(b.payable);
    await expectNoDrift(lost.supplier.seller._id);
  });
});

/* ========================================================================== *
 * 8, 9, 12 · Running it again
 * ========================================================================== */

describe('running the sweep more than once', () => {
  it('a second run writes nothing', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId, amount, supplier } = await order({ buyer, before: { paid: lose.both } });
    await refund(admin, paymentId, Math.floor(amount / 2), 'recon-twice');

    const first = await sweep();
    const afterFirst = await moneyFor(orderId);
    const balanceAfterFirst = (await SellerBalance.findOne({ seller: supplier.seller._id })).toObject();

    const second = await sweep();

    expect(first.repaired).toBe(1);
    expect(second.repaired).toBe(0);
    expect(second.repairs).toEqual({});
    expect(second.skipped).toBe(second.examined);
    expect(await moneyFor(orderId)).toEqual(afterFirst);
    const balanceAfterSecond = (await SellerBalance.findOne({ seller: supplier.seller._id })).toObject();
    expect(balanceAfterSecond.payable).toBe(balanceAfterFirst.payable);
    expect(balanceAfterSecond.lifetimeGross).toBe(balanceAfterFirst.lifetimeGross);
    expect(await Commission.countDocuments({ order: orderId })).toBe(1);
  });

  it('FIVE concurrent runs write each thing once', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId, amount, supplier, gross } = await order({ buyer, before: { paid: lose.both } });
    await refund(admin, paymentId, Math.floor(amount / 2), 'recon-concurrent');

    const results = await Promise.all(Array.from({ length: 5 }, () => sweep()));

    expect(results.every((result) => result.failed === 0)).toBe(true);
    expect(await Commission.countDocuments({ order: orderId })).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_EARNING' })).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'PLATFORM_FEE' })).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'AFFILIATE_DEDUCTION' })).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_REVERSAL' })).toBe(1);

    const commission = await Commission.findOne({ order: orderId });
    expect(commission.reversals).toHaveLength(1);
    expect(commission.reversedAmount).toBeLessThan(commission.amount);

    const net = gross - commission.amount;
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBeGreaterThan(net * 0.45);
    expect(balance.payable).toBeLessThan(net * 0.55);
    await expectNoDrift(supplier.seller._id);
  });

  it('a run alongside the live handler writes each thing once', async () => {
    const { buyer } = await referredBuyer();
    const { orderId, supplier, gross } = await order({ buyer, before: { delivered: lose.both } });
    listenAgain();

    // The event arrives late, at the same moment the sweep reaches the order.
    await Promise.all([
      settlementService.recordEarningsForOrder(orderId, { sourceEvent: 'order.delivered' }),
      commissionService.approveForOrder(orderId),
      sweep(),
      sweep(),
    ]);

    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(2);
    expect((await Commission.findOne({ order: orderId })).statusHistory.filter((entry) => entry.status === 'APPROVED')).toHaveLength(1);
    // The earning and the seller-funded affiliate deduction.
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(gross - (await Commission.findOne({ order: orderId })).amount);
    await expectNoDrift(supplier.seller._id);
  });

  it('an order with nothing missing is left exactly as it was, with no audit entry', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId, amount } = await order({ buyer });
    await refund(admin, paymentId, Math.floor(amount / 2), 'recon-consistent');

    const before = await moneyFor(orderId);
    const audits = await AuditLog.countDocuments({});
    const orderBefore = (await Order.findById(orderId)).updatedAt.getTime();

    const result = await sweep();

    expect(result.examined).toBe(1);
    expect(result.repaired).toBe(0);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);
    expect(await moneyFor(orderId)).toEqual(before);
    expect(await AuditLog.countDocuments({})).toBe(audits);
    expect((await Order.findById(orderId)).updatedAt.getTime()).toBe(orderBefore);
  });
});

/* ========================================================================== *
 * 10 · A handler that failed, without any crash
 * ========================================================================== */

describe('a handler that threw while the event was being processed', () => {
  it('leaves the request successful and the money missing — until the sweep', async () => {
    const realRecord = settlementService.recordEarningsForOrder;
    // The subscriber calls through the service object, so this is what it meets.
    const failing = vi.fn(async () => {
      throw new Error('database unavailable');
    });
    __unregisterSettlementSubscribers();
    const { on, ORDER_EVENTS } = await import('../../src/domain/orderEvents.js');
    const off = on(ORDER_EVENTS.DELIVERED, async ({ orderId }) => {
      await failing(orderId);
    });

    let context;
    try {
      // `order` throws unless delivery itself succeeded: the emitter swallowed the failure.
      context = await order();
    } finally {
      off();
    }

    expect(failing).toHaveBeenCalledTimes(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: context.orderId })).toBe(0);

    const result = await sweep();

    expect(result.repairs['settlement.recorded']).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: context.orderId })).toBe(1);
    expect(realRecord).toBe(settlementService.recordEarningsForOrder);
  });
});

/* ========================================================================== *
 * 11 · Nothing stale becomes payable
 * ========================================================================== */

describe('before money becomes payable', () => {
  const longAgo = () => new Date(Date.now() - 1000);

  it('a held earning on a refunded order is reversed before it is released', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const admin = await adminAccount();
    const { orderId, paymentId, supplier } = await order();
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).held).toBeGreaterThan(0);

    lose.both();
    await refund(admin, paymentId, undefined, 'guard-full-refund');
    // The reversal was never written — and the hold has now run out.
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_REVERSAL' })).toBe(0);
    await SettlementLedgerEntry.updateMany({ order: orderId }, { $set: { releaseAt: longAgo() } });

    await settlementService.releaseDueEntries({});

    // Nothing is owed to this seller for an order that was refunded in full.
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);
    expect(balance.held).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, type: 'SELLER_REVERSAL' })).toBe(1);
    await expectNoDrift(supplier.seller._id);
  });

  it('a held earning on a half-refunded order releases only what is still owed', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const admin = await adminAccount();
    const { orderId, paymentId, amount, supplier, gross } = await order();

    lose.both();
    await refund(admin, paymentId, Math.floor(amount / 2), 'guard-half-refund');
    await SettlementLedgerEntry.updateMany({ order: orderId }, { $set: { releaseAt: longAgo() } });

    await settlementService.releaseDueEntries({});

    const net = gross - applyRate(gross, PRODUCT_FEE_BP);
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.held).toBe(0);
    expect(balance.payable).toBeGreaterThan(net * 0.45);
    expect(balance.payable).toBeLessThan(net * 0.55);
    await expectNoDrift(supplier.seller._id);
  });

  it('an earning whose order cannot be read stays held, and the others are still released', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const orphan = await order();
    const fine = await order();
    await SettlementLedgerEntry.updateMany({}, { $set: { releaseAt: longAgo() } });
    await Order.collection.deleteOne({ _id: new mongoose.Types.ObjectId(orphan.orderId) });

    const result = await settlementService.releaseDueEntries({});

    expect(result.withheld).toBe(1);
    expect(result.released).toBe(1);
    const stuck = await SettlementLedgerEntry.find({ order: orphan.orderId });
    expect(stuck.every((entry) => entry.state === LEDGER_STATE.HELD)).toBe(true);
    expect((await SellerBalance.findOne({ seller: orphan.supplier.seller._id })).payable).toBe(0);
    expect((await SellerBalance.findOne({ seller: fine.supplier.seller._id })).payable).toBeGreaterThan(0);
  });

  it('an earning whose reversal fails stays held rather than being released on a guess', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const admin = await adminAccount();
    const { orderId, paymentId, supplier } = await order();
    lose.both();
    await refund(admin, paymentId, undefined, 'guard-reversal-fails');
    await SettlementLedgerEntry.updateMany({ order: orderId }, { $set: { releaseAt: longAgo() } });

    const realCreate = SettlementLedgerEntry.create.bind(SettlementLedgerEntry);
    vi.spyOn(SettlementLedgerEntry, 'create').mockImplementation((documents, options) => {
      if (documents.some((document) => document.type === 'SELLER_REVERSAL')) throw new Error('write refused');
      return realCreate(documents, options);
    });

    const result = await settlementService.releaseDueEntries({});

    expect(result.released).toBe(0);
    expect(result.withheld).toBe(1);
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(0);

    // And once the reversal can be written, it is, and nothing is owed.
    vi.restoreAllMocks();
    await settlementService.releaseDueEntries({});
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(0);
    await expectNoDrift(supplier.seller._id);
  });

  it('an approved commission on a refunded order is reversed, not promoted', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId } = await order({ buyer });
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.APPROVED);

    lose.both();
    await refund(admin, paymentId, undefined, 'guard-commission-full');
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.APPROVED);

    const result = await commissionService.promotePayable({ holdDays: 0 });

    const after = await Commission.findOne({ order: orderId });
    expect(result.promoted).toBe(0);
    expect(after.status).toBe(COMMISSION_STATUS.REVERSED);
    expect(after.netAmount).toBe(0);
    expect(after.payableAt ?? null).toBeNull();
  });

  it('an approved commission on a half-refunded order is promoted for what is left', async () => {
    const { buyer, admin } = await referredBuyer();
    const { orderId, paymentId, amount } = await order({ buyer });
    lose.both();
    await refund(admin, paymentId, Math.floor(amount / 2), 'guard-commission-half');

    const result = await commissionService.promotePayable({ holdDays: 0 });

    const after = await Commission.findOne({ order: orderId });
    expect(result.promoted).toBe(1);
    expect(after.status).toBe(COMMISSION_STATUS.PAYABLE);
    expect(after.reversedAmount).toBeGreaterThan(0);
    expect(after.netAmount).toBe(after.amount - after.reversedAmount);
  });

  it('a commission whose order cannot be read is not promoted, and the next one still is', async () => {
    const first = await referredBuyer();
    const second = await referredBuyer();
    const orphan = await order({ buyer: first.buyer });
    const fine = await order({ buyer: second.buyer });
    await Order.collection.deleteOne({ _id: new mongoose.Types.ObjectId(orphan.orderId) });

    const result = await commissionService.promotePayable({ holdDays: 0 });

    expect(result.withheld).toBe(1);
    expect(result.promoted).toBe(1);
    expect((await Commission.findOne({ order: orphan.orderId })).status).toBe(COMMISSION_STATUS.APPROVED);
    expect((await Commission.findOne({ order: fine.orderId })).status).toBe(COMMISSION_STATUS.PAYABLE);
  });

  it('with nothing cancelled or refunded, both promote exactly as before', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const { buyer } = await referredBuyer();
    const { orderId, supplier, gross } = await order({ buyer });
    await SettlementLedgerEntry.updateMany({ order: orderId }, { $set: { releaseAt: longAgo() } });

    const released = await settlementService.releaseDueEntries({});
    const promoted = await commissionService.promotePayable({ holdDays: 0 });

    expect(released).toMatchObject({ released: 2, withheld: 0 });
    expect(promoted).toMatchObject({ promoted: 1, withheld: 0 });
    // The earning and the seller-funded affiliate deduction.
    expect((await SellerBalance.findOne({ seller: supplier.seller._id })).payable).toBe(gross - (await Commission.findOne({ order: orderId })).amount);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(2);
    expect((await Commission.findOne({ order: orderId })).reversedAmount).toBe(0);
  });
});

/* ========================================================================== *
 * 14 · Bounds
 * ========================================================================== */

describe('how much one run looks at', () => {
  it('examines no more than the batch, and the following runs take the rest', async () => {
    const orders = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      orders.push(await order({ upTo: 'delivered', before: { delivered: lose.settlement } }));
      listenAgain();
    }
    const settled = async () => {
      const counts = await Promise.all(orders.map((entry) => SettlementLedgerEntry.countDocuments({ order: entry.orderId })));
      return counts.filter((count) => count === 1).length;
    };

    // No `after`: the sweep keeps its own place between runs, as the scheduler uses it.
    const first = await runMoneyReconciliation({ limit: 2 });
    expect(first.examined).toBe(2);
    expect(await settled()).toBe(2);
    expect(first.next).not.toBeNull();

    const second = await runMoneyReconciliation({ limit: 2 });
    expect(second.examined).toBe(1);
    expect(await settled()).toBe(3);
    // The end of the window: the run after this starts over.
    expect(second.next).toBeNull();

    const third = await runMoneyReconciliation({ limit: 2 });
    expect(third.examined).toBe(2);
    expect(third.repaired).toBe(0);
  });

  it('does not reach an order created before the look-back window', async () => {
    const old = await order({ before: { delivered: lose.settlement } });
    listenAgain();
    const recent = await order({ before: { delivered: lose.settlement } });
    await Order.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(old.orderId) },
      { $set: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) } },
    );

    const result = await sweep({ lookbackDays: 30 });

    expect(result.examined).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: recent.orderId })).toBe(1);
    expect(await SettlementLedgerEntry.countDocuments({ order: old.orderId })).toBe(0);

    // A wider window reaches it.
    await sweep({ lookbackDays: 60 });
    expect(await SettlementLedgerEntry.countDocuments({ order: old.orderId })).toBe(1);
  });

  it('does not examine an order that has not been paid for', async () => {
    const paid = await order({ upTo: 'paid' });
    await Order.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(paid.orderId) },
      { $set: { paymentStatus: 'PENDING', status: ORDER_STATUS.PAYMENT_PENDING } },
    );

    expect((await sweep()).examined).toBe(0);
  });

  it('reconciling one order by hand never throws, whatever is wrong with it', async () => {
    const outcome = await reconcileOrder({
      _id: new mongoose.Types.ObjectId(),
      user: new mongoose.Types.ObjectId(),
      status: ORDER_STATUS.DELIVERED,
      paymentStatus: 'VERIFIED',
      refundedAmount: 0,
      createdAt: new Date(),
    });

    expect(outcome.failed).toEqual([]);
    expect(outcome.repaired).toEqual([]);
  });
});
