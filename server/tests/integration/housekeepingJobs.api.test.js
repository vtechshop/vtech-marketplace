import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig, addressInput } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_DISPLAY_STATUS,
  CHANNELS,
  COMMISSION_STATUS,
  LEDGER_STATE,
  ORDER_STATUS,
  PRODUCT_STATUS,
  REFERRAL_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Payout from '../../src/models/Payout.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation, { RESERVATION_STATUS } from '../../src/models/InventoryReservation.js';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import Commission from '../../src/models/Commission.js';
import Referral from '../../src/models/Referral.js';
import Notification from '../../src/models/Notification.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import SellerBalance from '../../src/models/SellerBalance.js';
import SettlementLedgerEntry from '../../src/models/SettlementLedgerEntry.js';
import SponsoredCampaign from '../../src/models/SponsoredCampaign.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import inventoryService from '../../src/services/inventory.service.js';
import settlementService from '../../src/services/settlement.service.js';
import commissionService from '../../src/services/commission.service.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { registerDomainSubscribers } from '../../src/domain/subscribers.js';
import { __unregisterAffiliateSubscribers } from '../../src/services/affiliate.subscribers.js';
import { __unregisterSettlementSubscribers } from '../../src/services/settlement.subscribers.js';
import { __unregisterNotificationSubscribers } from '../../src/services/notification.subscribers.js';
import * as housekeeping from '../../src/maintenance/housekeeping.js';
import * as adsScript from '../../scripts/ads-housekeeping.js';
import * as auctionScript from '../../scripts/auction-housekeeping.js';
import * as affiliateScript from '../../scripts/affiliate-housekeeping.js';
import { signResult, signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import { PROVIDER_OUTCOME } from '../../src/services/payment/provider.contract.js';

/**
 * ==========================================================================
 *  PHASE 1, TASK 1 — WHAT ONE HOUSEKEEPING RUN DOES TO REAL RECORDS
 * ==========================================================================
 *
 * Real routes and a real (in-memory) database. Three things are proven:
 *
 *   1. A RENDER CRON PROCESS NOW NOTIFIES. A cron process never loads `app.js`,
 *      so it had no event subscribers and every event it emitted reached
 *      nobody. `asACronProcess()` reproduces that process — every subscriber
 *      unregistered — and the script's run function is then shown to create the
 *      notifications anyway, because it registers them itself.
 *
 *   2. OVERLAP IS HARMLESS. During the transition the in-process scheduler and
 *      the existing crons run the same functions, possibly at the same moment,
 *      and an admin can press the button too. Running them concurrently creates
 *      no second award, booking, payable promotion, ledger release, payout or
 *      notification.
 *
 *   3. THE NEWLY SCHEDULED SWEEPS DO THEIR JOB ON A QUIET PLATFORM — a stock
 *      hold is released without anybody placing another order, settlement is
 *      released without anybody opening a page, referrals expire in bounded
 *      batches — and a run cut short is completed by the next.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ADMIN = '/api/v1/admin';
const AFFILIATE = '/api/v1/affiliate';
const ADDRESSES = '/api/v1/customer/addresses';
const CART = '/api/v1/customer/cart';
const ORDERS = '/api/v1/customer/orders';
const PAYMENTS = '/api/v1/customer/payments';
const BUYER_B2B = '/api/v1/customer/b2b';
const VENDOR_B2B = '/api/v1/vendor/b2b';
const BOOKINGS = '/api/v1/vendor/ad-bookings';
const ADMIN_BOOKINGS = '/api/v1/admin/ad-bookings';
const SPACE_WEBHOOK = '/api/v1/ad-space/payments/webhook/mock';

/**
 * The process a Render cron runs: no `app.js`, so no subscribers at all. The
 * test file imported `app.js` (through the API helper), so they are taken away
 * here and put back after every test.
 */
function asACronProcess() {
  __unregisterNotificationSubscribers();
  __unregisterSettlementSubscribers();
  __unregisterAffiliateSubscribers();
}

afterEach(() => {
  registerDomainSubscribers();
});

const notifications = (recipient, type) => Notification.find({ recipient, type }).lean();

/* -------------------------------------------------------------------------- *
 * Accounts and catalogue
 * -------------------------------------------------------------------------- */

async function promoted(roles) {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { roles } });
  const login = await api().post('/api/v1/auth/login').send({ email: account.email, password: account.password });
  return { ...account, token: login.body.data.accessToken };
}
const adminAccount = () => promoted([ROLES.ADMIN]);

