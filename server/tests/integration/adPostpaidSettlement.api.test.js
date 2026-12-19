import { describe, it, expect, beforeEach } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput, rfqDelivery } from '../helpers/factories.js';
import {
  CHANNELS,
  PRODUCT_STATUS,
  CAMPAIGN_STATUS,
  CAMPAIGN_TARGET,
  AD_EVENT_TYPE,
  AD_PRICING_MODEL,
  LEDGER_ENTRY_TYPE,
  LEDGER_DIRECTION,
  LEDGER_STATE,
  PAYEE_TYPE,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import SponsoredCampaign from '../../src/models/SponsoredCampaign.js';
import AdEvent from '../../src/models/AdEvent.js';
import inventoryService from '../../src/services/inventory.service.js';
import settlementService from '../../src/services/settlement.service.js';
import adServingService from '../../src/services/adServing.service.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { signResult } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  ADVERTISING IS POSTPAID, SO IT HAS TO BE COLLECTIBLE
 * ==========================================================================
 *
 * A campaign declares a budget and pays nothing up front. Every billable click
 * is therefore credit extended to the seller — and until now the charge
 * stopped at two counters, `SponsoredCampaign.spend` and `AdEvent.charge`.
 * Neither is money. A seller could run a thousand rupees of advertising and
 * their payout would be a thousand rupees larger than it should be, with
 * nothing in the financial records to say otherwise.
 *
 * The fix books the charge where every other obligation in this system lives:
 * an append-only DEBIT on the settlement ledger, in PAYABLE, against the
 * seller. `PLATFORM_FEE` is the precedent and the shape is identical, which is
 * why the payout arithmetic needed no change at all — `recomputeBalance` nets
 * by STATE without inspecting the type, and `claimSellerEntries` already takes
 * debits alongside credits and sends the net.
 *
 * The claim these tests exist to prove is the last one, not the first: not
 * "a ledger row exists" but "the seller is actually paid less".
 */

const VENDOR_ADS = '/api/v1/vendor/ads';
const ADMIN_ADS = '/api/v1/admin/ads';
const ADS = '/api/v1/ads';
const VENDOR = '/api/v1/vendor';
const BUYER = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const PAYMENTS = '/api/v1/customer/payments';
const ADDRESSES = '/api/v1/customer/addresses';
const DAY = 24 * 60 * 60 * 1000;

const BANK = Object.freeze({
  accountHolderName: 'Test Traders Pvt Ltd',
  accountNumber: '123456789012',
  confirmAccountNumber: '123456789012',
  ifsc: 'HDFC0001234',
  bankName: 'HDFC Bank',
});

/* -------------------------------------------------------------------------- *
 * Fixtures
 * -------------------------------------------------------------------------- */

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function sellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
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
  return product;
}

/** A CPC campaign, approved and serving. */
async function liveCampaign(supplier, product, overrides = {}) {
  const created = await authed(supplier.token)
    .post(`${VENDOR_ADS}/campaigns`)
    .send({
      name: 'Postpaid',
      targetType: CAMPAIGN_TARGET.PRODUCT,
      productId: product.id,
      budget: toMinor('1000.00'),
      bidAmount: toMinor('10.00'),
      pricingModel: AD_PRICING_MODEL.CPC,
      startAt: new Date(Date.now() - DAY),
      endAt: new Date(Date.now() + 7 * DAY),
      ...overrides,
    });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const campaignId = created.body.data.campaign.id;

  await authed(supplier.token).post(`${VENDOR_ADS}/campaigns/${campaignId}/submit`).send({});
  const token = await adminToken();
  const approved = await authed(token).post(`${ADMIN_ADS}/campaigns/${campaignId}/approve`).send({});
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);

  return campaignId;
}

const servePlacement = async () => {
  const res = await api().get(`${ADS}/sponsored`);
  return res.body.data.sponsored[0]?.placement ?? null;
};

const clickOnce = async () => {
  const placement = await servePlacement();
  if (!placement) return null;
  return api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });
};

/** A seller with a live campaign, ready to be clicked. */
async function advertisingSeller(overrides = {}) {
  const supplier = await sellerAccount();
  const product = await retailProduct(supplier.seller);
  const campaignId = await liveCampaign(supplier, product, overrides);
  return { supplier, product, campaignId };
}

/* --- a real earned balance, so netting can be proved against real money --- */

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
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
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': 5000, 'buckets.ALL.available': 5000 } },
  );
  return product;
}

