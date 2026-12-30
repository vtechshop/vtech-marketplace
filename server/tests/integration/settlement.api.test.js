import { describe, it, expect, beforeEach } from 'vitest';
import { authed, api, registerAndLogin, applyAsAffiliate } from '../helpers/api.js';
import { makeSeller, makeProduct, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS, COMMISSION_STATUS, LEDGER_STATE, PAYOUT_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor, applyRate } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import Commission from '../../src/models/Commission.js';
import Payout from '../../src/models/Payout.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import inventoryService from '../../src/services/inventory.service.js';
import settlementService from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { computeSellerShares } from '../../src/services/settlement.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { __resetMockPayoutProvider } from '../../src/services/payout/providers/mock.provider.js';

/**
 * ==========================================================================
 *  PHASE K — SETTLEMENT AND PAYOUT
 * ==========================================================================
 *
 * This is the only phase where a bug moves real money, so these specs are
 * ordered by what a wrong answer costs:
 *
 *   1. Can the same order be settled twice?              (K34 — no)
 *   2. Can two payouts claim the same money?             (K17 — no)
 *   3. Can a provider failure lose or duplicate money?   (K19 — no)
 *   4. Can cumulative refunds reverse more than earned?  (K29 — no)
 *   5. Can a balance be set by hand?                     (K51 — no)
 *   6. Can a ledger entry be edited or deleted?          (K52 — no)
 *   7. Can PAID exist without a successful payout?       (K48 — no)
 *   8. Does the cache ever disagree with the ledger?     (K4  — no)
 *
 * Assertions read the DATABASE after the fact wherever money is claimed to have
 * moved. A handler that returns 200 while writing nothing is exactly the
 * failure being tested for — and in this phase it is also the failure that
 * would never be noticed.
 */

const VENDOR = '/api/v1/vendor';
const AFFILIATE = '/api/v1/affiliate';
const ADMIN = '/api/v1/admin';
const BUYER = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';

/** Everything in this suite runs at a known fee and a zero hold unless stated. */
const FEE_BP = 1000; // 10% — the stored setting, which no longer decides anything
/** The commission actually charged on a product sale: none (platformSettings.feeBasisPointsForChannel). */
const PRODUCT_FEE_BP = 0;

const BANK = {
  accountHolderName: 'Test Traders Pvt Ltd',
  accountNumber: '123456789012',
  confirmAccountNumber: '123456789012',
  ifsc: 'HDFC0001234',
  bankName: 'HDFC Bank',
};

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

/**
 * A delivered, paid order, built through the REAL routes end to end.
 *
 * Nothing is hand-written into any collection. A settlement fixture built by
 * inserting ledger rows would prove the payout endpoint can update documents;
 * it would prove nothing about whether an actual sale settles correctly.
 */
async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

async function deliveredOrder({
  quantity = 100,
  unitPrice = toMinor('92.00'),
  stock = 5000,
  buyer: existingBuyer = null,
} = {}) {
  const supplier = await approvedSellerAccount();
  // Reusable, because affiliate attribution has to happen BEFORE the order is
  // placed — Phase H attributes a customer, not an order after the fact.
  const buyer = existingBuyer ?? (await b2bBuyer());

  const product = await wholesaleProduct(supplier.seller, { stock });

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
    .send({
      idempotencyKey: `k-ship-${orderId}`,
      carrier: 'Blue Dart',
      trackingReference: 'BD-K-1',
    });

  await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});

  // DELIVERED is what triggers settlement. See settlement.subscribers.js.
  await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

  const order = await Order.findById(orderId);
  const gross = order.items.reduce((sum, item) => sum + item.lineSubtotal, 0);

  return { supplier, buyer, product, quantity, orderId, paymentId, order, gross };
}