async function sellerAccount(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id }, ...(businessName && { businessName }) });
  return { ...account, seller };
}

async function stocked(product, units) {
  const inventory = await inventoryService.ensureFor(product._id);
  await Inventory.updateOne(
    { _id: inventory._id },
    { $set: { 'buckets.ALL.onHand': units, 'buckets.ALL.available': units } },
  );
}

async function retailProduct({ stock = 50 } = {}) {
  const { seller } = await makeSeller();
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('500.00'), retailPrice: toMinor('500.00'), offerPrice: undefined }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product, stock);
  return product;
}

async function wholesaleProduct(seller, { stock = 5000 } = {}) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2B],
    b2b: b2bConfig({ wholesalePrice: toMinor('100.00'), moq: 10, taxRateBasisPoints: 1800, tierPrices: [] }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  await stocked(product, stock);
  return product;
}

const available = async (product) => (await Inventory.findOne({ product: product._id })).buckets.ALL.available;

async function payThroughMock(token, orderId) {
  const initiated = await authed(token).post(PAYMENTS).send({ orderId, method: 'UPI' });
  expect(initiated.status, JSON.stringify(initiated.body)).toBeLessThan(300);
  const payment = await Payment.findById(initiated.body.data.payment.paymentId);
  await authed(token)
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
}

/** A placed, unpaid retail order — its stock is HELD. */
async function placedRetailOrder(customer, product, quantity = 2) {
  const address = await authed(customer.token).post(ADDRESSES).send(addressInput());
  await authed(customer.token).post(`${CART}/items`).send({ productId: product.id, quantity });
  const placed = await authed(customer.token).post(ORDERS).send({ shippingAddressId: address.body.data.address.id });
  expect(placed.status, JSON.stringify(placed.body)).toBe(201);
  return placed.body.data.order.id;
}

async function b2bBuyer() {
  const account = await registerAndLogin({ role: ROLES.B2B_BUYER });
  const address = await authed(account.token).post(ADDRESSES).send(addressInput());
  return { ...account, addressId: address.body.data.address.id };
}

/** A wholesale order converted from an accepted quotation, not yet paid. */
async function acceptedWholesaleOrder({ quantity = 100, stock = 5000 } = {}) {
  const supplier = await sellerAccount();
  const buyer = await b2bBuyer();
  const product = await wholesaleProduct(supplier.seller, { stock });
  const rfq = await authed(buyer.token).post(`${BUYER_B2B}/rfqs`).send({ lines: [{ productId: product.id, quantity }] });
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
  expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);
  return { supplier, buyer, product, orderId: accepted.body.data.orderId };
}

/** ...paid, shipped and delivered, which is what records the seller's earnings. */
async function deliveredWholesaleOrder() {
  const context = await acceptedWholesaleOrder();
  const { supplier, buyer, orderId } = context;
  await payThroughMock(buyer.token, orderId);
  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/process`).send({});
  await authed(supplier.token).post(`${VENDOR_B2B}/orders/${orderId}/ready-to-ship`).send({});
  const shipment = await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments`)
    .send({ idempotencyKey: `hk-ship-${orderId}`, carrier: 'Blue Dart', trackingReference: 'BD-HK-1' });
  await authed(supplier.token)
    .post(`${VENDOR_B2B}/orders/${orderId}/shipments/${shipment.body.data.shipment.id}/ship`)
    .send({});
  await authed(buyer.token).post(`${BUYER_B2B}/orders/${orderId}/confirm-delivery`).send({});
  return context;
}

async function setSettlementTerms({ sellerHoldDays }) {
  const settings = await PlatformSetting.current();
  settings.settlement.platformFeeBasisPoints = 1000;
  settings.settlement.sellerHoldDays = sellerHoldDays;
  settings.settlement.minimumPayoutAmount = 0;
  settings.settlement.destinationChangeCoolingHours = 0;
  await settings.save();
  platformSettingsService.invalidate();
}

/* -------------------------------------------------------------------------- *
 * Affiliates
 * -------------------------------------------------------------------------- */

