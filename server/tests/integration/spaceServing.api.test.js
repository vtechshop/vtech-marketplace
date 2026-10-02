import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_APPROVAL_STATUS,
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  CHANNELS,
  PRODUCT_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Product from '../../src/models/Product.js';
import Category from '../../src/models/Category.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import spaceBookingService from '../../src/services/spaceBooking.service.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';
import { runAuctionHousekeeping } from '../../scripts/auction-housekeeping.js';

/**
 * STEP 6 — what a shopper actually sees.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can unpaid or unapproved creative reach the storefront?  (no)
 *   2. Can one space show another space's booking?              (no)
 *   3. Can a placement outlive the month that was bought?       (no)
 *   4. Can an unpublished product keep being advertised?        (no)
 *   5. Does a sponsored area disturb the organic listing?       (no)
 *
 * Assertions read the PUBLIC RESPONSE, because that is the thing a shopper and
 * a competitor both see. A handler that serves the right thing while leaking
 * the seller beside it is exactly the failure being tested for.
 */

const HOME = '/api/v1/spaces/home';
const CATEGORY = (id) => `/api/v1/spaces/category/${id}`;
const VENDOR = '/api/v1/vendor/ad-bookings';
const ADMIN = '/api/v1/admin/ad-bookings';
const WEBHOOK = '/api/v1/ad-space/payments/webhook/mock';
const CATALOG = '/api/v1/catalog';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PRICE = toMinor('2500.00');

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function approvedSellerAccount() {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({ user: { _id: account.user.id } });
  return { ...account, seller };
}

const uniqueKey = (prefix) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100_000)}`.toUpperCase();

async function ensureIndexes() {
  await Promise.all([
    SponsoredSpace.init(),
    SpaceAuction.init(),
    SpaceBooking.init(),
    SpacePayment.init(),
  ]);
}

async function makeCategory(prefix) {
  const slug = `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  return Category.create({ name: slug, slug, path: `/${slug}`, depth: 0 });
}