/** Register a verified payout destination through the real endpoint. */
async function withDestination(token, { holderName = BANK.accountHolderName } = {}) {
  const response = await authed(token)
    .put(`${VENDOR}/payouts/destination`)
    .send({ ...BANK, accountHolderName: holderName });

  if (response.status !== 200) {
    throw new Error(`destination fixture failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.data.destination;
}

/**
 * Settlement terms for a spec.
 *
 * Zero hold and zero cooling by default, so a test does not have to wait seven
 * days to exercise a payout. The hold itself is tested explicitly, by setting a
 * non-zero one.
 */
async function setTerms(patch = {}) {
  const settings = await PlatformSetting.current();
  settings.settlement.platformFeeBasisPoints = patch.platformFeeBasisPoints ?? FEE_BP;
  settings.settlement.sellerHoldDays = patch.sellerHoldDays ?? 0;
  settings.settlement.minimumPayoutAmount = patch.minimumPayoutAmount ?? 0;
  settings.settlement.destinationChangeCoolingHours = patch.destinationChangeCoolingHours ?? 0;
  settings.settlement.sellerPayoutRequestsOpen = patch.sellerPayoutRequestsOpen ?? true;
  settings.settlement.suspendedSellerPayoutsAllowed = patch.suspendedSellerPayoutsAllowed ?? false;
  await settings.save();
  platformSettingsService.invalidate();
}

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
  __resetMockPayoutProvider();
  await setTerms();
});

/**
 * THE invariant, asserted after anything that moves money.
 *
 * The cached balance must equal the signed sum of the ledger, in every state.
 * If this ever fails, the cache is lying and every figure derived from it is
 * wrong — which is exactly the failure a materialised balance normally hides.
 */
async function assertLedgerMatchesCache(sellerId) {
  const drift = await settlementService.findBalanceDrift({ limit: 200 });
  const mine = drift.filter((row) => row.sellerId === String(sellerId));
  expect(mine, `balance drifted from the ledger: ${JSON.stringify(mine)}`).toHaveLength(0);
}

/* ========================================================================== *
 * K12 — the arithmetic, in isolation
 * ========================================================================== */

describe('fee arithmetic', () => {
  const order = (lines, discountTotal = 0) => ({
    items: lines.map(([seller, lineSubtotal, taxAmount = 0]) => ({
      seller,
      lineSubtotal,
      taxAmount,
      quantity: 1,
    })),
    totals: { discountTotal },
  });

  it('computes an integer fee with HALF_UP rounding', () => {
    // 3333 paise at 10% = 333.3 -> 333
    const [share] = computeSellerShares(order([['s1', 3333]]), 1000);
    expect(share.platformFee).toBe(333);
    expect(share.net).toBe(3000);
    expect(Number.isInteger(share.platformFee)).toBe(true);
  });

  it('rounds a half up, not down', () => {
    // 5 paise at 10% = 0.5 -> 1
    const [share] = computeSellerShares(order([['s1', 5]]), 1000);
    expect(share.platformFee).toBe(1);
    expect(share.net).toBe(4);
  });

  it('never produces a fraction, at any rate', () => {
    for (const bp of [1, 7, 250, 333, 1000, 2575, 9999]) {
      for (const amount of [1, 99, 3333, 100_000, 999_999]) {
        const [share] = computeSellerShares(order([['s1', amount]]), bp);
        expect(Number.isInteger(share.platformFee)).toBe(true);
        expect(Number.isInteger(share.net)).toBe(true);
        expect(share.platformFee + share.net).toBe(amount);
      }
    }
  });

  it('splits a multi-seller order per seller, from the snapshot', () => {
    const shares = computeSellerShares(order([['s1', 10_000], ['s2', 30_000], ['s1', 5000]]), 1000);
    const byId = Object.fromEntries(shares.map((share) => [share.sellerId, share]));

    expect(byId.s1.gross).toBe(15_000);
    expect(byId.s2.gross).toBe(30_000);
    expect(byId.s1.net).toBe(13_500);
    expect(byId.s2.net).toBe(27_000);
  });

  /**
   * The allocation must sum EXACTLY to the discount. Rounding each share
   * independently loses or invents paise, and a breakdown that does not
   * reconcile against its own total is one nobody can audit.
   */
  it('allocates an order discount across sellers with no paise lost', () => {
    const shares = computeSellerShares(order([['s1', 1000], ['s2', 1000], ['s3', 1000]], 100), 1000);
    const allocated = shares.reduce((sum, share) => sum + share.discountShare, 0);
    expect(allocated).toBe(100);
  });

  it('excludes tax from the fee basis', () => {
    const [share] = computeSellerShares(order([['s1', 10_000, 1800]]), 1000);
    // The fee is on goods only: 10 000, not 11 800.
    expect(share.platformFee).toBe(1000);
    expect(share.tax).toBe(1800);
  });

  it('refuses a non-integer rate', () => {
    expect(() => computeSellerShares(order([['s1', 1000]]), 10.5)).toThrow(/basis points/i);
  });
});

/* ========================================================================== *
 * K5/K7 — earning and eligibility
 * ========================================================================== */

describe('settlement on delivery', () => {
  it('credits the seller the whole goods amount and charges no product commission', async () => {
    const { orderId, supplier, gross } = await deliveredOrder();

    const entries = await SettlementLedgerEntry.find({ order: orderId }).sort({ type: 1 });
    // One row: the earning. No PLATFORM_FEE, because the rate is 0.
    expect(entries).toHaveLength(1);

    const earning = entries.find((entry) => entry.type === 'SELLER_EARNING');
    expect(entries.find((entry) => entry.type === 'PLATFORM_FEE')).toBeUndefined();

    expect(earning.direction).toBe('CREDIT');
    expect(earning.amount).toBe(gross);
    expect(earning.feeBasisPoints).toBe(0);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('ignores a stored platform fee setting: no product sale is ever charged one', async () => {
    await setTerms({ platformFeeBasisPoints: 5000 });
    const { orderId, supplier, gross } = await deliveredOrder();

    expect(await SettlementLedgerEntry.findOne({ order: orderId, type: 'PLATFORM_FEE' })).toBeNull();

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
  });

  /**
   * THE eligibility rule. A paid order is not an earned one.
   */
  it('does NOT settle an order that is only paid', async () => {
    const supplier = await approvedSellerAccount();
    const buyerAccount = await registerAndLogin({ role: ROLES.B2B_BUYER });
    const address = await authed(buyerAccount.token).post(ADDRESSES).send(addressInput());
    const product = await wholesaleProduct(supplier.seller);

    const rfq = await authed(buyerAccount.token)
      .post(`${BUYER}/rfqs`)
      .send({ delivery: rfqDelivery(), lines: [{ productId: product.id, quantity: 100 }] });

    const quotation = await authed(supplier.token)
      .post(`${VENDOR_B2B}/rfqs/${rfq.body.data.rfq.id}/quotations`)
      .send({
        lines: [{ productId: product.id, quantity: 100, unitPrice: toMinor('92.00') }],
        terms: { deliveryDays: 14, paymentTerms: '30 days net' },
        submit: true,
      });

    const accepted = await authed(buyerAccount.token)
      .post(`${BUYER}/quotations/${quotation.body.data.quotation.id}/accept`)
      .send({ shippingAddressId: address.body.data.address.id });

    const orderId = accepted.body.data.orderId;
    const initiated = await authed(buyerAccount.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    const payment = await Payment.findById(initiated.body.data.payment.paymentId);

    await authed(buyerAccount.token)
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

    // Paid, confirmed, not delivered — and therefore not settled.
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(0);

    // And it cannot be forced.
    const forced = await settlementService.recordEarningsForOrder(orderId);
    expect(forced.created).toBe(false);
    expect(forced.reason).toBe('NOT_DELIVERED');
  });

  it('holds earnings until the hold window closes', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const { supplier, orderId } = await deliveredOrder();

    const entry = await SettlementLedgerEntry.findOne({ order: orderId, type: 'SELLER_EARNING' });
    expect(entry.state).toBe(LEDGER_STATE.HELD);
    expect(entry.releaseAt.getTime()).toBeGreaterThan(Date.now());

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.held).toBeGreaterThan(0);
    expect(balance.payable).toBe(0);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('releases held earnings once the window has passed', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const { supplier, orderId, gross } = await deliveredOrder();

    // Move the release date into the past — the sweep reads server time.
    await SettlementLedgerEntry.updateMany(
      { order: orderId },
      { $set: { releaseAt: new Date(Date.now() - 1000) } },
    );

    const swept = await settlementService.releaseDueEntries({});
    expect(swept.released).toBe(1);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.held).toBe(0);
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });
});

/* ========================================================================== *
 * K34 — event idempotency
 * ========================================================================== */

describe('settlement idempotency', () => {
  it('a replayed delivery event creates no second entry', async () => {
    const { orderId, supplier } = await deliveredOrder();

    const before = await SettlementLedgerEntry.countDocuments({ order: orderId });

    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const result = await settlementService.recordEarningsForOrder(orderId);
      expect(result.created).toBe(false);
    }

    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(before);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('CONCURRENT settlement of one order produces exactly one allocation', async () => {
    const { orderId, supplier, gross } = await deliveredOrder();

    // Ten racers against an order that is already settled, plus the original.
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => settlementService.recordEarningsForOrder(orderId)),
    );

    for (const result of results) expect(result.status).toBe('fulfilled');

    expect(await SettlementLedgerEntry.countDocuments({ order: orderId })).toBe(1);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });
});

/* ========================================================================== *
 * K28/K29 — refund reversal
 * ========================================================================== */

describe('refund reversal', () => {
  async function refund(admin, paymentId, amount, key) {
    return authed(admin.token)
      .post(`${ADMIN}/payments/${paymentId}/refund`)
      .send({ ...(amount !== undefined && { amount }), reason: 'test refund', idempotencyKey: key });
  }

  it('a full refund reverses the whole net position to zero', async () => {
    const admin = await adminAccount();
    const { paymentId, supplier, orderId } = await deliveredOrder();

    await refund(admin, paymentId, undefined, 'refund-full-0001');

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);

    const reversal = await SettlementLedgerEntry.findOne({
      order: orderId,
      type: 'SELLER_REVERSAL',
    });
    expect(reversal).not.toBeNull();
    expect(reversal.direction).toBe('DEBIT');

    // There was no fee, so there is no fee to give back.
    const feeBack = await SettlementLedgerEntry.findOne({
      order: orderId,
      type: 'PLATFORM_FEE_REVERSAL',
    });
    expect(feeBack).toBeNull();
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('a 50% refund reverses half', async () => {
    const admin = await adminAccount();
    const { paymentId, supplier, gross } = await deliveredOrder();
    const payment = await Payment.findById(paymentId);

    await refund(admin, paymentId, Math.floor(payment.amount / 2), 'refund-half-001');

    const net = gross - applyRate(gross, PRODUCT_FEE_BP);
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });

    // Roughly half, allowing for the paise that rounding moves either way.
    expect(balance.payable).toBeGreaterThan(net * 0.45);
    expect(balance.payable).toBeLessThan(net * 0.55);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  /** THE cumulative test. 25% + 25% + 50% must total 100%, not 50%. */
  it('accumulates 25% + 25% + 50% to a complete reversal', async () => {
    const admin = await adminAccount();
    const { paymentId, supplier } = await deliveredOrder();
    const payment = await Payment.findById(paymentId);

    const quarter = Math.floor(payment.amount / 4);

    await refund(admin, paymentId, quarter, 'refund-q1-000001');
    await refund(admin, paymentId, quarter, 'refund-q2-000001');
    await refund(admin, paymentId, payment.amount - quarter * 2, 'refund-h1-000001');

    const settled = await Payment.findById(paymentId);
    expect(settled.refundedAmount).toBe(settled.amount);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('a duplicate refund event reverses nothing further', async () => {
    const admin = await adminAccount();
    const { paymentId, supplier, orderId } = await deliveredOrder();

    await refund(admin, paymentId, undefined, 'refund-dupe-0001');
    const afterFirst = await SellerBalance.findOne({ seller: supplier.seller._id });

    // Replay the domain event five times over.
    for (let i = 0; i < 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await settlementService.reverseForOrder(orderId, { reason: 'replay' });
    }

    const afterReplay = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(afterReplay.payable).toBe(afterFirst.payable);
    expect(afterReplay.lifetimeReversed).toBe(afterFirst.lifetimeReversed);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  /** Cumulative reversal can never exceed the original earning. */
  it('cannot reverse more than was earned', async () => {
    const admin = await adminAccount();
    const { paymentId, supplier, orderId, gross } = await deliveredOrder();

    await refund(admin, paymentId, undefined, 'refund-over-0001');
    // Then try to force more, repeatedly, by every route available.
    await settlementService.reverseForOrder(orderId, { full: true, reason: 'force' });
    await settlementService.reverseForOrder(orderId, { reason: 'force again' });

    const reversals = await SettlementLedgerEntry.aggregate([
      { $match: { order: (await Order.findById(orderId))._id, type: 'SELLER_REVERSAL' } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);

    expect(reversals[0].total).toBeLessThanOrEqual(gross);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);
    await assertLedgerMatchesCache(supplier.seller._id);
  });
});

/* ========================================================================== *
 * K15/K17/K18 — seller payout
 * ========================================================================== */

describe('seller payout', () => {
  async function payableSeller() {
    const context = await deliveredOrder();
    await withDestination(context.supplier.token);
    return context;
  }

  it('pays the payable balance and marks the entries PAID', async () => {
    const { supplier, gross } = await payableSeller();
    const expected = gross - applyRate(gross, PRODUCT_FEE_BP);

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'payout-key-000001' });

    expect(response.status).toBe(201);
    expect(response.body.data.payout.amount).toBe(expected);

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.PAID);
    expect(payout.providerReference).toBeTruthy();

    const entries = await SettlementLedgerEntry.find({ payout: payout._id });
    expect(entries).toHaveLength(1);
    for (const entry of entries) expect(entry.state).toBe(LEDGER_STATE.PAID);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);
    expect(balance.processing).toBe(0);
    expect(balance.lifetimePaid).toBe(expected);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('a repeated request with the same key returns the first payout', async () => {
    const { supplier } = await payableSeller();

    const first = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'payout-idem-00001' });
    const second = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'payout-idem-00001' });

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.payout.id).toBe(first.body.data.payout.id);

    expect(await Payout.countDocuments({ seller: supplier.seller._id })).toBe(1);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  /** THE concurrency test. Ten racers, one balance. */
  it('TEN concurrent payout requests pay exactly once', async () => {
    const { supplier, gross } = await payableSeller();
    const expected = gross - applyRate(gross, PRODUCT_FEE_BP);

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, index) =>
        authed(supplier.token)
          .post(`${VENDOR}/payouts`)
          .send({ idempotencyKey: `race-key-${String(index).padStart(6, '0')}` }),
      ),
    );

    for (const result of results) {
      expect(result.status).toBe('fulfilled');
      expect(result.value.status).toBeLessThan(500);
    }

    const paid = await Payout.find({ seller: supplier.seller._id, status: PAYOUT_STATUS.PAID });
    expect(paid).toHaveLength(1);
    expect(paid[0].amount).toBe(expected);

    // Nothing was paid twice, and nothing was lost.
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);
    expect(balance.processing).toBe(0);
    expect(balance.lifetimePaid).toBe(expected);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('two different idempotency keys do not both claim the same money', async () => {
    const { supplier, gross } = await payableSeller();

    const first = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'two-keys-a-0001' });
    const second = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'two-keys-b-0001' });

    expect(first.status).toBe(201);
    // Nothing left to claim: refused, not paid a second time.
    expect(second.status).toBeGreaterThanOrEqual(400);

    const total = (await Payout.find({ seller: supplier.seller._id, status: PAYOUT_STATUS.PAID }))
      .reduce((sum, payout) => sum + payout.amount, 0);
    expect(total).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('refuses a payout with nothing payable', async () => {
    const supplier = await approvedSellerAccount();
    await withDestination(supplier.token);

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'nothing-here-01' });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await Payout.countDocuments({ seller: supplier.seller._id })).toBe(0);
  });

  it('refuses a payout without a verified destination', async () => {
    const { supplier } = await deliveredOrder();

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'no-destination-1' });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/destination/i);
  });

  it('refuses a payout below the configured minimum', async () => {
    await setTerms({ minimumPayoutAmount: toMinor('100000.00') });
    const { supplier } = await payableSeller();

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'below-minimum-1' });

    expect(response.status).toBe(400);
    expect(response.body.message).toMatch(/minimum/i);
  });

  it('never accepts an amount from the client', async () => {
    const { supplier, gross } = await payableSeller();

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({
        idempotencyKey: 'amount-attack-01',
        amount: 99_999_999,
        sellerId: '64b7f2a1c8e4a51234567890',
        status: 'PAID',
      });

    expect(response.status).toBe(201);
    // The server's figure, not the attacker's.
    expect(response.body.data.payout.amount).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.seller.toString()).toBe(supplier.seller.id);
  });
});

/* ========================================================================== *
 * K19/K47 — provider failure and recovery
 * ========================================================================== */

describe('payout failure and recovery', () => {
  it('returns the money to payable when the provider refuses', async () => {
    const { supplier, gross } = await deliveredOrder();
    // The mock fails deterministically on this account holder name.
    await withDestination(supplier.token, { holderName: 'PAYOUTFAIL Traders' });

    const expected = gross - applyRate(gross, PRODUCT_FEE_BP);

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'will-fail-00001' });

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.FAILED);
    expect(payout.failureReason).toBeTruthy();

    // NO MONEY DISAPPEARED. The balance is exactly what it was.
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(expected);
    expect(balance.processing).toBe(0);
    expect(balance.lifetimePaid).toBe(0);

    const entries = await SettlementLedgerEntry.find({ seller: supplier.seller._id });
    for (const entry of entries) {
      expect(entry.state).toBe(LEDGER_STATE.PAYABLE);
      expect(entry.payout).toBeNull();
    }
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('can be paid successfully after a failure', async () => {
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token, { holderName: 'PAYOUTFAIL Traders' });

    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'fail-then-ok-1' });

    // Fix the destination, then try again with a new key.
    await withDestination(supplier.token, { holderName: 'Good Traders Ltd' });

    const retry = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'fail-then-ok-2' });

    expect(retry.status).toBe(201);
    const payout = await Payout.findById(retry.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.PAID);
    expect(payout.amount).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  /**
   * THE dangerous case. A timeout is not a failure and not a success.
   */
  it('keeps an unknown outcome claimed rather than guessing', async () => {
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token, { holderName: 'PAYOUTTIMEOUT Ltd' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'unknown-fate-01' });

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.UNKNOWN);

    // The money is NOT released — a second payout must not be able to send it.
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(0);
    expect(balance.processing).toBeGreaterThan(0);

    const entries = await SettlementLedgerEntry.find({ payout: payout._id });
    for (const entry of entries) expect(entry.state).toBe(LEDGER_STATE.PROCESSING);

    // And nothing claims it was paid.
    expect(payout.completedAt).toBeNull();
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('resolves an unknown payout by asking the provider', async () => {
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token, { holderName: 'PAYOUTTIMEOUT Ltd' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'reconcile-me-01' });

    const payoutId = response.body.data.payout.id;

    const reconciled = await authed(admin.token)
      .post(`${ADMIN}/reconciliation/payouts/${payoutId}`)
      .send({});

    expect(reconciled.status).toBe(200);

    // The mock rail DID receive the instruction, so the truth is: it succeeded.
    const payout = await Payout.findById(payoutId);
    expect(payout.status).toBe(PAYOUT_STATUS.PAID);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.processing).toBe(0);
    expect(balance.lifetimePaid).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('a retry does not pay twice — the provider key is unchanged', async () => {
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token, { holderName: 'PAYOUTTIMEOUT Ltd' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'retry-once-0001' });

    const payoutId = response.body.data.payout.id;

    // Retry three times over. The rail replays its first answer each time.
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await authed(admin.token).post(`${ADMIN}/payouts/${payoutId}/retry`).send({});
    }

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    const expected = gross - applyRate(gross, PRODUCT_FEE_BP);

    // Paid at most once, whatever the retry count.
    expect(balance.lifetimePaid).toBeLessThanOrEqual(expected);
    expect(await Payout.countDocuments({ seller: supplier.seller._id })).toBe(1);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('refuses to retry a FAILED payout whose funds were already returned', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token, { holderName: 'PAYOUTFAIL Traders' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'no-retry-fail-1' });

    const retry = await authed(admin.token)
      .post(`${ADMIN}/payouts/${response.body.data.payout.id}/retry`)
      .send({});

    expect(retry.status).toBe(409);
    expect(retry.body.message).toMatch(/request a new payout/i);
  });
});

/* ========================================================================== *
 * K13/K14 — affiliate payout, and the PAYABLE -> PAID lifecycle
 * ========================================================================== */

describe('affiliate payout', () => {
  /**
   * An affiliate with a PAYABLE commission, produced by the real Phase H flow
   * and then promoted through Phase H's own sweep.
   */
  /**
   * ORDER OF OPERATIONS MATTERS HERE.
   *
   * Phase H attributes a CUSTOMER, not an order after the fact, so the buyer
   * must be referred before the order is placed. And wholesale commission is
   * opt-in per affiliate (H19), so the affiliate has to be configured for B2B
   * first. Getting either wrong produces an affiliate with no commissions and a
   * spec that passes vacuously.
   */
  async function payableAffiliate() {
    const admin = await adminAccount();
    // Applied on Create Account; the role arrives with the approval below.
    const account = await applyAsAffiliate({ displayName: 'Test Promoter', website: 'https://example.test' });
    const { affiliateId } = account;

    await authed(admin.token)
      .post(`${ADMIN}/affiliates/${affiliateId}/review`)
      .send({ decision: 'ACTIVATE' });

    // H19: wholesale eligibility is granted, not assumed.
    await authed(admin.token)
      .patch(`${ADMIN}/affiliates/${affiliateId}/configuration`)
      .send({ eligibleChannels: ['B2C', 'B2B'] });

    const profile = await authed(account.token).get(`${AFFILIATE}/me`);
    const buyer = await b2bBuyer();

    await authed(buyer.token)
      .post(`${AFFILIATE}/attribute`)
      .send({ code: profile.body.data.affiliate.referralCode });

    // NOW the order. Payment creates the commission, delivery approves it.
    const { orderId } = await deliveredOrder({ buyer });

    const commissionService = (await import('../../src/services/commission.service.js')).default;
    // Belt and braces: the events already did this, and both calls are
    // idempotent, so running them again proves the sweep path works too.
    await commissionService.ensureForOrder(orderId);
    await commissionService.approveForOrder(orderId);
    await commissionService.promotePayable({ holdDays: 0 });

    return { account, admin, affiliateId, orderId };
  }

  it('completes the PAYABLE -> PAID lifecycle Phase H left open', async () => {
    const { account, affiliateId } = await payableAffiliate();

    const before = await Commission.find({ affiliate: affiliateId });
    const payable = before.filter((row) => row.status === COMMISSION_STATUS.PAYABLE);
    expect(payable.length).toBeGreaterThan(0);

    await authed(account.token).put(`${AFFILIATE}/payouts/destination`).send(BANK);

    const response = await authed(account.token)
      .post(`${AFFILIATE}/payouts`)
      .send({ idempotencyKey: 'affiliate-pay-01' });

    expect(response.status).toBe(201);

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.PAID);
    expect(payout.payeeType).toBe('AFFILIATE');

    const after = await Commission.find({ affiliate: affiliateId });
    for (const commission of after) {
      expect(commission.status).toBe(COMMISSION_STATUS.PAID);
      expect(commission.paidAt).toBeTruthy();
      expect(commission.payout.toString()).toBe(payout._id.toString());
    }
  });

  it('never marks a commission PAID without a successful payout', async () => {
    const { account } = await payableAffiliate();

    await authed(account.token)
      .put(`${AFFILIATE}/payouts/destination`)
      .send({ ...BANK, accountHolderName: 'PAYOUTFAIL Promoter' });

    const response = await authed(account.token)
      .post(`${AFFILIATE}/payouts`)
      .send({ idempotencyKey: 'affiliate-fail-1' });

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.FAILED);

    // Still PAYABLE, and unclaimed — available to be paid again later.
    const commissions = await Commission.find({ payout: payout._id });
    expect(commissions).toHaveLength(0);

    const paid = await Commission.countDocuments({ status: COMMISSION_STATUS.PAID });
    expect(paid).toBe(0);
  });

  it('CONCURRENT affiliate payouts claim each commission once', async () => {
    const { account } = await payableAffiliate();
    await authed(account.token).put(`${AFFILIATE}/payouts/destination`).send(BANK);

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) =>
        authed(account.token)
          .post(`${AFFILIATE}/payouts`)
          .send({ idempotencyKey: `aff-race-${String(index).padStart(6, '0')}` }),
      ),
    );

    for (const result of results) expect(result.status).toBe('fulfilled');

    const paidPayouts = await Payout.find({ payeeType: 'AFFILIATE', status: PAYOUT_STATUS.PAID });
    expect(paidPayouts).toHaveLength(1);

    // Every commission belongs to exactly that payout.
    const paidCommissions = await Commission.find({ status: COMMISSION_STATUS.PAID });
    for (const commission of paidCommissions) {
      expect(commission.payout.toString()).toBe(paidPayouts[0]._id.toString());
    }
  });

  it('keeps seller and affiliate money entirely separate', async () => {
    const { account } = await payableAffiliate();
    await authed(account.token).put(`${AFFILIATE}/payouts/destination`).send(BANK);

    const balance = await authed(account.token).get(`${AFFILIATE}/payouts/balance`);
    expect(balance.status).toBe(200);

    // An affiliate balance is commission-shaped and contains no seller field.
    expect(balance.body.data.balance).toHaveProperty('payable');
    expect(balance.body.data.balance).not.toHaveProperty('held');
    expect(JSON.stringify(balance.body)).not.toContain('SELLER_EARNING');
  });
});

/* ========================================================================== *
 * K51/K52 — what cannot be done at all
 * ========================================================================== */

describe('financial records cannot be rewritten', () => {
  it('exposes no endpoint that sets a balance', async () => {
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    const sellerId = supplier.seller.id;

    const attempts = [
      authed(admin.token).post(`${ADMIN}/settlements/balance`).send({ sellerId, amount: 5_000_000 }),
      authed(admin.token).put(`${ADMIN}/settlements/balances/${sellerId}`).send({ payable: 5_000_000 }),
      authed(admin.token).patch(`${ADMIN}/settlements/balances/${sellerId}`).send({ payable: 5_000_000 }),
      authed(admin.token).post(`${VENDOR}/settlements/balance`).send({ payable: 5_000_000 }),
    ];

    for (const attempt of attempts) {
      expect((await attempt).status).toBeGreaterThanOrEqual(400);
    }

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
  });

  it('refuses to edit a ledger entry at the model level', async () => {
    const { orderId } = await deliveredOrder();
    const entry = await SettlementLedgerEntry.findOne({ order: orderId });

    await expect(
      SettlementLedgerEntry.updateOne({ _id: entry._id }, { $set: { amount: 1 } }),
    ).rejects.toThrow(/immutable/i);

    entry.amount = 1;
    await expect(entry.save()).rejects.toThrow(/immutable/i);

    const unchanged = await SettlementLedgerEntry.findById(entry._id);
    expect(unchanged.amount).not.toBe(1);
  });

  it('refuses to delete a ledger entry or a payout', async () => {
    const { orderId } = await deliveredOrder();
    const entry = await SettlementLedgerEntry.findOne({ order: orderId });

    await expect(SettlementLedgerEntry.deleteOne({ _id: entry._id })).rejects.toThrow(/never deleted/i);
    await expect(SettlementLedgerEntry.deleteMany({})).rejects.toThrow(/never deleted/i);
    await expect(Payout.deleteMany({})).rejects.toThrow(/never deleted/i);

    expect(await SettlementLedgerEntry.findById(entry._id)).not.toBeNull();
  });

  it('allows the lifecycle to move without allowing the money to', async () => {
    const { orderId } = await deliveredOrder();
    const entry = await SettlementLedgerEntry.findOne({ order: orderId });

    // A state change is fine — it is not a financial edit.
    await expect(
      SettlementLedgerEntry.updateOne({ _id: entry._id }, { $set: { state: LEDGER_STATE.PAYABLE } }),
    ).resolves.toBeTruthy();

    // The reference key is not.
    await expect(
      SettlementLedgerEntry.updateOne({ _id: entry._id }, { $set: { referenceKey: 'forged' } }),
    ).rejects.toThrow(/immutable/i);
  });

  it('exposes no hard delete for payouts through the API', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);

    const created = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'no-delete-0001' });

    const payoutId = created.body.data.payout.id;

    expect((await authed(admin.token).delete(`${ADMIN}/payouts/${payoutId}`)).status).toBeGreaterThanOrEqual(400);
    expect(await Payout.findById(payoutId)).not.toBeNull();
  });
});

/* ========================================================================== *
 * K44/K57 — authorization and IDOR
 * ========================================================================== */

/* ========================================================================== *
 * The statement alias the seller console actually calls
 * ========================================================================== */

describe('/vendor/settlements/history is the statement under its other name', () => {
  /**
   * The seller's earnings screen calls `/settlements/history`, because that is
   * what the seller-facing language calls it. The route is declared as an alias
   * of `/settlements` -- one handler, one schema -- so nothing about the data
   * can drift between them.
   *
   * What CAN drift is the route itself: a mount removed, a permission changed
   * on one and not the other, a validator attached to only one. Then the screen
   * breaks while every existing statement spec keeps passing, because they all
   * address the other path. This spec is that comparison and nothing more.
   */
  it('answers exactly as /vendor/settlements does, filters included', async () => {
    const { supplier } = await deliveredOrder();

    const [statement, history] = await Promise.all([
      authed(supplier.token).get(`${VENDOR}/settlements?page=1&limit=20`),
      authed(supplier.token).get(`${VENDOR}/settlements/history?page=1&limit=20`),
    ]);

    expect(statement.status).toBe(200);
    expect(history.status).toBe(statement.status);

    // Delivery settled the order, so there is something to compare. A pair of
    // empty lists would make every assertion below vacuous.
    expect(statement.body.data.length).toBeGreaterThan(0);

    expect(history.body.data.map((entry) => entry.id)).toEqual(
      statement.body.data.map((entry) => entry.id),
    );
    expect(history.body.meta.pagination).toEqual(statement.body.meta.pagination);

    // The console sends `state` and `type`; the alias has to accept them too.
    const filtered = await authed(supplier.token).get(
      `${VENDOR}/settlements/history?page=1&limit=20&state=${LEDGER_STATE.PAYABLE}`,
    );

    expect(filtered.status).toBe(200);
    for (const entry of filtered.body.data) {
      expect(entry.state).toBe(LEDGER_STATE.PAYABLE);
    }
  });

  it('refuses the alias to an account that is not a seller', async () => {
    // Same guard as the statement: the alias must not be a way around it.
    const customer = await registerAndLogin();
    const response = await authed(customer.token).get(`${VENDOR}/settlements/history`);

    expect(response.status).toBeGreaterThanOrEqual(403);
  });
});

describe('financial authorization', () => {
  it('refuses every settlement and payout route to a customer', async () => {
    const customer = await registerAndLogin({ role: ROLES.CUSTOMER });

    const routes = [
      `${VENDOR}/settlements`,
      `${VENDOR}/settlements/balance`,
      `${VENDOR}/payouts`,
      `${ADMIN}/settlements`,
      `${ADMIN}/settlements/overview`,
      `${ADMIN}/payouts`,
      `${ADMIN}/reconciliation`,
    ];

    for (const route of routes) {
      const response = await authed(customer.token).get(route);
      expect(response.status, `${route} should be refused`).toBeGreaterThanOrEqual(403);
    }
  });

  it('refuses admin settlement routes to an approved vendor', async () => {
    const supplier = await approvedSellerAccount();

    for (const route of [
      `${ADMIN}/settlements`,
      `${ADMIN}/settlements/overview`,
      `${ADMIN}/settlements/balances`,
      `${ADMIN}/payouts`,
      `${ADMIN}/reconciliation`,
      `${ADMIN}/affiliates/payouts`,
    ]) {
      const response = await authed(supplier.token).get(route);
      expect(response.status, `${route} should be 403`).toBe(403);
    }
  });

  /** THE cross-seller test. Another seller's payout must be invisible. */
  it('answers 404 — not 403 — for another seller payout', async () => {
    const { supplier: sellerA } = await deliveredOrder();
    await withDestination(sellerA.token);

    const created = await authed(sellerA.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'seller-a-payout1' });

    const sellerB = await approvedSellerAccount();

    const response = await authed(sellerB.token).get(
      `${VENDOR}/payouts/${created.body.data.payout.id}`,
    );

    // 404: confirming the id exists would turn a guess into an enumeration oracle.
    expect(response.status).toBe(404);
  });

  it('shows a seller only their own settlement entries', async () => {
    const { supplier: sellerA } = await deliveredOrder();
    const { supplier: sellerB } = await deliveredOrder();

    const response = await authed(sellerB.token).get(`${VENDOR}/settlements?limit=100`);
    expect(response.status).toBe(200);

    const entries = await SettlementLedgerEntry.find({ seller: sellerA.seller._id });
    const foreignIds = entries.map((entry) => entry._id.toString());

    for (const row of response.body.data) {
      expect(foreignIds).not.toContain(row.id);
    }
  });

  it('answers 404 for another affiliate payout', async () => {
    const admin = await adminAccount();
    // Both approved: an applicant holds no affiliate role, and would be
    // refused before ownership was ever asked.
    const owner = await applyAsAffiliate({ displayName: 'Owner' });
    const stranger = await applyAsAffiliate({ displayName: 'Stranger' });
    for (const account of [owner, stranger]) {
      await authed(admin.token)
        .post(`${ADMIN}/affiliates/${account.affiliateId}/review`)
        .send({ decision: 'ACTIVATE' });
    }

    // A payout id that does not belong to the stranger — a well-formed guess.
    const response = await authed(stranger.token).get(
      `${AFFILIATE}/payouts/64b7f2a1c8e4a51234567890`,
    );
    expect(response.status).toBe(404);

    // And the admin route stays closed to them entirely.
    expect((await authed(stranger.token).get(`${ADMIN}/payouts`)).status).toBe(403);
    expect((await authed(admin.token).get(`${ADMIN}/payouts`)).status).toBe(200);
  });

  it('ignores a forged sellerId on an admin payout body', async () => {
    const admin = await adminAccount();
    const { supplier: real } = await deliveredOrder();
    await withDestination(real.token);
    const victim = await approvedSellerAccount();

    const response = await authed(admin.token)
      .post(`${ADMIN}/payouts`)
      .send({
        payeeType: 'SELLER',
        sellerId: real.seller.id,
        // A second, contradictory identity. Only the declared one is read.
        affiliateId: victim.seller.id,
        idempotencyKey: 'admin-forge-0001',
      });

    expect(response.status).toBe(201);
    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.seller.toString()).toBe(real.seller.id);
    expect(payout.affiliate).toBeNull();
  });

  /**
   * TWO LAYERS, and they fail differently on purpose.
   *
   * An operator OBJECT (`status[$ne]=x`) is stripped by the sanitiser before
   * validation ever sees it, so the request succeeds with that filter simply
   * absent — it cannot reach the query as an operator.
   *
   * An operator STRING (`status=$ne`) survives sanitising, because it is just
   * text — and is then refused by the closed enum. Neither route gets an
   * operator into the database.
   */
  it('never lets a NoSQL operator reach the query', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);
    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'injection-00001' });

    const unfiltered = await authed(admin.token).get(`${ADMIN}/payouts?limit=100`);

    // The operator object is stripped: the filter is gone, not applied.
    const injected = await authed(admin.token).get(
      `${ADMIN}/payouts?status[$ne]=NOTHING&sellerId[$gt]=&limit=100`,
    );
    expect(injected.status).toBe(200);
    expect(injected.body.data.length).toBe(unfiltered.body.data.length);

    // The operator string is a literal, and the enum refuses it.
    const literal = await authed(admin.token).get(`${ADMIN}/payouts?status=$ne`);
    expect(literal.status).toBe(422);
  });
});

/* ========================================================================== *
 * K25/K43/K45 — destination and DTO security
 * ========================================================================== */

describe('payout destination security', () => {
  it('never stores or returns a full account number', async () => {
    const { supplier } = await deliveredOrder();
    const saved = await withDestination(supplier.token);

    expect(saved.maskedAccount).toBe('••••9012');
    expect(saved.last4).toBe('9012');
    expect(JSON.stringify(saved)).not.toContain(BANK.accountNumber);

    // Not in the database either — the whole point.
    const PayoutProfile = (await import('../../src/models/PayoutProfile.js')).default;
    const stored = await PayoutProfile.findOne({ seller: supplier.seller._id }).lean();
    expect(JSON.stringify(stored)).not.toContain(BANK.accountNumber);
    expect(stored.accountNumber).toBeUndefined();
  });

  it('requires the account number to be confirmed', async () => {
    const { supplier } = await deliveredOrder();

    const response = await authed(supplier.token)
      .put(`${VENDOR}/payouts/destination`)
      .send({ ...BANK, confirmAccountNumber: '999999999999' });

    expect(response.status).toBe(422);
  });

  it('rejects an invalid IFSC', async () => {
    const { supplier } = await deliveredOrder();

    const response = await authed(supplier.token)
      .put(`${VENDOR}/payouts/destination`)
      .send({ ...BANK, ifsc: 'NOTVALID' });

    expect(response.status).toBe(422);
  });

  it('never leaks the provider beneficiary token to a browser', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);

    const own = await authed(supplier.token).get(`${VENDOR}/payouts/destination`);
    expect(JSON.stringify(own.body)).not.toMatch(/MOCKBENE_/);

    const created = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'token-leak-0001' });

    const adminView = await authed(admin.token).get(
      `${ADMIN}/payouts/${created.body.data.payout.id}`,
    );
    expect(JSON.stringify(adminView.body)).not.toMatch(/MOCKBENE_/);
  });

  it('holds payouts during the destination cooling-off period', async () => {
    await setTerms({ destinationChangeCoolingHours: 24 });
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'cooling-off-001' });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/changed recently/i);
  });

  it('exposes no secret on any financial response', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);

    const responses = await Promise.all([
      authed(supplier.token).get(`${VENDOR}/settlements/balance`),
      authed(supplier.token).get(`${VENDOR}/settlements`),
      authed(admin.token).get(`${ADMIN}/settlements/overview`),
      authed(admin.token).get(`${ADMIN}/settlements/balances`),
    ]);

    const serialised = JSON.stringify(responses.map((response) => response.body));
    for (const forbidden of [
      BANK.accountNumber,
      'PAYOUT_FINGERPRINT_SECRET',
      'fingerprint',
      'providerBeneficiaryId',
      'mongodb',
      'JWT_SECRET',
    ]) {
      expect(serialised).not.toContain(forbidden);
    }
  });
});

/* ========================================================================== *
 * K26 — eligibility policy
 * ========================================================================== */

describe('payout eligibility', () => {
  it('holds payouts for a suspended seller without erasing their earnings', async () => {
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${supplier.seller.id}/suspension`)
      .send({ suspended: true, reason: 'under investigation' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'suspended-0001x' });

    expect(response.status).toBeGreaterThanOrEqual(400);

    // THE money is untouched. Suspension pauses collection, never earnings.
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));

    const entries = await SettlementLedgerEntry.countDocuments({ seller: supplier.seller._id });
    expect(entries).toBe(1);
  });

  /**
   * A SUSPENDED SELLER CANNOT REACH THE SELF-SERVICE ROUTE AT ALL.
   *
   * `requireSellerContext` (Phase B) refuses anything but an APPROVED seller on
   * the whole /vendor surface, so the payout route answers 403 before any
   * settlement policy is consulted. That is the correct order — the account
   * gate is more fundamental than the money gate — and it means
   * `suspendedSellerPayoutsAllowed` governs ADMIN-initiated payouts, which is
   * the only path that reaches a suspended seller's money.
   */
  it('keeps a suspended seller out of the self-service route entirely', async () => {
    await setTerms({ suspendedSellerPayoutsAllowed: true });
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${supplier.seller.id}/suspension`)
      .send({ suspended: true, reason: 'policy test' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'suspend-allowed1' });

    expect(response.status).toBe(403);
  });

  it('lets an admin pay a suspended seller when the policy allows it', async () => {
    await setTerms({ suspendedSellerPayoutsAllowed: true });
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${supplier.seller.id}/suspension`)
      .send({ suspended: true, reason: 'policy test' });

    const response = await authed(admin.token)
      .post(`${ADMIN}/payouts`)
      .send({ payeeType: 'SELLER', sellerId: supplier.seller.id, idempotencyKey: 'admin-susp-0001' });

    expect(response.status).toBe(201);
    expect(response.body.data.payout.amount).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
  });

  it('refuses an admin payout to a suspended seller when the policy does not', async () => {
    await setTerms({ suspendedSellerPayoutsAllowed: false });
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    await authed(admin.token)
      .post(`${ADMIN}/sellers/${supplier.seller.id}/suspension`)
      .send({ suspended: true, reason: 'policy test' });

    const response = await authed(admin.token)
      .post(`${ADMIN}/payouts`)
      .send({ payeeType: 'SELLER', sellerId: supplier.seller.id, idempotencyKey: 'admin-susp-0002' });

    expect(response.status).toBe(409);
    expect(response.body.message).toMatch(/suspended/i);

    // The earnings are still there, untouched.
    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.payable).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
  });

  it('honours the switch closing seller payout requests', async () => {
    await setTerms({ sellerPayoutRequestsOpen: false });
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'requests-closed1' });

    expect(response.status).toBe(409);
  });
});