async function activeAffiliate(admin) {
  const account = await registerAndLogin();
  const registered = await authed(account.token).post(`${AFFILIATE}/register`).send({ displayName: 'Promo Partners' });
  expect(registered.status, JSON.stringify(registered.body)).toBe(201);
  const affiliateId = registered.body.data.affiliate.id;
  await authed(admin.token).post(`${ADMIN}/affiliates/${affiliateId}/review`).send({ decision: 'ACTIVATE' });
  return { ...account, affiliateId, code: registered.body.data.affiliate.referralCode };
}

async function referredCustomer(affiliate) {
  const customer = await registerAndLogin();
  const res = await authed(customer.token).post(`${AFFILIATE}/attribute`).send({ code: affiliate.code });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return customer;
}

/** A commission APPROVED long enough ago that its return window has closed. */
async function commissionPastItsWindow(admin) {
  const affiliate = await activeAffiliate(admin);
  const customer = await referredCustomer(affiliate);
  const orderId = await placedRetailOrder(customer, await retailProduct());
  await payThroughMock(customer.token, orderId);
  await commissionService.approveForOrder(orderId);
  await Commission.updateOne({ order: orderId }, { $set: { approvedAt: new Date(Date.now() - 400 * DAY) } });
  return { affiliate, customer, orderId };
}

/* -------------------------------------------------------------------------- *
 * Sponsored spaces
 * -------------------------------------------------------------------------- */

const PERIOD = '2099-08';

async function auctionWithBids({ runnerUp = false } = {}) {
  await Promise.all([SponsoredSpace.init(), SpaceAuction.init(), SpaceBid.init(), SpaceBooking.init(), SpacePayment.init(), Notification.init()]);
  const space = await SponsoredSpace.create({
    key: `HK_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });
  const { periodStart, periodEnd } = spaceAuctionService.periodBounds(PERIOD);
  const auction = await SpaceAuction.create({
    space: space._id,
    period: PERIOD,
    periodStart,
    periodEnd,
    bidsOpenAt: new Date(Date.now() - HOUR),
    bidsCloseAt: new Date(Date.now() + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  let loser = null;
  if (runnerUp) {
    loser = await sellerAccount('Rival Trading Company');
    await authed(loser.token).post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`).send({ amount: toMinor('1800.00') });
  }
  const winner = await sellerAccount('Winning Traders');
  const bid = await authed(winner.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount: toMinor('2500.00') });
  expect(bid.status, JSON.stringify(bid.body)).toBeLessThan(300);

  return { space, auction, winner, loser, periodStart, periodEnd };
}

/** After bidding closes, as the housekeeping clock sees it. */
const afterClose = () => new Date(Date.now() + 2 * HOUR);

async function payForBooking(winner, booking) {
  const started = await authed(winner.token).post(`${BOOKINGS}/${booking._id}/payments`).send({});
  const payment = await SpacePayment.findById(started.body.data.payment.id);
  const body = JSON.stringify({
    id: `evt_${Math.random().toString(16).slice(2)}`,
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    amount: payment.amount,
    currency: 'INR',
  });
  await api().post(SPACE_WEBHOOK).set('x-mock-signature', signWebhookBody(body)).type('json').send(body);
}

/* ========================================================================== *
 * 1. The scripts the Render crons run
 * ========================================================================== */

describe('the cron scripts run the same functions as the scheduler', () => {
  it('each script re-exports the shared runner, so a cron, a manual run and the scheduler cannot drift', () => {
    expect(adsScript.runAdsHousekeeping).toBe(housekeeping.runAdsHousekeeping);
    expect(auctionScript.runAuctionHousekeeping).toBe(housekeeping.runAuctionHousekeeping);
    expect(affiliateScript.runAffiliateHousekeeping).toBe(housekeeping.runAffiliateHousekeeping);
    for (const script of [adsScript, auctionScript, affiliateScript]) {
      expect(script.DEFAULT_LIMIT).toBe(200);
      expect(script.parseLimit(['--limit=25'])).toBe(25);
      expect(script.parseLimit(['--limit=oops'])).toBe(200);
    }
  });

  it('`npm run housekeeping:ads` exists beside the other two; the Render crons are untouched', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.scripts['housekeeping:ads']).toBe('node scripts/ads-housekeeping.js --json');
    expect(pkg.scripts['housekeeping:auctions']).toContain('auction-housekeeping.js');
    expect(pkg.scripts['housekeeping:affiliate']).toContain('affiliate-housekeeping.js');

    const blueprint = readFileSync(new URL('../../render.yaml', import.meta.url), 'utf8');
    expect(blueprint).toContain('name: marketplace-affiliate-housekeeping');
    expect(blueprint).toContain('name: marketplace-auction-housekeeping');
  });
});