async function publishedProduct(seller, { b2b = false } = {}) {
  const product = await makeProduct({
    seller,
    channels: b2b ? [CHANNELS.B2C, CHANNELS.B2B] : [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
    ...(b2b && { b2b: b2bConfig({ wholesalePrice: toMinor('180.00'), moq: 50, tierPrices: [] }) }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

/** The Asia/Kolkata month we are actually in, so a booking can be current. */
const currentPeriod = () => spaceAuctionService.periodOf(new Date());

/**
 * A placement carried all the way to LIVE, through the real routes.
 *
 * Bid, sweep, pay by signed webhook, submit, approve, and the display sweep —
 * so what is served is what the product would genuinely produce, not a row
 * assembled to look like one.
 */
async function livePlacement({
  placement = SPACE_PLACEMENT.HOME,
  category = null,
  period = currentPeriod(),
  paid = true,
  approved = true,
  goLive = true,
  b2bProduct = false,
} = {}) {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey(placement === SPACE_PLACEMENT.HOME ? 'HOME_HERO' : 'CAT_TOP'),
    name: placement === SPACE_PLACEMENT.HOME ? 'Home hero banner' : 'Category top banner',
    placement,
    category: category?._id ?? null,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const { periodStart, periodEnd } = spaceAuctionService.periodBounds(period);
  const now = new Date();

  const auction = await SpaceAuction.create({
    space: space._id,
    period,
    periodStart,
    periodEnd,
    bidsOpenAt: new Date(now.getTime() - 2 * HOUR),
    bidsCloseAt: new Date(now.getTime() + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  const winner = await approvedSellerAccount();
  await authed(winner.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount: PRICE });

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  /**
   * Awarded BEFORE the month began, as it would have been.
   *
   * These tests need a placement in the month we are in, and an auction is no
   * longer awarded once its month has started. So the award is decided with the
   * clock an hour before the month began — the moment production would have
   * decided it — rather than now.
   */
  await spaceAuctionService.awardClosed({
    now: new Date(Math.min(Date.now(), periodStart.getTime() - HOUR)),
  });

  let booking = await SpaceBooking.findOne({ auction: auction._id });
  const product = await publishedProduct(winner.seller, { b2b: b2bProduct });

  if (paid) {
    const started = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
    const payment = await SpacePayment.findById(started.body.data.payment.id);

    const body = JSON.stringify({
      id: `evt_${Math.random().toString(16).slice(2)}`,
      paymentId: payment.providerPaymentId,
      status: 'PAID',
      amount: PRICE,
      currency: 'INR',
    });
    await api().post(WEBHOOK).set('x-mock-signature', signWebhookBody(body)).type('json').send(body);

    await authed(winner.token)
      .patch(`${VENDOR}/${booking._id}/content`)
      .send({ productId: product.id, headline: 'Winter tools sale' });
    await authed(winner.token).post(`${VENDOR}/${booking._id}/content/submit`).send({});

    if (approved) {
      const token = await adminToken();
      await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});
    }
  }

  if (goLive) await spaceBookingService.goLive({});

  booking = await SpaceBooking.findById(booking._id);

  return { space, auction, winner, booking, product, period };
}

const sponsoredFor = (res, spaceId) =>
  res.body.data.spaces.find((entry) => entry.space.id === spaceId.toString())?.sponsored ?? null;

/* ========================================================================== *
 * Serving
 * ========================================================================== */

describe('a paid, approved, live placement serves', () => {
  it('serves the approved creative on the home page', async () => {
    const { space, product } = await livePlacement();

    const res = await api().get(HOME);

    expect(res.status).toBe(200);
    expect(res.body.data.disclosure).toBe('Sponsored');

    const sponsored = sponsoredFor(res, space._id);
    expect(sponsored).not.toBeNull();
    expect(sponsored.headline).toBe('Winter tools sale');
    expect(sponsored.isSponsored).toBe(true);
    expect(sponsored.product.id).toBe(product.id);
  });

  it('exposes no seller, amount, booking or period to the public', async () => {
    const { space, winner, booking } = await livePlacement();

    const res = await api().get(HOME);
    const body = JSON.stringify(res.body);

    /**
     * NOT the seller id: the public product DTO carries `seller`, exactly as
     * the organic catalogue's does, and a sponsored card showing the same
     * product shows the same field. What must not appear is anything about the
     * SALE of the placement.
     */
    expect(body).not.toContain(booking._id.toString());
    expect(body).not.toContain(String(PRICE));
    expect(winner.seller._id).toBeTruthy();

    const sponsored = sponsoredFor(res, space._id);
    for (const field of ['sellerId', 'winningAmount', 'bookingId', 'period', 'approvalStatus']) {
      expect(sponsored, `a shopper must not see ${field}`).not.toHaveProperty(field);
    }
  });

  it('never leaks a wholesale price into a sponsored card', async () => {
    const { space } = await livePlacement({ b2bProduct: true });

    const res = await api().get(HOME);
    const sponsored = sponsoredFor(res, space._id);

    expect(sponsored.product.b2b ?? null).toBeNull();
    expect(JSON.stringify(sponsored)).not.toContain(String(toMinor('180.00')));
  });

  it('serves ONLY the approved snapshot, never a later draft', async () => {
    const { space, winner, booking } = await livePlacement();

    await authed(winner.token)
      .patch(`${VENDOR}/${booking._id}/content`)
      .send({ headline: 'Unreviewed replacement copy' });

    const res = await api().get(HOME);
    const sponsored = sponsoredFor(res, space._id);

    // The revision is in the queue; what runs is what the moderator saw.
    expect(sponsored.headline).toBe('Winter tools sale');
  });
});

/* ========================================================================== *
 * What must not serve
 * ========================================================================== */

describe('nothing serves that has not been paid for and approved', () => {
  it('an UNPAID booking serves nothing', async () => {
    const { space, booking } = await livePlacement({ paid: false });

    expect(booking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });

  it('an UNAPPROVED booking serves nothing', async () => {
    const { space, booking } = await livePlacement({ approved: false });

    expect(booking.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.SUBMITTED);
    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });

  it('a booking that has not gone LIVE serves nothing', async () => {
    const { space, booking } = await livePlacement({ goLive: false });

    expect(booking.displayStatus).toBe(BOOKING_DISPLAY_STATUS.SCHEDULED);
    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });

  it('a booking for a DIFFERENT month serves nothing', async () => {
    const { space, booking } = await livePlacement({ period: '2099-09' });

    // Won, paid and approved — but for a month that is not this one.
    expect(booking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect(booking.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.APPROVED);
    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });

  it('a placement whose month has ended serves nothing, sweep or no sweep', async () => {
    const { space, booking } = await livePlacement();

    // Force the clock past the period without running the retirement sweep.
    await SpaceBooking.updateOne(
      { _id: booking._id },
      { $set: { periodEnd: new Date(Date.now() - HOUR) } },
    );

    // Still marked LIVE, and still must not serve — the query re-checks the clock.
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(
      BOOKING_DISPLAY_STATUS.LIVE,
    );
    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });

  it('a CANCELLED booking serves nothing', async () => {
    const { space, booking } = await livePlacement();

    await SpaceBooking.updateOne(
      { _id: booking._id },
      { $set: { displayStatus: BOOKING_DISPLAY_STATUS.CANCELLED } },
    );

    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });

  it('a RETIRED space serves nothing, even with a live booking behind it', async () => {
    const { space } = await livePlacement();

    await SponsoredSpace.updateOne({ _id: space._id }, { $set: { isActive: false } });

    const res = await api().get(HOME);
    // The space is gone from the response entirely, not merely empty.
    expect(res.body.data.spaces.some((e) => e.space.id === space._id.toString())).toBe(false);
  });
});

/* ========================================================================== *
 * Product eligibility at serve time
 * ========================================================================== */

describe('the product is re-checked against live data', () => {
  it('stops serving the moment the product is unpublished', async () => {
    const { space, product } = await livePlacement();

    expect(sponsoredFor(await api().get(HOME), space._id)).not.toBeNull();

    await Product.updateOne({ _id: product._id }, { $set: { status: PRODUCT_STATUS.SUSPENDED } });

    // Nothing about the booking changed — the placement simply has nothing
    // valid to show, which is an ordinary state of affairs.
    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
    expect((await SpaceBooking.findById((await SpaceBooking.findOne({ space: space._id }))._id))
      .approvalStatus).toBe(BOOKING_APPROVAL_STATUS.APPROVED);
  });

  it('stops serving when the product leaves the retail channel', async () => {
    const { space, product } = await livePlacement();

    await Product.updateOne({ _id: product._id }, { $set: { channels: [CHANNELS.B2B] } });

    expect(sponsoredFor(await api().get(HOME), space._id)).toBeNull();
  });
});

/* ========================================================================== *
 * Space and category isolation
 * ========================================================================== */

describe('a booking serves only in the exact space and category it won', () => {
  it('a HOME booking never appears on a category page', async () => {
    const category = await makeCategory('tools');
    const { space } = await livePlacement();

    const res = await api().get(CATEGORY(category._id));

    expect(res.status).toBe(200);
    expect(res.body.data.spaces.some((e) => e.space.id === space._id.toString())).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('Winter tools sale');
  });

  it('a CATEGORY booking never appears on the home page', async () => {
    const category = await makeCategory('tools');
    const { space } = await livePlacement({
      placement: SPACE_PLACEMENT.CATEGORY,
      category,
    });

    const home = await api().get(HOME);
    expect(home.body.data.spaces.some((e) => e.space.id === space._id.toString())).toBe(false);

    const own = await api().get(CATEGORY(category._id));
    expect(sponsoredFor(own, space._id)).not.toBeNull();
  });

  it('a CATEGORY booking never appears on ANOTHER category page', async () => {
    const tools = await makeCategory('tools');
    const toys = await makeCategory('toys');

    const { space } = await livePlacement({ placement: SPACE_PLACEMENT.CATEGORY, category: tools });

    const other = await api().get(CATEGORY(toys._id));
    expect(other.status).toBe(200);
    expect(other.body.data.spaces.some((e) => e.space.id === space._id.toString())).toBe(false);
    expect(JSON.stringify(other.body)).not.toContain('Winter tools sale');
  });

  it('two spaces do not borrow each other’s bookings', async () => {
    const first = await livePlacement();

    // A second home space with nothing sold in it.
    const empty = await SponsoredSpace.create({
      key: uniqueKey('HOME_SECOND'),
      name: 'Second home slot',
      placement: SPACE_PLACEMENT.HOME,
      slotCount: 1,
      reservePrice: 0,
      isActive: true,
      createdBy: new mongoose.Types.ObjectId(),
    });

    const res = await api().get(HOME);

    expect(sponsoredFor(res, first.space._id)).not.toBeNull();
    expect(sponsoredFor(res, empty._id), 'an unsold space stays empty').toBeNull();
  });

  it('answers cleanly when nothing is sold at all', async () => {
    await ensureIndexes();

    const res = await api().get(HOME);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.spaces)).toBe(true);
    expect(res.body.data.spaces.every((entry) => entry.sponsored === null)).toBe(true);
  });

  it('answers cleanly for a category that does not exist', async () => {
    const res = await api().get(CATEGORY('64b7f2a1c8e4a51234567890'));

    expect(res.status).toBe(200);
    expect(res.body.data.spaces).toEqual([]);
  });

  it('refuses a malformed category id at the boundary', async () => {
    expect((await api().get(CATEGORY('not-an-id'))).status).toBe(422);
  });
});

/* ========================================================================== *
 * The organic catalogue is untouched
 * ========================================================================== */

describe('the sponsored area does not disturb the listing below it', () => {
  it('leaves the ORGANIC catalogue exactly as it was', async () => {
    const { product } = await livePlacement();

    const organic = await api().get(`${CATALOG}/products`);

    expect(organic.status).toBe(200);
    const matches = organic.body.data.filter((item) => item.id === product.id);
    expect(matches, 'the product appears once, as an ordinary listing').toHaveLength(1);

    for (const item of organic.body.data) {
      expect(item).not.toHaveProperty('isSponsored');
      expect(item).not.toHaveProperty('placement');
    }
  });

  it('serving is a separate request — the catalogue carries no space data', async () => {
    await livePlacement();

    const organic = await api().get(`${CATALOG}/products`);
    expect(JSON.stringify(organic.body)).not.toContain('Winter tools sale');
  });
});

/* ========================================================================== *
 * The live lifecycle
 * ========================================================================== */

describe('bookings start and finish on their own', () => {
  it('SCHEDULED becomes LIVE once the month has begun', async () => {
    const { booking } = await livePlacement({ goLive: false });

    expect(booking.displayStatus).toBe(BOOKING_DISPLAY_STATUS.SCHEDULED);

    const result = await spaceBookingService.goLive({});
    expect(result.started).toBeGreaterThanOrEqual(1);

    const fresh = await SpaceBooking.findById(booking._id);
    expect(fresh.displayStatus).toBe(BOOKING_DISPLAY_STATUS.LIVE);
    expect(fresh.statusHistory.at(-1).note).toBe('Period started');
  });

  it('does NOT start an unpaid or unapproved booking', async () => {
    const unpaid = await livePlacement({ paid: false, goLive: false });
    const unapproved = await livePlacement({ approved: false, goLive: false });

    await spaceBookingService.goLive({});

    expect((await SpaceBooking.findById(unpaid.booking._id)).displayStatus).toBe(
      BOOKING_DISPLAY_STATUS.SCHEDULED,
    );
    expect((await SpaceBooking.findById(unapproved.booking._id)).displayStatus).toBe(
      BOOKING_DISPLAY_STATUS.SCHEDULED,
    );
  });

  it('LIVE becomes ENDED once the month is over', async () => {
    const { booking } = await livePlacement();

    await SpaceBooking.updateOne(
      { _id: booking._id },
      { $set: { periodEnd: new Date(Date.now() - HOUR) } },
    );

    const result = await spaceBookingService.endElapsed({});
    expect(result.ended).toBeGreaterThanOrEqual(1);

    const fresh = await SpaceBooking.findById(booking._id);
    expect(fresh.displayStatus).toBe(BOOKING_DISPLAY_STATUS.ENDED);
  });

  it('retires a booking that was never approved once its month passes', async () => {
    const { booking } = await livePlacement({ approved: false, goLive: false });

    await SpaceBooking.updateOne(
      { _id: booking._id },
      { $set: { periodEnd: new Date(Date.now() - HOUR) } },
    );

    await spaceBookingService.endElapsed({});

    // Otherwise it would sit SCHEDULED for ever, describing a placement still
    // waiting to run long after its month was over.
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(
      BOOKING_DISPLAY_STATUS.ENDED,
    );
  });

  it('CONCURRENT sweeps start a booking exactly once', async () => {
    const { booking } = await livePlacement({ goLive: false });

    const results = await Promise.all([
      spaceBookingService.goLive({}),
      spaceBookingService.goLive({}),
      spaceBookingService.goLive({}),
    ]);

    const started = results.reduce((sum, result) => sum + result.started, 0);
    expect(started, 'the conditional update lets exactly one through').toBe(1);

    const fresh = await SpaceBooking.findById(booking._id);
    expect(
      fresh.statusHistory.filter((e) => e.axis === 'DISPLAY' && e.to === BOOKING_DISPLAY_STATUS.LIVE),
    ).toHaveLength(1);
  });

  it('the housekeeping pass carries the display lifecycle too', async () => {
    const { space, booking } = await livePlacement({ goLive: false });

    const result = await runAuctionHousekeeping({});

    expect(result.action).toBe('SPACE_AUCTION_HOUSEKEEPING');
    expect(result.wentLive).toBeGreaterThanOrEqual(1);
    expect(result).toHaveProperty('retired');

    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(
      BOOKING_DISPLAY_STATUS.LIVE,
    );
    // ...and it is serving immediately afterwards.
    expect(sponsoredFor(await api().get(HOME), space._id)).not.toBeNull();
  });
});