/* ========================================================================== *
 * K24/K37/K40 — the admin surface
 * ========================================================================== */

describe('admin settlement surface', () => {
  it('reports platform totals computed server-side', async () => {
    const admin = await adminAccount();
    const { gross } = await deliveredOrder();

    const response = await authed(admin.token).get(`${ADMIN}/settlements/overview`);
    expect(response.status).toBe(200);

    const { settlement, payouts } = response.body.data;
    expect(settlement.seller.payable).toBeGreaterThanOrEqual(gross - applyRate(gross, PRODUCT_FEE_BP));
    expect(settlement.platform.feesEarned).toBeGreaterThanOrEqual(applyRate(gross, PRODUCT_FEE_BP));
    expect(payouts).toHaveProperty('SELLER');
    expect(payouts).toHaveProperty('AFFILIATE');
    expect(response.body.data).toHaveProperty('payoutsConfigured');

    // Counts and totals, not documents.
    expect(JSON.stringify(response.body)).not.toContain('referenceKey');
  });

  it('lets an admin pay a seller through the same service', async () => {
    const admin = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    const response = await authed(admin.token)
      .post(`${ADMIN}/payouts`)
      .send({ payeeType: 'SELLER', sellerId: supplier.seller.id, idempotencyKey: 'admin-manual-01' });

    expect(response.status).toBe(201);

    const payout = await Payout.findById(response.body.data.payout.id);
    expect(payout.status).toBe(PAYOUT_STATUS.PAID);
    expect(payout.initiatedByAdmin).toBe(true);
    expect(payout.amount).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('TWO admins triggering the same payout pay once', async () => {
    const adminA = await adminAccount();
    const adminB = await adminAccount();
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    const body = {
      payeeType: 'SELLER',
      sellerId: supplier.seller.id,
      idempotencyKey: 'two-admins-0001',
    };

    const [first, second] = await Promise.all([
      authed(adminA.token).post(`${ADMIN}/payouts`).send(body),
      authed(adminB.token).post(`${ADMIN}/payouts`).send(body),
    ]);

    expect(first.status).toBeLessThan(500);
    expect(second.status).toBeLessThan(500);

    expect(await Payout.countDocuments({ seller: supplier.seller._id })).toBe(1);

    const balance = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(balance.lifetimePaid).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('reports a healthy reconciliation when nothing is stuck', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);
    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'healthy-0000001' });

    const response = await authed(admin.token).get(`${ADMIN}/reconciliation`);
    expect(response.status).toBe(200);
    expect(response.body.data.healthy).toBe(true);
    expect(response.body.data.balanceDrift).toHaveLength(0);
  });

  it('surfaces an unknown payout as a reconciliation exception', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token, { holderName: 'PAYOUTTIMEOUT Ltd' });

    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'exception-00001' });

    const response = await authed(admin.token).get(`${ADMIN}/reconciliation`);
    expect(response.body.data.unknown.length).toBeGreaterThan(0);
    expect(response.body.data.healthy).toBe(false);
  });

  it('runs an idempotent sweep', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const admin = await adminAccount();
    const { orderId, supplier } = await deliveredOrder();

    await SettlementLedgerEntry.updateMany(
      { order: orderId },
      { $set: { releaseAt: new Date(Date.now() - 1000) } },
    );

    const first = await authed(admin.token).post(`${ADMIN}/settlements/sweep`).send({ limit: 100 });
    const second = await authed(admin.token).post(`${ADMIN}/settlements/sweep`).send({ limit: 100 });

    expect(first.body.data.result.released).toBe(1);
    expect(second.body.data.result.released).toBe(0);
    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('lists affiliate payouts on their own path without widening to sellers', async () => {
    const admin = await adminAccount();
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);
    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'seller-only-001' });

    // Even with a contradicting filter, the route forces AFFILIATE.
    const response = await authed(admin.token).get(`${ADMIN}/affiliates/payouts?payeeType=SELLER`);
    expect(response.status).toBe(200);
    for (const payout of response.body.data) {
      expect(payout.payeeType).toBe('AFFILIATE');
    }
  });
});