/* ========================================================================== *
 * 2. Auctions — every notification a cron pass owes
 * ========================================================================== */

describe('auction housekeeping notifies, even in a process that never loaded app.js', () => {
  it('the defect, reproduced: the bare service in a cron process awards in silence', async () => {
    const { auction, winner } = await auctionWithBids();
    asACronProcess();

    await spaceAuctionService.runHousekeeping({ now: afterClose() });

    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.AWARDED);
    expect(await notifications(winner.user.id, 'SPACE_AUCTION_WON'), 'the old cron told the winner nothing').toHaveLength(0);
  });

  it('the script run tells the winner they won — and tells the runner-up nothing until the outcome is final', async () => {
    const { auction, winner, loser } = await auctionWithBids({ runnerUp: true });
    asACronProcess();

    const result = await auctionScript.runAuctionHousekeeping({ now: afterClose() });

    expect(result.awarded).toBe(1);
    expect(result).toHaveProperty('closingSoon');
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.AWARDED);
    expect(await notifications(winner.user.id, 'SPACE_AUCTION_WON')).toHaveLength(1);
    // SPACE_AUCTION_LOST waits for the outcome to be final (the winner pays or
    // the slot passes on), so at the award the runner-up hears nothing yet.
    expect(await notifications(loser.user.id, 'SPACE_AUCTION_LOST')).toHaveLength(0);
    expect(await notifications(loser.user.id, 'SPACE_AUCTION_WON')).toHaveLength(0);
  });

  it('payment due, then award expired and the slot re-awarded — each told once, across repeated runs', async () => {
    const { auction, winner, loser } = await auctionWithBids({ runnerUp: true });
    asACronProcess();
    await auctionScript.runAuctionHousekeeping({ now: afterClose() });
    const { paymentDeadlineAt } = await SpaceAuction.findById(auction._id);

    // Inside the window's second half: the reminder, once however often it runs.
    for (let i = 0; i < 3; i += 1) {
      asACronProcess();
      // eslint-disable-next-line no-await-in-loop
      await auctionScript.runAuctionHousekeeping({ now: new Date(paymentDeadlineAt.getTime() - HOUR) });
    }
    expect(await notifications(winner.user.id, 'SPACE_PAYMENT_DUE')).toHaveLength(1);

    // Past the deadline, unpaid: expired, and offered to the runner-up.
    asACronProcess();
    const expired = await auctionScript.runAuctionHousekeeping({ now: new Date(paymentDeadlineAt.getTime() + HOUR) });
    expect(expired.expiredUnpaid).toBe(1);
    expect(expired.reAwarded).toBe(1);
    expect(await notifications(winner.user.id, 'SPACE_AWARD_EXPIRED')).toHaveLength(1);
    expect(await notifications(loser.user.id, 'SPACE_AUCTION_WON')).toHaveLength(1);
    expect(String((await SpaceAuction.findById(auction._id)).winner)).toBe(String(loser.seller._id));
  });

  it('the placement going live and ending', async () => {
    const { auction, winner, periodStart, periodEnd } = await auctionWithBids();
    await auctionScript.runAuctionHousekeeping({ now: afterClose() });
    const booking = await SpaceBooking.findOne({ auction: auction._id });

    await payForBooking(winner, booking);
    const product = await makeProduct({
      seller: winner.seller,
      channels: [CHANNELS.B2C],
      b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    product.publishedAt = new Date();
    await product.save();
    await authed(winner.token).patch(`${BOOKINGS}/${booking._id}/content`).send({ productId: product.id, headline: 'Winter tools sale' });
    await authed(winner.token).post(`${BOOKINGS}/${booking._id}/content/submit`).send({});
    const admin = await adminAccount();
    const approved = await authed(admin.token).post(`${ADMIN_BOOKINGS}/${booking._id}/content/approve`).send({});
    expect(approved.status, JSON.stringify(approved.body)).toBeLessThan(300);

    asACronProcess();
    const live = await auctionScript.runAuctionHousekeeping({ now: new Date(periodStart.getTime() + DAY) });
    expect(live.wentLive).toBe(1);
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(BOOKING_DISPLAY_STATUS.LIVE);
    expect(await notifications(winner.user.id, 'SPACE_PLACEMENT_LIVE')).toHaveLength(1);

    asACronProcess();
    const ended = await auctionScript.runAuctionHousekeeping({ now: new Date(periodEnd.getTime() + DAY) });
    expect(ended.retired).toBe(1);
    expect(await notifications(winner.user.id, 'SPACE_PLACEMENT_ENDED')).toHaveLength(1);
  });

  it('scheduler, cron and the admin button at the same moment: one award, one booking, one notification', async () => {
    const { auction, winner } = await auctionWithBids({ runnerUp: true });
    // Close the bidding by the real clock, so the admin button (which uses it) has work too.
    await SpaceAuction.updateOne({ _id: auction._id }, { $set: { bidsCloseAt: new Date(Date.now() - 1000) } });
    const admin = await adminAccount();
    asACronProcess();

    const [scheduled, cron, button] = await Promise.all([
      housekeeping.runAuctionHousekeeping(),
      auctionScript.runAuctionHousekeeping(),
      authed(admin.token).post(`${ADMIN}/ad-auctions/housekeeping`).send({}),
    ]);
    expect(button.status, JSON.stringify(button.body)).toBeLessThan(300);

    expect(scheduled.awarded + cron.awarded).toBeLessThanOrEqual(1);
    const stored = await SpaceAuction.findById(auction._id);
    expect(stored.status).toBe(AUCTION_STATUS.AWARDED);
    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(1);
    expect(await SpaceBid.countDocuments({ auction: auction._id, status: 'WON' })).toBe(1);
    expect(await notifications(winner.user.id, 'SPACE_AUCTION_WON')).toHaveLength(1);
  });
});

