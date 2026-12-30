import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import {
  makeSeller,
  makeProduct,
  b2cConfig,
  b2bConfig,
  addressInput,
  rfqDelivery,
} from '../helpers/factories.js';
import {
  CHANNELS,
  ORDER_STATUS,
  PRODUCT_STATUS,
  LEDGER_STATE,
  PAYMENT_TXN_STATUS,
  PAYOUT_STATUS,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Payout from '../../src/models/Payout.js';
import Inventory from '../../src/models/Inventory.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import ReplacementRequest from '../../src/models/ReplacementRequest.js';
import inventoryService from '../../src/services/inventory.service.js';
import settlementService from '../../src/services/settlement.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { retailReleaseOpensAt } from '../../src/domain/sellerEarningsRelease.js';
import { signWebhookBody, signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';
import { __resetMockPayoutProvider } from '../../src/services/payout/providers/mock.provider.js';

/**
 * ==========================================================================
 *  SELLER EARNINGS STAY HELD UNTIL THE REPLACEMENT WINDOW HAS CLOSED
 * ==========================================================================
 *
 * Rule (src/domain/sellerEarningsRelease.js): retail earnings release no
 * earlier than 00:15 IST on delivery date + 8 — the 7-day replacement window
 * plus a 15-minute margin — whatever `sellerHoldDays` says; a longer configured
 * hold still wins. B2B keeps the configured hold alone. Entries written under
 * the old rule are protected at release time without any write to them.
 *
 * Retail orders are paid through the real signed-webhook path; their delivery
 * time is set directly (the delivery flow is tested in the fulfilment suites),
 * and earnings are recorded by calling the service the DELIVERED subscriber
 * calls. The B2B order runs end to end through the real routes.
 */

const VENDOR = '/api/v1/vendor';
const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';
const ADDRESSES = '/api/v1/customer/addresses';
const PAYMENTS = '/api/v1/customer/payments';
const WEBHOOK = '/api/v1/payments/webhook/mock';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const VENDOR_REPLACEMENTS = '/api/v1/vendor/replacements';

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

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

async function setTerms({ sellerHoldDays = 7 } = {}) {
  const settings = await PlatformSetting.current();
  settings.settlement.platformFeeBasisPoints = 1000;
  settings.settlement.sellerHoldDays = sellerHoldDays;
  settings.settlement.minimumPayoutAmount = 0;
  settings.settlement.destinationChangeCoolingHours = 0;
  settings.settlement.sellerPayoutRequestsOpen = true;
  await settings.save();
  platformSettingsService.invalidate();
}

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

async function retailProduct(seller) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C], b2c: b2cConfig() });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { trackInventory: true, 'buckets.ALL.onHand': 100, 'buckets.ALL.available': 100 } },
  );
  return product;
}

/** A retail order for `product`, paid online through the real signed webhook. */
async function paidRetailOrder(product) {
  const customer = await registerAndLogin();
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity: 2 });
  const placed = await authed(customer.token)
    .post(ORDERS)
    .send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  const orderId = placed.body.data.order.id;

  const opened = await authed(customer.token)
    .post(PAYMENTS)
    .send({ orderId, method: 'CARD', idempotencyKey: `hold-${orderId}` });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);

  const payment = await Payment.findById(opened.body.data.payment.paymentId);
  const raw = JSON.stringify({
    id: `evt_hold_${orderId}`,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    reference: 'ref_hold',
    amount: payment.amount,
    currency: payment.currency,
  });
  const hook = await api()
    .post(WEBHOOK)
    .set('Content-Type', 'application/json')
    .set('X-Mock-Signature', signWebhookBody(raw))
    .send(raw);
  expect(hook.status).toBe(200);
  expect((await Payment.findById(payment._id)).status).toBe(PAYMENT_TXN_STATUS.PAID);

  const order = await Order.findById(orderId);
  return { ...customer, orderId, itemId: order.items[0]._id.toString() };
}

/**
 * A paid retail order, delivered at `deliveredAt` (server-side field), with its
 * earnings recorded at `recordedAt` (defaults to the delivery instant).
 */