/* ========================================================================== *
 * K48 — the invariants, stated as assertions
 * ========================================================================== */

describe('financial invariants', () => {
  it('every money field is an integer', async () => {
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);
    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'integers-00001' });

    for (const entry of await SettlementLedgerEntry.find({})) {
      expect(Number.isInteger(entry.amount)).toBe(true);
      expect(entry.amount).toBeGreaterThanOrEqual(0);
    }
    for (const payout of await Payout.find({})) {
      expect(Number.isInteger(payout.amount)).toBe(true);
    }
    for (const balance of await SellerBalance.find({})) {
      for (const field of ['held', 'payable', 'processing', 'lifetimePaid']) {
        expect(Number.isInteger(balance[field]), `${field} must be an integer`).toBe(true);
      }
    }
  });

  it('a payout never exceeds what was payable', async () => {
    const { supplier, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    const payable = gross - applyRate(gross, PRODUCT_FEE_BP);
    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'never-exceeds-1' });

    expect(response.body.data.payout.amount).toBeLessThanOrEqual(payable);
  });

  it('every PAID entry belongs to a payout that succeeded', async () => {
    const { supplier } = await deliveredOrder();
    await withDestination(supplier.token);
    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'paid-proof-001' });

    const paidEntries = await SettlementLedgerEntry.find({ state: LEDGER_STATE.PAID });
    expect(paidEntries.length).toBeGreaterThan(0);

    for (const entry of paidEntries) {
      expect(entry.payout).not.toBeNull();
      const payout = await Payout.findById(entry.payout);
      expect(payout.status).toBe(PAYOUT_STATUS.PAID);
      expect(payout.providerReference).toBeTruthy();
    }
  });

  it('the cached balance equals the ledger after every operation', async () => {
    const admin = await adminAccount();
    const { supplier, paymentId } = await deliveredOrder();
    await withDestination(supplier.token);

    // Earn, pay, refund — the full arc, then check.
    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'arc-payout-001' });
    await authed(admin.token)
      .post(`${ADMIN}/payments/${paymentId}/refund`)
      .send({ reason: 'post-payout refund', idempotencyKey: 'arc-refund-0001' });

    const drift = await settlementService.findBalanceDrift({ limit: 200 });
    expect(drift).toHaveLength(0);
  });

  /**
   * K28's hardest case: a refund AFTER the seller was already paid.
   */
  it('represents a post-payout refund as an explicit recoverable debt', async () => {
    const admin = await adminAccount();
    const { supplier, paymentId, gross } = await deliveredOrder();
    await withDestination(supplier.token);

    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'debt-payout-01' });

    const paid = await SellerBalance.findOne({ seller: supplier.seller._id });
    expect(paid.lifetimePaid).toBe(gross - applyRate(gross, PRODUCT_FEE_BP));

    await authed(admin.token)
      .post(`${ADMIN}/payments/${paymentId}/refund`)
      .send({ reason: 'returned after payout', idempotencyKey: 'debt-refund-001' });

    const after = await SellerBalance.findOne({ seller: supplier.seller._id });

    // NEGATIVE, and that is correct: money already sent is never un-sent.
    expect(after.payable).toBeLessThan(0);

    // And it is explicit rather than a mystery — the DTO names it.
    expect(after.toSellerJSON().recoverable).toBe(-after.payable);
    expect(after.toSellerJSON().available).toBe(0);

    // The reversal entry says why.
    const reversal = await SettlementLedgerEntry.findOne({
      seller: supplier.seller._id,
      type: 'SELLER_REVERSAL',
    });
    expect(reversal).not.toBeNull();
    expect(reversal.metadata.reason).toBeTruthy();

    await assertLedgerMatchesCache(supplier.seller._id);
  });

  it('refuses a payout while a debt is outstanding', async () => {
    const admin = await adminAccount();
    const { supplier, paymentId } = await deliveredOrder();
    await withDestination(supplier.token);

    await authed(supplier.token).post(`${VENDOR}/payouts`).send({ idempotencyKey: 'debt-block-001' });
    await authed(admin.token)
      .post(`${ADMIN}/payments/${paymentId}/refund`)
      .send({ reason: 'refund', idempotencyKey: 'debt-block-ref01' });

    const response = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'debt-block-002' });

    expect(response.status).toBe(400);
    expect(await Payout.countDocuments({ seller: supplier.seller._id, status: PAYOUT_STATUS.PAID })).toBe(1);
  });
});