/* ========================================================================== *
 * 3. Affiliate commissions
 * ========================================================================== */

describe('affiliate housekeeping', () => {
  let admin;
  beforeEach(async () => {
    admin = await adminAccount();
  });

  it('in a cron process: promotes past the window, and tells the affiliate it is payable', async () => {
    const { affiliate, orderId } = await commissionPastItsWindow(admin);
    asACronProcess();

    const result = await affiliateScript.runAffiliateHousekeeping();

    expect(result).toMatchObject({ action: 'AFFILIATE_HOUSEKEEPING', promoted: 1, withheld: 0 });
    expect((await Commission.findOne({ order: orderId })).status).toBe(COMMISSION_STATUS.PAYABLE);
    expect(await notifications(affiliate.user.id, 'AFFILIATE_COMMISSION_PAYABLE')).toHaveLength(1);
  });

  it('in a cron process: a reversal it applies still tells the affiliate', async () => {
    const { affiliate, orderId } = await commissionPastItsWindow(admin);
    // The cancellation's own event was lost; the sweep's guard catches it.
    await Order.updateOne({ _id: orderId }, { $set: { status: ORDER_STATUS.CANCELLED } });
    asACronProcess();

    const result = await affiliateScript.runAffiliateHousekeeping();

    expect(result.promoted).toBe(0);
    expect((await Commission.findOne({ order: orderId })).status).not.toBe(COMMISSION_STATUS.PAYABLE);
    expect(await notifications(affiliate.user.id, 'AFFILIATE_COMMISSION_REVERSED')).toHaveLength(1);
    expect(await notifications(affiliate.user.id, 'AFFILIATE_COMMISSION_PAYABLE')).toHaveLength(0);
  });

  it('reports a commission it had to withhold, and promotes it on the next run once it can', async () => {
    const { orderId } = await commissionPastItsWindow(admin);
    // The order cannot be read (as after a failed read), so its reversal cannot be confirmed.
    const ghost = new mongoose.Types.ObjectId();
    await Commission.collection.updateOne({ order: new mongoose.Types.ObjectId(orderId) }, { $set: { order: ghost } });

    const held = await housekeeping.runAffiliateHousekeeping();
    expect(held).toMatchObject({ promoted: 0, withheld: 1 });
    expect((await Commission.findOne({ order: ghost })).status).toBe(COMMISSION_STATUS.APPROVED);

    await Commission.collection.updateOne({ order: ghost }, { $set: { order: new mongoose.Types.ObjectId(orderId) } });
    const next = await housekeeping.runAffiliateHousekeeping();
    expect(next).toMatchObject({ promoted: 1, withheld: 0 });
  });

  it('scheduler and cron at the same moment: promoted once, one history entry, one notification', async () => {
    const { affiliate, orderId } = await commissionPastItsWindow(admin);
    const commissionsBefore = await Commission.countDocuments({});
    asACronProcess();

    const results = await Promise.all([
      housekeeping.runAffiliateHousekeeping(),
      affiliateScript.runAffiliateHousekeeping(),
      housekeeping.runAffiliateHousekeeping(),
    ]);

    expect(results.reduce((sum, result) => sum + result.promoted, 0)).toBe(1);
    const commission = await Commission.findOne({ order: orderId });
    expect(commission.status).toBe(COMMISSION_STATUS.PAYABLE);
    expect(commission.statusHistory.filter((entry) => entry.status === COMMISSION_STATUS.PAYABLE)).toHaveLength(1);
    expect(await Commission.countDocuments({}), 'no commission entry was created by housekeeping').toBe(commissionsBefore);
    expect(await notifications(affiliate.user.id, 'AFFILIATE_COMMISSION_PAYABLE')).toHaveLength(1);
    expect(await Payout.countDocuments({}), 'housekeeping never pays anybody').toBe(0);
  });
});