async function deliveredRetailOrder(product, { deliveredAt = new Date(), recordedAt } = {}) {
  const placed = await paidRetailOrder(product);
  await Order.updateOne(
    { _id: placed.orderId },
    { $set: { status: ORDER_STATUS.DELIVERED, 'fulfillment.deliveredAt': deliveredAt } },
  );
  const earned = await settlementService.recordEarningsForOrder(placed.orderId, {
    now: recordedAt ?? deliveredAt,
  });
  expect(earned.created, JSON.stringify(earned)).toBe(true);
  return { ...placed, deliveredAt };
}

/** A delivered, paid B2B order, through the real routes end to end. */
async function deliveredB2bOrder() {
  const supplier = await sellerAccount();
  const buyer = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(buyer.token).post(ADDRESSES).send(addressInput());
  const quantity = 100;

  const product = await makeProduct({
    seller: supplier.seller,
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
    { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } },
  );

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
    .send({ shippingAddressId: address.body.data.address.id });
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

  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});
  const shipment = await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments`)
    .send({
      idempotencyKey: `k-ship-${orderId}`,
      carrier: 'Blue Dart',
      trackingReference: 'BD-H-1',
    });
  await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});
  // DELIVERED triggers settlement through the real subscriber.
  const delivered = await authed(buyer.token)
    .post(`${BUYER_B2B}/orders/${orderId}/confirm-delivery`)
    .send({});
  expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);

  const order = await Order.findById(orderId);
  expect(order.channel).toBe(CHANNELS.B2B);
  return { supplier, orderId, order };
}

async function requestReplacement(placed) {
  const response = await authed(placed.token)
    .post(`${ORDERS}/${placed.orderId}/replacements`)
    .send({
      itemId: placed.itemId,
      quantity: 1,
      reason: 'DAMAGED',
      description: 'The glass jar arrived cracked and leaking.',
    });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data.replacement;
}

async function moveRequest(seller, replacementId, status, extra = {}) {
  const response = await authed(seller.token)
    .post(`${VENDOR_REPLACEMENTS}/${replacementId}/status`)
    .send({ status, ...extra });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

const entriesOf = (orderId) =>
  SettlementLedgerEntry.find({ order: orderId }).sort({ _id: 1 }).lean();

const allIn = (entries, state) => entries.length > 0 && entries.every((e) => e.state === state);

const netOf = (entries) =>
  entries.reduce((sum, e) => sum + (e.direction === 'CREDIT' ? e.amount : -e.amount), 0);

async function assertLedgerMatchesCache(sellerId) {
  const drift = await settlementService.findBalanceDrift({ limit: 500 });
  const mine = drift.filter((row) => row.sellerId === String(sellerId));
  expect(mine, `balance drifted from the ledger: ${JSON.stringify(mine)}`).toHaveLength(0);
}

/** Make an order's entries look as if written under the old rule. Test DB only. */
async function backdateRelease(orderId, releaseAt) {
  await SettlementLedgerEntry.collection.updateMany(
    { order: new mongoose.Types.ObjectId(String(orderId)) },
    { $set: { releaseAt } },
  );
}

let seller;
let product;

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
  __resetMockPayoutProvider();
  await setTerms({ sellerHoldDays: 7 });
  seller = await sellerAccount();
  product = await retailProduct(seller.seller);
});

/* ========================================================================== *
 * Writing new entries
 * ========================================================================== */

describe('recording retail earnings', () => {
  it('writes HELD entries whose releaseAt is the window release (7-day hold)', async () => {
    const placed = await deliveredRetailOrder(product);
    const entries = await entriesOf(placed.orderId);

    expect(entries).toHaveLength(1); // the earning: no product commission, no fee row
    expect(allIn(entries, LEDGER_STATE.HELD)).toBe(true);
    const expected = retailReleaseOpensAt(placed.deliveredAt).toISOString();
    for (const entry of entries) expect(entry.releaseAt.toISOString()).toBe(expected);
    expect(entries.every((e) => !e.payableAt)).toBe(true);
  });

  it('keeps retail earnings HELD at delivery even with a zero-day hold', async () => {
    await setTerms({ sellerHoldDays: 0 });
    const placed = await deliveredRetailOrder(product);
    const entries = await entriesOf(placed.orderId);

    expect(allIn(entries, LEDGER_STATE.HELD)).toBe(true);
    expect(entries[0].releaseAt.toISOString()).toBe(
      retailReleaseOpensAt(placed.deliveredAt).toISOString(),
    );

    const balance = await SellerBalance.findOne({ seller: seller.seller._id });
    expect(balance.payable).toBe(0);
    expect(balance.held).toBe(netOf(entries));
    await assertLedgerMatchesCache(seller.seller._id);
  });

  it('uses the configured hold when it ends later than the window (10 days)', async () => {
    await setTerms({ sellerHoldDays: 10 });
    const deliveredAt = new Date();
    const placed = await deliveredRetailOrder(product, { deliveredAt });
    const entries = await entriesOf(placed.orderId);

    expect(allIn(entries, LEDGER_STATE.HELD)).toBe(true);
    expect(entries[0].releaseAt.toISOString()).toBe(
      new Date(deliveredAt.getTime() + 10 * DAY).toISOString(),
    );
  });

  it('pays immediately once the window has already closed and the hold is zero', async () => {
    await setTerms({ sellerHoldDays: 0 });
    const deliveredAt = new Date(Date.now() - 10 * DAY);
    const placed = await deliveredRetailOrder(product, { deliveredAt, recordedAt: new Date() });
    expect(allIn(await entriesOf(placed.orderId), LEDGER_STATE.PAYABLE)).toBe(true);
  });

  it('creates nothing for an undelivered or cancelled order', async () => {
    const placed = await paidRetailOrder(product);
    expect(await settlementService.recordEarningsForOrder(placed.orderId)).toMatchObject({
      created: false,
      reason: 'NOT_DELIVERED',
    });

    await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.CANCELLED } });
    expect(await settlementService.recordEarningsForOrder(placed.orderId)).toMatchObject({
      created: false,
      reason: 'NOT_DELIVERED',
    });
    expect(await entriesOf(placed.orderId)).toHaveLength(0);
  });
});

describe('B2B keeps the configured hold', () => {
  it('with a zero-day hold, B2B earnings are still payable immediately', async () => {
    await setTerms({ sellerHoldDays: 0 });
    const { orderId } = await deliveredB2bOrder();
    const entries = await entriesOf(orderId);
    expect(allIn(entries, LEDGER_STATE.PAYABLE)).toBe(true);
    expect(entries.every((e) => e.payableAt)).toBe(true);
  });

  it('with a 7-day hold, B2B releases at written-at + 7 days, ignoring the window', async () => {
    await setTerms({ sellerHoldDays: 7 });
    const { orderId, order, supplier } = await deliveredB2bOrder();
    const entries = await entriesOf(orderId);
    expect(allIn(entries, LEDGER_STATE.HELD)).toBe(true);

    const releaseAt = entries[0].releaseAt;
    const sevenDays = releaseAt.getTime() - entries[0].createdAt.getTime();
    expect(Math.abs(sevenDays - 7 * DAY)).toBeLessThan(5000);
    // Earlier than the retail window release would have been.
    expect(releaseAt.getTime()).toBeLessThan(
      retailReleaseOpensAt(order.fulfillment.deliveredAt).getTime(),
    );

    const early = await settlementService.releaseDueEntries({
      sellerId: supplier.seller._id,
      now: new Date(releaseAt.getTime() - 1),
    });
    expect(early.released).toBe(0);
    const due = await settlementService.releaseDueEntries({
      sellerId: supplier.seller._id,
      now: releaseAt,
    });
    expect(due).toMatchObject({ released: entries.length, windowHeld: 0 });
  });
});

/* ========================================================================== *
 * Releasing
 * ========================================================================== */

describe('releasing retail earnings', () => {
  it('releases exactly at the window release, not one millisecond before', async () => {
    const placed = await deliveredRetailOrder(product);
    const opensAt = retailReleaseOpensAt(placed.deliveredAt);

    const before = await settlementService.releaseDueEntries({
      sellerId: seller.seller._id,
      now: new Date(opensAt.getTime() - 1),
    });
    expect(before.released).toBe(0);
    expect(allIn(await entriesOf(placed.orderId), LEDGER_STATE.HELD)).toBe(true);

    const at = await settlementService.releaseDueEntries({
      sellerId: seller.seller._id,
      now: opensAt,
    });
    expect(at.released).toBe(1);
    expect(allIn(await entriesOf(placed.orderId), LEDGER_STATE.PAYABLE)).toBe(true);
    await assertLedgerMatchesCache(seller.seller._id);
  });

  it('protects an early-dated HELD entry without writing to it, and releases it after the margin', async () => {
    const placed = await deliveredRetailOrder(product);
    const opensAt = retailReleaseOpensAt(placed.deliveredAt);
    // As the old rule with a 3-day hold would have written it.
    const early = new Date(placed.deliveredAt.getTime() + 3 * DAY);
    await backdateRelease(placed.orderId, early);

    const snapshot = await entriesOf(placed.orderId);
    const balanceBefore = await SellerBalance.findOne({ seller: seller.seller._id }).lean();

    for (const now of [
      new Date(early.getTime() + MINUTE),
      new Date(placed.deliveredAt.getTime() + 7 * DAY),
      new Date(opensAt.getTime() - 15 * MINUTE), // the window's own close
      new Date(opensAt.getTime() - 1),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const run = await settlementService.releaseDueEntries({ now });
      expect(run.released).toBe(0);
      expect(run.windowHeld).toBe(1);
      expect(run.withheld).toBe(1);
    }

    // Not a field moved: amounts, dates, state, version.
    expect(await entriesOf(placed.orderId)).toEqual(snapshot);
    expect(await SellerBalance.findOne({ seller: seller.seller._id }).lean()).toEqual(
      balanceBefore,
    );

    // The seller sees the corrected date; the stored one is still the old one.
    const statement = await authed(seller.token).get(`${VENDOR}/settlements`);
    for (const item of statement.body.data) {
      expect(item.holdReason).toBe('REPLACEMENT_WINDOW');
      expect(item.expectedReleaseAt).toBe(opensAt.toISOString());
      expect(new Date(item.releaseAt).toISOString()).toBe(early.toISOString());
    }

    const after = await settlementService.releaseDueEntries({ now: opensAt });
    expect(after).toMatchObject({ released: 1, windowHeld: 0 });
    const released = await entriesOf(placed.orderId);
    expect(allIn(released, LEDGER_STATE.PAYABLE)).toBe(true);
    released.forEach((entry, i) => {
      expect(entry.amount).toBe(snapshot[i].amount);
      expect(entry.releaseAt.toISOString()).toBe(early.toISOString());
    });
    await assertLedgerMatchesCache(seller.seller._id);
  });

  it('a retail order with no deliveredAt falls back to the entry releaseAt', async () => {
    const placed = await deliveredRetailOrder(product);
    await Order.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(placed.orderId) },
      { $unset: { 'fulfillment.deliveredAt': '' } },
    );
    const early = new Date(Date.now() + DAY);
    await backdateRelease(placed.orderId, early);

    const run = await settlementService.releaseDueEntries({
      sellerId: seller.seller._id,
      now: early,
    });
    expect(run).toMatchObject({ released: 1, windowHeld: 0 });
  });

  it('a cancelled order is fully reversed at release, and nothing is left to pay', async () => {
    const placed = await deliveredRetailOrder(product);
    const opensAt = retailReleaseOpensAt(placed.deliveredAt);
    // The cancellation event was lost; the release guard must catch it.
    await Order.updateOne({ _id: placed.orderId }, { $set: { status: ORDER_STATUS.CANCELLED } });

    await settlementService.releaseDueEntries({ sellerId: seller.seller._id, now: opensAt });
    const entries = await entriesOf(placed.orderId);
    expect(entries.length).toBeGreaterThan(1);
    expect(netOf(entries)).toBe(0);

    const balance = await SellerBalance.findOne({ seller: seller.seller._id });
    expect(balance.held + balance.payable).toBe(0);
    await assertLedgerMatchesCache(seller.seller._id);
  });
});

describe('replacement requests', () => {
  it.each(['REQUESTED', 'UNDER_REVIEW'])(
    'a %s request keeps earnings held past the window',
    async (status) => {
      const placed = await deliveredRetailOrder(product);
      const replacement = await requestReplacement(placed);
      if (status !== 'REQUESTED') await moveRequest(seller, replacement.id, status);

      const opensAt = retailReleaseOpensAt(placed.deliveredAt);
      const run = await settlementService.releaseDueEntries({
        now: new Date(opensAt.getTime() + 5 * DAY),
      });
      expect(run.released).toBe(0);
      expect(allIn(await entriesOf(placed.orderId), LEDGER_STATE.HELD)).toBe(true);

      const statement = await authed(seller.token).get(`${VENDOR}/settlements`);
      for (const item of statement.body.data) {
        expect(item.holdReason).toBe('REPLACEMENT_REQUEST');
        expect(item.expectedReleaseAt).toBeNull();
      }
    },
  );

  it.each([
    ['REJECTED', [['REJECTED', { reason: 'Not a manufacturing defect.' }]]],
    [
      'COMPLETED',
      [
        ['APPROVED', {}],
        ['REPLACEMENT_DISPATCHED', {}],
        ['COMPLETED', {}],
      ],
    ],
  ])('a %s request releases only after window + margin, with no deduction', async (_, steps) => {
    const placed = await deliveredRetailOrder(product);
    const before = await entriesOf(placed.orderId);
    const replacement = await requestReplacement(placed);
    for (const [status, extra] of steps) {
      // eslint-disable-next-line no-await-in-loop
      await moveRequest(seller, replacement.id, status, extra);
    }

    const opensAt = retailReleaseOpensAt(placed.deliveredAt);
    const early = await settlementService.releaseDueEntries({
      now: new Date(opensAt.getTime() - 1),
    });
    expect(early.released).toBe(0);

    const due = await settlementService.releaseDueEntries({ now: opensAt });
    expect(due.released).toBe(1);

    const after = await entriesOf(placed.orderId);
    // No adjustment entries, and the amounts are the ones written at delivery.
    expect(after.map((e) => [e.type, e.amount])).toEqual(before.map((e) => [e.type, e.amount]));
    expect(allIn(after, LEDGER_STATE.PAYABLE)).toBe(true);
    await assertLedgerMatchesCache(seller.seller._id);
  });

  it('honours a request created after the release query ran (per-order recheck)', async () => {
    const placed = await deliveredRetailOrder(product);
    await requestReplacement(placed);

    // The query's snapshot of active requests predates the request.
    const spy = vi.spyOn(ReplacementRequest, 'find').mockImplementationOnce(() => ({
      select: () => ({ lean: async () => [] }),
    }));
    try {
      const run = await settlementService.releaseDueEntries({
        now: new Date(retailReleaseOpensAt(placed.deliveredAt).getTime() + DAY),
      });
      expect(run.examined).toBe(1);
      expect(run.released).toBe(0);
      expect(run.withheld).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(allIn(await entriesOf(placed.orderId), LEDGER_STATE.HELD)).toBe(true);
  });
});

/* ========================================================================== *
 * Already-released money and races
 * ========================================================================== */

describe('existing PAYABLE entries and concurrency', () => {
  it('leaves already-PAYABLE entries exactly as they are', async () => {
    const placed = await deliveredRetailOrder(product);
    // As the old rule with a zero-day hold would have left them: PAYABLE at delivery.
    await SettlementLedgerEntry.collection.updateMany(
      { order: new mongoose.Types.ObjectId(placed.orderId) },
      { $set: { state: LEDGER_STATE.PAYABLE, payableAt: placed.deliveredAt } },
    );
    await settlementService.recomputeBalance(seller.seller._id);
    const snapshot = await entriesOf(placed.orderId);
    expect(allIn(snapshot, LEDGER_STATE.PAYABLE)).toBe(true);

    const opensAt = retailReleaseOpensAt(placed.deliveredAt);
    for (const now of [new Date(), opensAt, new Date(opensAt.getTime() + DAY)]) {
      // eslint-disable-next-line no-await-in-loop
      const run = await settlementService.releaseDueEntries({ now });
      expect(run.examined).toBe(0);
    }
    const balance = await authed(seller.token).get(`${VENDOR}/settlements/balance`);
    expect(balance.status).toBe(200);
    expect(balance.body.data.hold).toEqual({ total: 0, nextReleaseAt: null, byReason: [] });
    const statement = await authed(seller.token).get(`${VENDOR}/settlements`);
    for (const item of statement.body.data) {
      expect(item.state).toBe(LEDGER_STATE.PAYABLE);
      expect(item.holdReason).toBeNull();
      expect(item.expectedReleaseAt).toBeNull();
    }

    expect(await entriesOf(placed.orderId)).toEqual(snapshot);
    await assertLedgerMatchesCache(seller.seller._id);
  });

  it('two concurrent releases promote each entry once and keep the balance right', async () => {
    const one = await deliveredRetailOrder(product);
    const two = await deliveredRetailOrder(product);
    // One normal, one early-dated.
    await backdateRelease(two.orderId, new Date(two.deliveredAt.getTime() + DAY));
    const opensAt = retailReleaseOpensAt(two.deliveredAt);
    const later = new Date(
      Math.max(opensAt.getTime(), retailReleaseOpensAt(one.deliveredAt).getTime()),
    );

    const [a, b] = await Promise.all([
      settlementService.releaseDueEntries({ now: later }),
      settlementService.releaseDueEntries({ now: later }),
    ]);
    expect(a.released + b.released).toBe(2);

    const entries = [...(await entriesOf(one.orderId)), ...(await entriesOf(two.orderId))];
    expect(allIn(entries, LEDGER_STATE.PAYABLE)).toBe(true);
    const balance = await SellerBalance.findOne({ seller: seller.seller._id });
    expect(balance.held).toBe(0);
    expect(balance.payable).toBe(netOf(entries));
    expect(a.amount + b.amount).toBe(netOf(entries));
    await assertLedgerMatchesCache(seller.seller._id);
  });

  it('two concurrent payout requests: only one claims the released money', async () => {
    const placed = await deliveredRetailOrder(product, {
      deliveredAt: new Date(Date.now() - 9 * DAY),
    });
    const destination = await authed(seller.token).put(`${VENDOR}/payouts/destination`).send(BANK);
    expect(destination.status, JSON.stringify(destination.body)).toBe(200);

    const responses = await Promise.all(
      ['hold-race-key-000001', 'hold-race-key-000002'].map((idempotencyKey) =>
        authed(seller.token).post(`${VENDOR}/payouts`).send({ idempotencyKey }),
      ),
    );
    for (const response of responses) expect(response.status).toBeLessThan(500);
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);

    const payouts = await Payout.find({ seller: seller.seller._id });
    expect(payouts).toHaveLength(1);
    expect(payouts[0].status).toBe(PAYOUT_STATUS.PAID);
    const entries = await entriesOf(placed.orderId);
    expect(payouts[0].amount).toBe(netOf(entries));
    expect(entries.every((e) => String(e.payout) === String(payouts[0]._id))).toBe(true);
    await assertLedgerMatchesCache(seller.seller._id);
  });
});

/* ========================================================================== *
 * What the seller sees
 * ========================================================================== */

describe('seller dashboard: hold block and statement', () => {
  it('splits the held total by reason and dates every held line', async () => {
    const requested = await deliveredRetailOrder(product);
    await requestReplacement(requested);
    const windowed = await deliveredRetailOrder(product);
    await setTerms({ sellerHoldDays: 10 });
    const longHold = await deliveredRetailOrder(product);

    const response = await authed(seller.token).get(`${VENDOR}/settlements/balance`);
    expect(response.status).toBe(200);
    const { balance, hold, terms } = response.body.data;

    expect(terms).toMatchObject({
      holdDays: 10,
      replacementWindowDays: 7,
      releaseMarginMinutes: 15,
    });

    const nets = {
      REPLACEMENT_REQUEST: netOf(await entriesOf(requested.orderId)),
      REPLACEMENT_WINDOW: netOf(await entriesOf(windowed.orderId)),
      HOLD_PERIOD: netOf(await entriesOf(longHold.orderId)),
    };
    const windowAt = retailReleaseOpensAt(windowed.deliveredAt).toISOString();
    const longAt = (await entriesOf(longHold.orderId))[0].releaseAt.toISOString();

    expect(hold.total).toBe(balance.held);
    expect(hold.total).toBe(nets.REPLACEMENT_REQUEST + nets.REPLACEMENT_WINDOW + nets.HOLD_PERIOD);
    expect(hold.nextReleaseAt).toBe(windowAt);
    expect(hold.byReason).toEqual([
      {
        reason: 'REPLACEMENT_REQUEST',
        amount: nets.REPLACEMENT_REQUEST,
        entries: 1,
        nextReleaseAt: null,
      },
      {
        reason: 'REPLACEMENT_WINDOW',
        amount: nets.REPLACEMENT_WINDOW,
        entries: 1,
        nextReleaseAt: windowAt,
      },
      { reason: 'HOLD_PERIOD', amount: nets.HOLD_PERIOD, entries: 1, nextReleaseAt: longAt },
    ]);

    const statement = await authed(seller.token).get(`${VENDOR}/settlements?limit=50`);
    expect(statement.status).toBe(200);
    const byOrder = new Map();
    for (const item of statement.body.data) byOrder.set(item.orderNumber, item);
    const numberOf = async (placed) => (await Order.findById(placed.orderId)).orderNumber;

    const expectLine = async (placed, holdReason, expectedReleaseAt) => {
      const number = await numberOf(placed);
      const lines = statement.body.data.filter((item) => item.orderNumber === number);
      expect(lines).toHaveLength(1);
      for (const line of lines) {
        expect(line).toMatchObject({ state: 'HELD', holdReason, expectedReleaseAt });
        // The existing statement fields are all still there.
        for (const key of ['id', 'type', 'direction', 'amount', 'signedAmount', 'releaseAt']) {
          expect(line).toHaveProperty(key);
        }
      }
    };
    await expectLine(requested, 'REPLACEMENT_REQUEST', null);
    await expectLine(windowed, 'REPLACEMENT_WINDOW', windowAt);
    await expectLine(longHold, 'HOLD_PERIOD', longAt);

    // The history alias answers the same.
    const history = await authed(seller.token).get(`${VENDOR}/settlements/history?limit=50`);
    expect(history.body.data).toEqual(statement.body.data);
  });

  it("a seller cannot see another seller's hold data", async () => {
    const mine = await deliveredRetailOrder(product);
    await requestReplacement(mine);

    const other = await sellerAccount();
    const empty = await authed(other.token).get(`${VENDOR}/settlements/balance`);
    expect(empty.status).toBe(200);
    expect(empty.body.data.hold).toEqual({ total: 0, nextReleaseAt: null, byReason: [] });
    const emptyStatement = await authed(other.token).get(`${VENDOR}/settlements`);
    expect(emptyStatement.body.data).toEqual([]);

    const otherProduct = await retailProduct(other.seller);
    const theirs = await deliveredRetailOrder(otherProduct);

    const response = await authed(other.token).get(`${VENDOR}/settlements/balance`);
    const net = netOf(await entriesOf(theirs.orderId));
    expect(response.body.data.hold).toEqual({
      total: net,
      nextReleaseAt: retailReleaseOpensAt(theirs.deliveredAt).toISOString(),
      byReason: [
        {
          reason: 'REPLACEMENT_WINDOW',
          amount: net,
          entries: 1,
          nextReleaseAt: retailReleaseOpensAt(theirs.deliveredAt).toISOString(),
        },
      ],
    });
    const statement = await authed(other.token).get(`${VENDOR}/settlements`);
    const ownNumber = (await Order.findById(theirs.orderId)).orderNumber;
    expect(statement.body.data.every((item) => item.orderNumber === ownNumber)).toBe(true);
    // The other seller's active request does not leak into this seller's reasons.
    expect(statement.body.data.every((item) => item.holdReason === 'REPLACEMENT_WINDOW')).toBe(
      true,
    );
  });
});