/* ========================================================================== *
 * K38 — the seller's own reporting
 * ========================================================================== */

describe('seller reporting', () => {
  it('reports every figure traceable to the ledger', async () => {
    const { supplier, gross } = await deliveredOrder();

    const response = await authed(supplier.token).get(`${VENDOR}/settlements/balance`);
    expect(response.status).toBe(200);

    const { balance, terms } = response.body.data;
    const fee = applyRate(gross, PRODUCT_FEE_BP);

    expect(balance.payable).toBe(gross - fee);
    expect(balance.available).toBe(gross - fee);
    expect(balance.lifetime.gross).toBe(gross);
    expect(balance.lifetime.fees).toBe(fee);
    expect(balance.lifetime.net).toBe(gross - fee);

    // The terms are stated where the money is: no commission on product sales.
    expect(terms.platformFeeBasisPoints).toBe(PRODUCT_FEE_BP);
    expect(terms).toHaveProperty('holdDays');
    expect(terms).toHaveProperty('minimumPayoutAmount');
  });

  it('lists a statement with no other seller and no internal ids', async () => {
    const { supplier } = await deliveredOrder();

    const response = await authed(supplier.token).get(`${VENDOR}/settlements`);
    expect(response.status).toBe(200);
    expect(response.body.data.length).toBe(1);

    for (const row of response.body.data) {
      expect(row).toHaveProperty('orderNumber');
      expect(row).not.toHaveProperty('_id');
      // A seller's statement carries no order id, no payment id, no buyer.
      expect(row).not.toHaveProperty('orderId');
      expect(row).not.toHaveProperty('referenceKey');
      expect(row).not.toHaveProperty('sellerId');
    }
  });
});