/* ========================================================================== *
 * 4. Referrals
 * ========================================================================== */

describe('referral expiry', () => {
  it('retires lapsed referrals in bounded batches, and only lapsed ones', async () => {
    const admin = await adminAccount();
    const affiliate = await activeAffiliate(admin);
    const lapsed = [];
    for (let i = 0; i < 3; i += 1) lapsed.push(await referredCustomer(affiliate)); // eslint-disable-line no-await-in-loop
    const current = await referredCustomer(affiliate);
    await Referral.updateMany(
      { customer: { $in: lapsed.map((customer) => customer.user.id) } },
      { $set: { expiresAt: new Date(Date.now() - DAY) } },
    );

    expect(await housekeeping.runReferralExpiry({ limit: 2 })).toMatchObject({ expired: 2, examined: 2 });
    expect(await housekeeping.runReferralExpiry({ limit: 2 })).toMatchObject({ expired: 1, examined: 1 });
    expect(await housekeeping.runReferralExpiry({ limit: 2 })).toMatchObject({ expired: 0, examined: 0 });

    expect(await Referral.countDocuments({ status: REFERRAL_STATUS.EXPIRED })).toBe(3);
    expect((await Referral.findOne({ customer: current.user.id })).status).toBe(REFERRAL_STATUS.ACTIVE);
  });

  it('overlapping runs retire each referral once', async () => {
    const admin = await adminAccount();
    const affiliate = await activeAffiliate(admin);
    for (let i = 0; i < 4; i += 1) await referredCustomer(affiliate); // eslint-disable-line no-await-in-loop
    await Referral.updateMany({}, { $set: { expiresAt: new Date(Date.now() - DAY) } });

    const results = await Promise.all([1, 2, 3].map(() => housekeeping.runReferralExpiry({ limit: 10 })));
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(4);
    expect(await Referral.countDocuments({ status: REFERRAL_STATUS.EXPIRED })).toBe(4);
  });
});

/* ========================================================================== *
 * 5. Settlement release
 * ========================================================================== */

