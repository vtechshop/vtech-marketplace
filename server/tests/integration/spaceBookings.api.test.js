import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_APPROVAL_STATUS,
  BOOKING_DISPLAY_STATUS,
  BOOKING_PAYMENT_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import spaceBookingService from '../../src/services/spaceBooking.service.js';

/**
 * STEP 3 — the booking a winner holds.
 *
 * The questions, ordered by what they cost when the answer is wrong:
 *
 *   1. Can a vendor set the price they will be asked for?  (no — it is copied)
 *   2. Can one award produce two bookings?                 (no)
 *   3. Can a vendor read somebody else's booking?          (no — 404)
 *   4. Can anything look paid before payment exists?       (no)
 *   5. Can content be attached before payment?             (no)
 *
 * Assertions read the DATABASE after the fact. A handler that answers 200 while
 * writing something else is exactly the failure being tested for.
 */

const VENDOR = '/api/v1/vendor/ad-bookings';
const ADMIN = '/api/v1/admin/ad-bookings';
const VENDOR_AUCTIONS = '/api/v1/vendor/ad-auctions';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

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

/**
 * Mongoose compiles models lazily and builds indexes in the BACKGROUND, so a
 * spec that depends on a unique index can outrun its creation — and then sees
 * two rows where the product rule allows one. `init()` resolves once the builds
 * for that model are done and is cached, so calling it from the fixtures costs
 * nothing after the first. The same reason `hardening.api.test.js` does it.
 *
 * Production does not rely on this at all: `autoIndex` is off there and these
 * indexes are created by migration 019.
 */
async function ensureIndexes() {
  await Promise.all([SponsoredSpace.init(), SpaceAuction.init(), SpaceBooking.init()]);
}

async function makeSpace() {
  await ensureIndexes();
  return SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });
}

/**
 * A space auctioned, bid on, closed and awarded — the state Step 3 begins from.
 *
 * Driven through the real bid endpoint and the real sweeps, so the booking
 * under test is the one the product would actually produce.
 */