/** Take one order all the way to DELIVERED, which is what books an earning. */
async function deliveredOrderFor(supplier, { quantity = 100, unitPrice = toMinor('92.00') } = {}) {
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
    .send({ idempotencyKey: `k-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-AD-1' });
  await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});
  await authed(buyer.token).post(`${BUYER}/orders/${orderId}/confirm-delivery`).send({});

  return orderId;
}

/** Register a verified payout destination through the real endpoint. */
async function withDestination(token) {
  const response = await authed(token).put(`${VENDOR}/payouts/destination`).send(BANK);
  expect(response.status, `destination fixture failed: ${JSON.stringify(response.body)}`).toBe(200);
  return response.body.data.destination;
}

/**
 * Settle without a hold window, so an earning is PAYABLE the moment it is
 * booked. The hold is real and tested elsewhere; here it would only park the
 * credit in HELD and hide the netting this file exists to prove.
 */
async function settleImmediately() {
  const settings = await PlatformSetting.current();
  settings.settlement.sellerHoldDays = 0;
  settings.settlement.minimumPayoutAmount = 0;
  settings.settlement.destinationChangeCoolingHours = 0;
  settings.settlement.sellerPayoutRequestsOpen = true;
  await settings.save();
  platformSettingsService.invalidate();
}

beforeEach(async () => {
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
  await settleImmediately();
});

/* -------------------------------------------------------------------------- *
 * Reading the records
 * -------------------------------------------------------------------------- */

const adDebitsFor = (sellerId) =>
  SettlementLedgerEntry.find({ seller: sellerId, type: LEDGER_ENTRY_TYPE.AD_SPEND });

const payableOf = async (sellerId) =>
  (await SellerBalance.findOne({ seller: sellerId }))?.payable ?? 0;

/** The ledger's own answer, independent of the cache. */
async function ledgerPayable(sellerId) {
  const rows = await SettlementLedgerEntry.find({
    seller: sellerId,
    state: LEDGER_STATE.PAYABLE,
  });
  return rows.reduce(
    (sum, row) => sum + (row.direction === LEDGER_DIRECTION.CREDIT ? row.amount : -row.amount),
    0,
  );
}

/* ========================================================================== *
 * 1. A billable click becomes money owed
 * ========================================================================== */

describe('a successful advertising charge', () => {
  it('books exactly one AD_SPEND debit for the amount charged', async () => {
    const { supplier, campaignId } = await advertisingSeller();
    const before = await payableOf(supplier.seller._id);

    const reported = await clickOnce();
    expect(reported.status).toBe(200);

    const events = await AdEvent.find({ campaign: campaignId });
    const debits = await adDebitsFor(supplier.seller._id);

    // THE REGRESSION: there was no debit at all, and payable never moved.
    expect(debits).toHaveLength(1);
    expect(debits[0].amount).toBe(events[0].charge);
    expect(debits[0].amount).toBe(toMinor('10.00'));
    expect(debits[0].direction).toBe(LEDGER_DIRECTION.DEBIT);
    expect(debits[0].payeeType).toBe(PAYEE_TYPE.SELLER);
    expect(debits[0].state).toBe(LEDGER_STATE.PAYABLE);
    expect(String(debits[0].campaign)).toBe(campaignId);
    expect(String(debits[0].adEvent)).toBe(String(events[0]._id));

    // And the seller's position moved by exactly that.
    expect(await payableOf(supplier.seller._id)).toBe(before - events[0].charge);
    expect(await ledgerPayable(supplier.seller._id)).toBe(await payableOf(supplier.seller._id));
  });

  it('books one debit per legitimate click', async () => {
    const { supplier } = await advertisingSeller();

    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await clickOnce();
    }

    const debits = await adDebitsFor(supplier.seller._id);
    expect(debits).toHaveLength(3);
    expect(debits.reduce((s, d) => s + d.amount, 0)).toBe(toMinor('30.00'));
    expect(await payableOf(supplier.seller._id)).toBe(-toMinor('30.00'));
  });

  it('agrees with the campaign’s own spend counter', async () => {
    const { supplier, campaignId } = await advertisingSeller();
    await clickOnce();
    await clickOnce();

    const campaign = await SponsoredCampaign.findById(campaignId);
    const debits = await adDebitsFor(supplier.seller._id);
    expect(debits.reduce((s, d) => s + d.amount, 0)).toBe(campaign.spend);
  });

  it('writes the charge to the audit trail', async () => {
    const { supplier, campaignId } = await advertisingSeller();
    await clickOnce();

    const { default: AuditLog } = await import('../../src/models/AuditLog.js');
    const entries = await AuditLog.find({ action: 'CAMPAIGN_CHARGED' });
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(String(entries[0].resourceId)).toBe(campaignId);
    expect(supplier.seller._id).toBeTruthy();
  });
});

/* ========================================================================== *
 * 2. THE POINT: the seller is actually paid less
 * ========================================================================== */

describe('the payout a seller actually receives', () => {
  it('is reduced by their advertising spend', async () => {
    const supplier = await sellerAccount();
    const product = await retailProduct(supplier.seller);

    // Real earnings, from a real delivered order.
    await deliveredOrderFor(supplier);
    const earnedPayable = await payableOf(supplier.seller._id);
    expect(earnedPayable).toBeGreaterThan(0);

    // Then real advertising.
    await liveCampaign(supplier, product);
    await clickOnce();
    await clickOnce();

    const adSpend = (await adDebitsFor(supplier.seller._id)).reduce((s, d) => s + d.amount, 0);
    expect(adSpend).toBe(toMinor('20.00'));

    // payable BEFORE − advertising debit = payable AFTER. No hardcoded figures.
    const afterPayable = await payableOf(supplier.seller._id);
    expect(afterPayable).toBe(earnedPayable - adSpend);
    expect(await ledgerPayable(supplier.seller._id)).toBe(afterPayable);

    // And the money that actually leaves is that net figure.
    await withDestination(supplier.token);
    const payout = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'ad-netting-000001' });

    expect(payout.status, JSON.stringify(payout.body)).toBe(201);
    expect(payout.body.data.payout.amount).toBe(earnedPayable - adSpend);

    // The ad debit was claimed by that payout, not left behind.
    const claimed = await SettlementLedgerEntry.find({
      seller: supplier.seller._id,
      type: LEDGER_ENTRY_TYPE.AD_SPEND,
    });
    expect(claimed.every((row) => row.payout)).toBe(true);
    expect(await payableOf(supplier.seller._id)).toBe(0);
  });

  it('leaves a recoverable debt when advertising outruns earnings', async () => {
    const { supplier } = await advertisingSeller();
    await clickOnce();

    // No sales at all: the seller simply owes for the advertising.
    expect(await payableOf(supplier.seller._id)).toBe(-toMinor('10.00'));
    expect(await ledgerPayable(supplier.seller._id)).toBe(-toMinor('10.00'));
  });
});

/* ========================================================================== *
 * 3. Never twice
 * ========================================================================== */

describe('idempotency', () => {
  it('does not debit again when the same placement is replayed', async () => {
    const { supplier } = await advertisingSeller();
    const placement = await servePlacement();

    const first = await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });
    const second = await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });
    const third = await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });

    expect(first.body.data.recorded).toBe(true);
    expect(second.body.data.recorded).toBe(false);
    expect(third.body.data.recorded).toBe(false);

    expect(await adDebitsFor(supplier.seller._id)).toHaveLength(1);
    expect(await payableOf(supplier.seller._id)).toBe(-toMinor('10.00'));
  });

  it('debits once when the same placement is reported concurrently', async () => {
    const { supplier } = await advertisingSeller();
    const placement = await servePlacement();

    await Promise.all(
      Array.from({ length: 6 }, () =>
        api()
          .post(`${ADS}/events`)
          .send({ type: AD_EVENT_TYPE.CLICK, placement })
          .catch(() => null),
      ),
    );

    expect(await adDebitsFor(supplier.seller._id)).toHaveLength(1);
    expect(await payableOf(supplier.seller._id)).toBe(-toMinor('10.00'));
  });

  it('refuses a second debit for the same event id at the service boundary', async () => {
    const { supplier, campaignId } = await advertisingSeller();
    await clickOnce();

    const events = await AdEvent.find({ campaign: campaignId });
    const replay = await settlementService.recordAdSpend({
      sellerId: supplier.seller._id,
      campaignId,
      adEventId: events[0]._id,
      eventId: events[0].eventId,
      amount: events[0].charge,
    });

    expect(replay.changed).toBe(false);
    expect(replay.reason).toBe('ALREADY_RECORDED');
    expect(await adDebitsFor(supplier.seller._id)).toHaveLength(1);
  });
});

/* ========================================================================== *
 * 4. What must never produce a debit
 * ========================================================================== */

describe('nothing to charge means nothing to owe', () => {
  it('a forged signature debits nothing', async () => {
    const { supplier } = await advertisingSeller();
    const placement = await servePlacement();

    const forged = await api()
      .post(`${ADS}/events`)
      .send({ type: AD_EVENT_TYPE.CLICK, placement: { ...placement, signature: 'f'.repeat(64) } });

    expect(forged.status).toBe(401);
    expect(await adDebitsFor(supplier.seller._id)).toHaveLength(0);
    expect(await payableOf(supplier.seller._id)).toBe(0);
  });

  it('an impression debits nothing under CPC', async () => {
    const { supplier } = await advertisingSeller();
    const placement = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.IMPRESSION, placement });

    expect(await adDebitsFor(supplier.seller._id)).toHaveLength(0);
    expect(await payableOf(supplier.seller._id)).toBe(0);
  });

  it('a click the budget cannot cover debits nothing', async () => {
    const { supplier } = await advertisingSeller({
      budget: toMinor('10.00'),
      bidAmount: toMinor('10.00'),
    });

    const first = await servePlacement();
    const second = await servePlacement();

    await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement: first });
    // The budget is gone; this one is recorded but cannot be charged.
    if (second) {
      await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement: second });
    }

    const debits = await adDebitsFor(supplier.seller._id);
    expect(debits).toHaveLength(1);
    expect(await payableOf(supplier.seller._id)).toBe(-toMinor('10.00'));
  });

  it('a cancelled campaign stops producing debits, and keeps the old ones', async () => {
    const { supplier, campaignId } = await advertisingSeller();
    await clickOnce();
    const placement = await servePlacement();

    await authed(supplier.token).post(`${VENDOR_ADS}/campaigns/${campaignId}/end`).send({});
    expect((await SponsoredCampaign.findById(campaignId)).status).toBe(CAMPAIGN_STATUS.ENDED);

    if (placement) {
      await api().post(`${ADS}/events`).send({ type: AD_EVENT_TYPE.CLICK, placement });
    }

    // History is not erased by ending a campaign, and nothing new is added.
    const debits = await adDebitsFor(supplier.seller._id);
    expect(debits).toHaveLength(1);
    expect(await payableOf(supplier.seller._id)).toBe(-toMinor('10.00'));
  });

  it('a campaign that never served debits nothing', async () => {
    const supplier = await sellerAccount();
    const product = await retailProduct(supplier.seller);
    await liveCampaign(supplier, product, { startAt: new Date(Date.now() + DAY) });

    expect(await adDebitsFor(supplier.seller._id)).toHaveLength(0);
    expect(await payableOf(supplier.seller._id)).toBe(0);
  });
});

/* ========================================================================== *
 * 5. Append-only, like every other financial row
 * ========================================================================== */

describe('an advertising debit is history', () => {
  it('cannot be edited', async () => {
    const { supplier } = await advertisingSeller();
    await clickOnce();
    const [debit] = await adDebitsFor(supplier.seller._id);

    await expect(
      SettlementLedgerEntry.updateOne({ _id: debit._id }, { $set: { amount: 1 } }),
    ).rejects.toThrow(/immutable/i);

    expect((await SettlementLedgerEntry.findById(debit._id)).amount).toBe(toMinor('10.00'));
  });

  it('cannot be deleted', async () => {
    const { supplier } = await advertisingSeller();
    await clickOnce();
    const [debit] = await adDebitsFor(supplier.seller._id);

    await expect(SettlementLedgerEntry.deleteOne({ _id: debit._id })).rejects.toThrow(
      /never deleted/i,
    );
  });
});

/* ========================================================================== *
 * 6. The order side is untouched
 * ========================================================================== */

describe('order settlement still behaves exactly as before', () => {
  it('still books a seller earning and a platform fee on delivery', async () => {
    const supplier = await sellerAccount();
    await deliveredOrderFor(supplier);

    const rows = await SettlementLedgerEntry.find({ seller: supplier.seller._id });
    const types = rows.map((r) => r.type).sort();
    expect(types).toEqual([LEDGER_ENTRY_TYPE.PLATFORM_FEE, LEDGER_ENTRY_TYPE.SELLER_EARNING]);
    expect(await payableOf(supplier.seller._id)).toBeGreaterThan(0);
  });

  it('still pays out the full earned balance when no advertising ran', async () => {
    const supplier = await sellerAccount();
    await deliveredOrderFor(supplier);
    const payable = await payableOf(supplier.seller._id);

    await withDestination(supplier.token);
    const payout = await authed(supplier.token)
      .post(`${VENDOR}/payouts`)
      .send({ idempotencyKey: 'no-ads-000001' });

    expect(payout.status).toBe(201);
    expect(payout.body.data.payout.amount).toBe(payable);
  });
});