describe('settlement release on a schedule', () => {
  beforeEach(async () => {
    await PlatformSetting.deleteMany({});
    platformSettingsService.invalidate();
    await setSettlementTerms({ sellerHoldDays: 7 });
  });

  it('releases due earnings with nobody opening a page; concurrent sweeps release each entry once', async () => {
    const { supplier, orderId } = await deliveredWholesaleOrder();
    const entries = await SettlementLedgerEntry.find({ order: orderId, state: LEDGER_STATE.HELD });
    expect(entries.length).toBeGreaterThan(0);
    await SettlementLedgerEntry.updateMany({ order: orderId }, { $set: { releaseAt: new Date(Date.now() - 1000) } });
    const before = await SellerBalance.findOne({ seller: supplier.seller._id }).lean();
    const admin = await adminAccount();
    asACronProcess();

    const [first, second, , button] = await Promise.all([
      housekeeping.runSettlementRelease(),
      housekeeping.runSettlementRelease(),
      settlementService.releaseDueEntries({}),
      authed(admin.token).post(`${ADMIN}/settlements/sweep`).send({}),
    ]);
    expect(button.status, JSON.stringify(button.body)).toBeLessThan(300);
    expect(first.released + second.released).toBeLessThanOrEqual(entries.length);

    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, state: LEDGER_STATE.HELD })).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId }), 'no entry was duplicated').toBe(entries.length);
    const after = await SellerBalance.findOne({ seller: supplier.seller._id }).lean();
    expect(after.held).toBe(0);
    expect(after.payable - before.payable).toBe(before.held);
    const drift = await settlementService.findBalanceDrift({ limit: 200 });
    expect(drift.filter((row) => row.sellerId === String(supplier.seller._id))).toHaveLength(0);
    expect(await notifications(supplier.user.id, 'SETTLEMENT_PAYABLE')).toHaveLength(1);
    expect(await Payout.countDocuments({}), 'releasing money is not paying it').toBe(0);
  });

  it('oldest hold first; a run cut short is completed by the next', async () => {
    const older = await deliveredWholesaleOrder();
    const newer = await deliveredWholesaleOrder();
    await SettlementLedgerEntry.updateMany({ order: older.orderId }, { $set: { releaseAt: new Date(Date.now() - 2 * DAY) } });
    await SettlementLedgerEntry.updateMany({ order: newer.orderId }, { $set: { releaseAt: new Date(Date.now() - DAY) } });
    const olderCount = await SettlementLedgerEntry.countDocuments({ order: older.orderId });

    // A pass that stopped after the older order's entries.
    const partial = await housekeeping.runSettlementRelease({ limit: olderCount });
    expect(partial.released).toBe(olderCount);
    expect(await SettlementLedgerEntry.countDocuments({ order: older.orderId, state: LEDGER_STATE.HELD })).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: newer.orderId, state: LEDGER_STATE.HELD })).toBeGreaterThan(0);

    const rest = await housekeeping.runSettlementRelease();
    expect(rest.released).toBeGreaterThan(0);
    expect(await SettlementLedgerEntry.countDocuments({ state: LEDGER_STATE.HELD })).toBe(0);
    expect((await housekeeping.runSettlementRelease()).released, 'a third pass found nothing').toBe(0);
  });

  it('leaves an entry still inside its window HELD', async () => {
    const { orderId } = await deliveredWholesaleOrder();
    const result = await housekeeping.runSettlementRelease();
    expect(result.released).toBe(0);
    expect(await SettlementLedgerEntry.countDocuments({ order: orderId, state: LEDGER_STATE.HELD })).toBeGreaterThan(0);
  });
});

/* ========================================================================== *
 * 6. Stock reservation release
 * ========================================================================== */