async function awardedAuction({ withRunnerUp = false } = {}) {
  const space = await makeSpace();
  const now = new Date();

  const auction = await SpaceAuction.create({
    space: space._id,
    period: '2099-03',
    periodStart: new Date(now.getTime() + 30 * DAY),
    periodEnd: new Date(now.getTime() + 60 * DAY),
    bidsOpenAt: new Date(now.getTime() - HOUR),
    bidsCloseAt: new Date(now.getTime() + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  const runnerUp = withRunnerUp ? await approvedSellerAccount() : null;
  const winner = await approvedSellerAccount();

  if (runnerUp) {
    await authed(runnerUp.token)
      .post(`${VENDOR_AUCTIONS}/${auction._id}/bids`)
      .send({ amount: toMinor('1000.00') });
  }

  await authed(winner.token)
    .post(`${VENDOR_AUCTIONS}/${auction._id}/bids`)
    .send({ amount: toMinor('2500.00') });

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});

  const booking = await SpaceBooking.findOne({ auction: auction._id });

  return { space, auction, winner, runnerUp, booking };
}

/* ========================================================================== *
 * Creation
 * ========================================================================== */

describe('an award produces exactly one booking', () => {
  it('creates the booking, copying every commercial field from the auction', async () => {
    const { space, auction, winner, booking } = await awardedAuction();

    expect(booking, 'an awarded auction must leave a booking behind').not.toBeNull();

    expect(booking.auction.toString()).toBe(auction._id.toString());
    expect(booking.space.toString()).toBe(space._id.toString());
    expect(booking.period).toBe('2099-03');
    expect(booking.seller.toString()).toBe(winner.seller._id.toString());
    expect(booking.winningAmount).toBe(toMinor('2500.00'));

    // The month boundaries came across as real instants, not just a string.
    const fresh = await SpaceAuction.findById(auction._id);
    expect(booking.periodStart.getTime()).toBe(fresh.periodStart.getTime());
    expect(booking.periodEnd.getTime()).toBe(fresh.periodEnd.getTime());
    expect(booking.winningBid.toString()).toBe(fresh.winningBid.toString());
    expect(booking.winningAmount).toBe(fresh.winningAmount);
  });

  it('starts PENDING, DRAFT and SCHEDULED, with no content', async () => {
    const { booking } = await awardedAuction();

    expect(booking.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(booking.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.DRAFT);
    expect(booking.displayStatus).toBe(BOOKING_DISPLAY_STATUS.SCHEDULED);
    expect(booking.content).toBeNull();
    expect(booking.approvedContent).toBeNull();
    expect(booking.payment).toBeNull();
    expect(booking.paidAt).toBeNull();
  });

  it('a REPEATED award pass creates no second booking', async () => {
    const { auction } = await awardedAuction();

    await spaceAuctionService.awardAuction(auction._id);
    await spaceAuctionService.awardClosed({});

    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(1);
  });

  it('CONCURRENT award passes create no second booking', async () => {
    const space = await makeSpace();
    const now = new Date();
    const auction = await SpaceAuction.create({
      space: space._id,
      period: '2099-04',
      periodStart: new Date(now.getTime() + 30 * DAY),
      periodEnd: new Date(now.getTime() + 60 * DAY),
      bidsOpenAt: new Date(now.getTime() - HOUR),
      bidsCloseAt: new Date(now.getTime() + HOUR),
      status: AUCTION_STATUS.OPEN,
      reservePrice: 0,
    });

    const winner = await approvedSellerAccount();
    await authed(winner.token)
      .post(`${VENDOR_AUCTIONS}/${auction._id}/bids`)
      .send({ amount: toMinor('1000.00') });

    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });

    await Promise.all([
      spaceAuctionService.awardAuction(auction._id),
      spaceAuctionService.awardAuction(auction._id),
      spaceAuctionService.awardAuction(auction._id),
    ]);

    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(1);
    expect((await SpaceAuction.findById(auction._id)).awardAttempts).toBe(1);
  });

  it('one LIVE booking per space-month, enforced by the database', async () => {
    const { space, booking } = await awardedAuction();

    // A second active booking for the same space and month is refused outright,
    // whatever the application believed.
    await expect(
      SpaceBooking.create({
        auction: new mongoose.Types.ObjectId(),
        space: space._id,
        period: booking.period,
        periodStart: booking.periodStart,
        periodEnd: booking.periodEnd,
        seller: new mongoose.Types.ObjectId(),
        winningBid: new mongoose.Types.ObjectId(),
        winningAmount: toMinor('9999.00'),
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('an UNSOLD auction leaves no booking at all', async () => {
    const space = await makeSpace();
    const now = new Date();
    const auction = await SpaceAuction.create({
      space: space._id,
      period: '2099-06',
      periodStart: new Date(now.getTime() + 30 * DAY),
      periodEnd: new Date(now.getTime() + 60 * DAY),
      bidsOpenAt: new Date(now.getTime() - HOUR),
      bidsCloseAt: new Date(now.getTime() + HOUR),
      status: AUCTION_STATUS.OPEN,
      reservePrice: toMinor('5000.00'),
    });

    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    await spaceAuctionService.awardClosed({});

    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.UNSOLD);
    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(0);
  });
});

/* ========================================================================== *
 * Release and re-award
 * ========================================================================== */

describe('a released slot frees its booking for the next bidder', () => {
  it('cancels the lapsed booking and books the runner-up', async () => {
    const { auction, winner, runnerUp, booking } = await awardedAuction({ withRunnerUp: true });

    expect(booking.seller.toString()).toBe(winner.seller._id.toString());

    await spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

    const lapsed = await SpaceBooking.findById(booking._id);
    expect(lapsed.displayStatus, 'kept, not deleted').toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
    expect(lapsed.cancelReason).toMatch(/did not pay/i);

    const replacement = await SpaceBooking.findOne({
      auction: auction._id,
      displayStatus: BOOKING_DISPLAY_STATUS.SCHEDULED,
    });

    expect(replacement, 'the runner-up is booked in their place').not.toBeNull();
    expect(replacement.seller.toString()).toBe(runnerUp.seller._id.toString());
    expect(replacement.winningAmount).toBe(toMinor('1000.00'));
    expect(replacement.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
  });

  it('cancelling an auction releases its booking', async () => {
    const { auction, booking } = await awardedAuction();
    const token = await adminToken();

    await authed(token)
      .post(`/api/v1/admin/ad-auctions/${auction._id}/cancel`)
      .send({ reason: 'Placement withdrawn' });

    const fresh = await SpaceBooking.findById(booking._id);
    expect(fresh.displayStatus).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
  });
});

/* ========================================================================== *
 * Reading
 * ========================================================================== */

describe('a vendor reads their own bookings and nobody else’s', () => {
  it('lists and reads their own', async () => {
    const { winner, booking } = await awardedAuction();

    const list = await authed(winner.token).get(VENDOR);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].id).toBe(booking._id.toString());
    expect(list.body.data[0].winningAmount).toBe(toMinor('2500.00'));

    const one = await authed(winner.token).get(`${VENDOR}/${booking._id}`);
    expect(one.status).toBe(200);
    expect(one.body.data.booking.period).toBe('2099-03');
    expect(one.body.data.booking.space.key).toBeTruthy();
  });

  it('answers 404 for another vendor’s booking — not 403', async () => {
    const { booking } = await awardedAuction();
    const stranger = await approvedSellerAccount();

    const res = await authed(stranger.token).get(`${VENDOR}/${booking._id}`);

    // Not found, because a booking they do not hold is not theirs to learn
    // the existence of.
    expect(res.status).toBe(404);

    const list = await authed(stranger.token).get(VENDOR);
    expect(list.body.data).toHaveLength(0);
  });

  it('a customer cannot reach the surface at all, and nor can the public', async () => {
    const { booking } = await awardedAuction();
    const customer = await registerAndLogin();

    expect((await authed(customer.token).get(VENDOR)).status).toBe(403);
    expect((await authed(customer.token).get(`${VENDOR}/${booking._id}`)).status).toBe(403);
    expect((await api().get(VENDOR)).status).toBe(401);
  });

  it('an ADMINISTRATOR can inspect seller, space, month, amount and statuses', async () => {
    const { space, winner, booking } = await awardedAuction();
    const token = await adminToken();

    const res = await authed(token).get(`${ADMIN}/${booking._id}`);

    expect(res.status).toBe(200);
    const row = res.body.data.booking;
    expect(row.sellerId).toBe(winner.seller._id.toString());
    expect(row.spaceId).toBe(space._id.toString());
    expect(row.period).toBe('2099-03');
    expect(row.winningAmount).toBe(toMinor('2500.00'));
    expect(row.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(row.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.DRAFT);
    expect(row.displayStatus).toBe(BOOKING_DISPLAY_STATUS.SCHEDULED);
    expect(Array.isArray(row.timeline)).toBe(true);

    const list = await authed(token).get(`${ADMIN}?period=2099-03`);
    expect(list.body.data.length).toBeGreaterThanOrEqual(1);
  });

  it('a vendor cannot reach the admin booking surface', async () => {
    const { winner, booking } = await awardedAuction();

    expect((await authed(winner.token).get(ADMIN)).status).toBe(403);
    expect((await authed(winner.token).get(`${ADMIN}/${booking._id}`)).status).toBe(403);
  });
});

/* ========================================================================== *
 * What STEP 3 deliberately does NOT allow
 * ========================================================================== */

describe('STEP 3 STOPS BEFORE PAYMENT AND CONTENT', () => {
  it('there is no route by which a client supplies an amount or creates a booking', async () => {
    const { winner, auction } = await awardedAuction();

    // No create endpoint on either surface.
    expect(
      (await authed(winner.token).post(VENDOR).send({ auctionId: auction._id, winningAmount: 1 }))
        .status,
    ).toBe(404);

    const token = await adminToken();
    expect((await authed(token).post(ADMIN).send({ winningAmount: 1 })).status).toBe(404);
  });

  it('payment stays PENDING — there is no route that marks it paid', async () => {
    const { winner, booking } = await awardedAuction();
    const token = await adminToken();

    for (const call of [
      authed(winner.token).post(`${VENDOR}/${booking._id}/pay`).send({}),
      authed(winner.token).post(`${VENDOR}/${booking._id}/payment`).send({}),
      authed(token).patch(`${ADMIN}/${booking._id}`).send({ paymentStatus: 'PAID' }),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect((await call).status).toBe(404);
    }

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(
      BOOKING_PAYMENT_STATUS.PENDING,
    );
  });

  it('content assignment is refused, and the booking says so', async () => {
    const { winner, booking } = await awardedAuction();

    const res = await authed(winner.token).get(`${VENDOR}/${booking._id}`);
    expect(res.body.data.booking.canAssignContent).toBe(false);
    expect(res.body.data.booking.contentBlockedReason).toMatch(/payment/i);

    // No route accepts content either.
    expect(
      (await authed(winner.token).post(`${VENDOR}/${booking._id}/content`).send({})).status,
    ).toBe(404);

    // ...and the guard the later step will call refuses this booking today.
    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.canAssignContent()).toBe(false);
    expect(() => spaceBookingService.assertContentAssignable(stored)).toThrow(/payment/i);
  });
});

/* ========================================================================== *
 * The state machines
 * ========================================================================== */

describe('booking transitions are declared, not implied', () => {
  const { bookingPaymentMachine, bookingApprovalMachine, bookingDisplayMachine } =
    spaceBookingService;

  it('payment: PENDING → PAID/FAILED, FAILED → PENDING, PAID → REFUNDED', () => {
    expect(bookingPaymentMachine.can('PENDING', 'PAID')).toBe(true);
    expect(bookingPaymentMachine.can('PENDING', 'FAILED')).toBe(true);
    expect(bookingPaymentMachine.can('FAILED', 'PENDING')).toBe(true);
    expect(bookingPaymentMachine.can('PAID', 'REFUNDED')).toBe(true);

    expect(bookingPaymentMachine.can('PENDING', 'REFUNDED')).toBe(false);
    expect(bookingPaymentMachine.can('REFUNDED', 'PAID')).toBe(false);
    expect(() => bookingPaymentMachine.assertTransition('PAID', 'PENDING')).toThrow();
  });

  it('approval: DRAFT → SUBMITTED → APPROVED/REJECTED, REJECTED → DRAFT, APPROVED → SUBMITTED', () => {
    expect(bookingApprovalMachine.can('DRAFT', 'SUBMITTED')).toBe(true);
    expect(bookingApprovalMachine.can('SUBMITTED', 'APPROVED')).toBe(true);
    expect(bookingApprovalMachine.can('SUBMITTED', 'REJECTED')).toBe(true);
    expect(bookingApprovalMachine.can('REJECTED', 'DRAFT')).toBe(true);
    // A revision re-enters review; the approved snapshot keeps serving.
    expect(bookingApprovalMachine.can('APPROVED', 'SUBMITTED')).toBe(true);

    expect(bookingApprovalMachine.can('DRAFT', 'APPROVED')).toBe(false);
    expect(() => bookingApprovalMachine.assertTransition('APPROVED', 'DRAFT')).toThrow();
  });

  it('display: SCHEDULED → LIVE/CANCELLED, LIVE → ENDED/CANCELLED, and both ends are terminal', () => {
    expect(bookingDisplayMachine.can('SCHEDULED', 'LIVE')).toBe(true);
    expect(bookingDisplayMachine.can('SCHEDULED', 'CANCELLED')).toBe(true);
    expect(bookingDisplayMachine.can('LIVE', 'ENDED')).toBe(true);
    expect(bookingDisplayMachine.can('LIVE', 'CANCELLED')).toBe(true);

    expect(bookingDisplayMachine.can('ENDED', 'LIVE')).toBe(false);
    expect(bookingDisplayMachine.can('CANCELLED', 'SCHEDULED')).toBe(false);
    expect(() => bookingDisplayMachine.assertTransition('ENDED', 'LIVE')).toThrow();
  });

  it('moving an axis records who did it and what it was before', async () => {
    const { booking } = await awardedAuction();
    const stored = await SpaceBooking.findById(booking._id);

    spaceBookingService.moveBooking(stored, 'DISPLAY', BOOKING_DISPLAY_STATUS.CANCELLED, {
      byType: 'ADMIN',
      note: 'Withdrawn',
    });
    await stored.save();

    const last = (await SpaceBooking.findById(booking._id)).statusHistory.at(-1);
    expect(last.axis).toBe('DISPLAY');
    expect(last.from).toBe(BOOKING_DISPLAY_STATUS.SCHEDULED);
    expect(last.to).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);
    expect(last.byType).toBe('ADMIN');
    expect(last.note).toBe('Withdrawn');
  });

  it('refuses an undeclared transition on a real booking', async () => {
    const { booking } = await awardedAuction();
    const stored = await SpaceBooking.findById(booking._id);

    expect(() =>
      spaceBookingService.moveBooking(stored, 'PAYMENT', BOOKING_PAYMENT_STATUS.REFUNDED),
    ).toThrow();

    expect(stored.paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
  });
});