describe('stock holds are released on a quiet platform', () => {
  it('a retail hold nobody paid for goes back on sale without another order being placed', async () => {
    const product = await retailProduct({ stock: 10 });
    const customer = await registerAndLogin();
    const orderId = await placedRetailOrder(customer, product, 3);
    expect(await available(product)).toBe(7);
    await InventoryReservation.updateMany({ order: orderId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const result = await housekeeping.runReservationRelease();

    expect(result.released).toBe(1);
    expect(await available(product)).toBe(10);
    expect((await InventoryReservation.findOne({ order: orderId })).status).toBe(RESERVATION_STATUS.EXPIRED);
    expect((await Order.findById(orderId)).stockReserved).toBe(false);
  });

  it('a wholesale acceptance hold too — and paying afterwards takes the stock again', async () => {
    const { buyer, product, orderId } = await acceptedWholesaleOrder({ quantity: 100, stock: 500 });
    expect(await available(product)).toBe(400);
    await InventoryReservation.updateMany({ order: orderId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    expect((await housekeeping.runReservationRelease()).released).toBe(1);
    expect(await available(product)).toBe(500);

    const initiated = await authed(buyer.token).post(PAYMENTS).send({ orderId, method: 'UPI' });
    expect(initiated.status, JSON.stringify(initiated.body)).toBeLessThan(300);
    expect((await Order.findById(orderId)).stockReserved).toBe(true);
    expect(await available(product)).toBe(400);
  });

  it('overlapping runs give the units back exactly once; an unexpired hold is left alone', async () => {
    const product = await retailProduct({ stock: 10 });
    const lapsed = await placedRetailOrder(await registerAndLogin(), product, 2);
    const live = await placedRetailOrder(await registerAndLogin(), product, 3);
    await InventoryReservation.updateMany({ order: lapsed }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

    const results = await Promise.all([1, 2, 3].map(() => housekeeping.runReservationRelease()));

    expect(results.reduce((sum, result) => sum + result.released, 0)).toBe(1);
    expect(await available(product)).toBe(7);
    expect((await InventoryReservation.findOne({ order: live })).status).toBe(RESERVATION_STATUS.HELD);
  });
});

/* ========================================================================== *
 * 7. Sponsored-ad campaigns
 * ========================================================================== */

describe('ads housekeeping', () => {
  async function campaignFor(seller) {
    const product = await makeProduct({
      seller: seller.seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
      b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
      b2b: b2bConfig({ wholesalePrice: toMinor('180.00'), moq: 50, tierPrices: [] }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    product.publishedAt = new Date();
    await product.save();
    const created = await authed(seller.token)
      .post('/api/v1/vendor/ads/campaigns')
      .send({
        name: `Housekeeping ${Math.random().toString(16).slice(2, 8)}`,
        targetType: 'PRODUCT',
        productId: product.id,
        budget: toMinor('1000.00'),
        bidAmount: toMinor('10.00'),
        startAt: new Date(Date.now() - DAY),
        endAt: new Date(Date.now() + 7 * DAY),
      });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.data.campaign.id;
  }

  it('in a cron process: activates what is due, ends what has elapsed, and tells the seller once', async () => {
    const seller = await sellerAccount();
    const due = await campaignFor(seller);
    const elapsed = await campaignFor(seller);
    await SponsoredCampaign.updateOne({ _id: due }, { $set: { status: 'APPROVED' } });
    await SponsoredCampaign.updateOne({ _id: elapsed }, { $set: { status: 'ACTIVE', endAt: new Date(Date.now() - HOUR) } });
    asACronProcess();

    const results = await Promise.all([
      adsScript.runAdsHousekeeping(),
      housekeeping.runAdsHousekeeping(),
      adsScript.runAdsHousekeeping(),
    ]);

    // Activation counts only the run whose conditional update moved the row.
    expect(results.reduce((sum, result) => sum + result.activated, 0)).toBe(1);
    expect((await SponsoredCampaign.findById(due)).status).toBe('ACTIVE');
    expect((await SponsoredCampaign.findById(due)).statusHistory.filter((entry) => entry.status === 'ACTIVE')).toHaveLength(1);

    // Ended ONCE: one transition, one audit row, one notification. (The `ended`
    // COUNT can include a campaign an overlapping run ended a moment earlier —
    // endCampaign returns the already-ended campaign to the losing caller — so
    // the invariants are asserted on the records, not on the count.)
    expect(results.every((result) => result.ended <= 1)).toBe(true);
    const ended = await SponsoredCampaign.findById(elapsed);
    expect(ended.status).toBe('ENDED');
    expect(ended.statusHistory.filter((entry) => entry.status === 'ENDED')).toHaveLength(1);
    expect(
      await AuditLog.countDocuments({ action: AUDIT_ACTIONS.CAMPAIGN_ENDED, resourceId: ended._id }),
      'the campaign was ended more than once',
    ).toBe(1);
    expect(await notifications(seller.user.id, 'AD_CAMPAIGN_ENDED')).toHaveLength(1);

    // A further pass finds nothing to do.
    const again = await adsScript.runAdsHousekeeping();
    expect(again).toMatchObject({ action: 'SPONSORED_ADS_HOUSEKEEPING', activated: 0, ended: 0 });
  });
});
