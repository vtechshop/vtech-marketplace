import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_APPROVAL_STATUS,
  BOOKING_DISPLAY_STATUS,
  CHANNELS,
  PRODUCT_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import User from '../../src/models/User.js';
import Notification from '../../src/models/Notification.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';
import spaceBookingService from '../../src/services/spaceBooking.service.js';
import { DOMAIN_EVENTS, on } from '../../src/domain/events.js';
import { NOTIFICATION_TYPES } from '../../src/constants/notifications.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  SPONSORED PLACEMENT NOTIFICATIONS
 * ==========================================================================
 *
 * The system this covers sells a month of a fixed slot at auction, and gives the
 * winner a payment window measured in hours. Before these notifications existed
 * that window ran in complete silence: a vendor could win a placement, never be
 * told, and lose it to the next bidder 48 hours later.
 *
 * Ordered by what a wrong answer costs:
 *
 *   1. Does a competitor learn who bid, or what they bid?   (the worst — a
 *      commercial leak, and permanent once sent)
 *   2. Does a notification reach the WRONG vendor?          (same class)
 *   3. Can a notification failure break an award, a payment
 *      or a moderation decision?                            (silent data loss)
 *   4. Does a sweep that runs every fifteen minutes send
 *      the same message ninety times?                       (spam, and it is
 *      the reason the reminder is keyed rather than flagged)
 *   5. Does the vendor get told at all?
 *
 * Assertions read the DATABASE. A handler that answers 200 while writing
 * something else is exactly the failure being tested for.
 */

const VENDOR = '/api/v1/vendor/ad-bookings';
const ADMIN = '/api/v1/admin/ad-bookings';
const WEBHOOK = '/api/v1/ad-space/payments/webhook/mock';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const PRICE = toMinor('2500.00');
const LOWER = toMinor('1800.00');

/** A month far enough out that no other suite's data can sit in it. */
const PERIOD = '2099-08';
const PERIOD_LABEL = 'August 2099';

async function adminToken() {
  const admin = await registerAndLogin();
  await User.updateOne({ email: admin.email }, { $set: { roles: [ROLES.ADMIN] } });
  const login = await api()
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password: admin.password });
  return login.body.data.accessToken;
}

async function approvedSellerAccount(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller } = await makeSeller({
    user: { _id: account.user.id },
    ...(businessName && { businessName }),
  });
  return { ...account, seller };
}

const uniqueKey = (prefix) =>
  `${prefix}_${Date.now()}_${Math.floor(Math.random() * 100_000)}`.toUpperCase();

async function ensureIndexes() {
  await Promise.all([
    SponsoredSpace.init(),
    SpaceAuction.init(),
    SpaceBid.init(),
    SpaceBooking.init(),
    SpacePayment.init(),
    Notification.init(),
  ]);
}

async function publishedProduct(seller) {
  const product = await makeProduct({
    seller,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({ mrp: toMinor('599.00'), retailPrice: toMinor('499.00'), offerPrice: undefined }),
  });
  product.status = PRODUCT_STATUS.PUBLISHED;
  product.publishedAt = new Date();
  await product.save();
  return product;
}

/**
 * An auction with a real winner, driven through the real bid and award paths.
 *
 * `runnerUp` adds a SECOND, lower bidder. That is what makes the isolation
 * questions answerable at all: without a loser in the database, "the loser was
 * not told" is true for the wrong reason.
 */
async function awardedAuction({ runnerUp = false } = {}) {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: 'Home hero banner',
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const now = new Date();

  /**
   * The bounds come from the PERIOD, via the same helper the generator uses.
   *
   * Hand-picking "thirty days out" and calling it 2099-08 would make the month
   * string and the dates disagree, which cannot happen in production and would
   * quietly make an assertion about the month label meaningless.
   */
  const { periodStart, periodEnd } = spaceAuctionService.periodBounds(PERIOD);

  const auction = await SpaceAuction.create({
    space: space._id,
    period: PERIOD,
    periodStart,
    periodEnd,
    bidsOpenAt: new Date(now.getTime() - HOUR),
    bidsCloseAt: new Date(now.getTime() + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  let loser = null;
  if (runnerUp) {
    loser = await approvedSellerAccount('Rival Trading Company');
    await authed(loser.token)
      .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
      .send({ amount: LOWER });
  }

  const winner = await approvedSellerAccount('Winning Traders');
  await authed(winner.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount: PRICE });

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});

  const booking = await SpaceBooking.findOne({ auction: auction._id });

  return { space, auction, winner, loser, booking, now, periodStart, periodEnd };
}

/** Settle a booking through the real webhook, as the product does. */
async function payFor(winner, booking) {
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

  return SpaceBooking.findById(booking._id);
}

/** A paid booking carrying submitted creative, waiting on a moderator. */
async function submittedCreative() {
  const context = await awardedAuction();
  await payFor(context.winner, context.booking);

  const product = await publishedProduct(context.winner.seller);
  await authed(context.winner.token)
    .patch(`${VENDOR}/${context.booking._id}/content`)
    .send({ productId: product.id, headline: 'Winter tools sale' });
  await authed(context.winner.token)
    .post(`${VENDOR}/${context.booking._id}/content/submit`)
    .send({});

  return context;
}

const notificationsFor = (userId, type) =>
  Notification.find({ recipient: userId, ...(type && { type }) }).lean();

/** Everything a notification could possibly leak, as one searchable string. */
const textOf = (notification) =>
  JSON.stringify({
    title: notification.title,
    body: notification.body,
    data: notification.data,
    link: notification.link,
  });

/* ========================================================================== *
 * 1. The winner is told, and the clock is explained
 * ========================================================================== */

describe('winning an auction reaches the winner', () => {
  it('tells the winning vendor, naming the space, the month, the amount and the deadline', async () => {
    const { winner, auction, space } = await awardedAuction();

    const [won] = await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON');
    expect(won, 'the winner was notified').toBeDefined();
    expect(won.recipientType).toBe('VENDOR');
    expect(won.category).toBe('ADS');

    // The space and the month, so a vendor holding several placements knows
    // which one this is about.
    expect(won.data.spaceName).toBe(space.name);
    expect(won.data.period).toBe(PERIOD_LABEL);

    // Their own winning amount, formatted by the subscriber.
    expect(won.data.winning).toContain('2,500');

    // The deadline, and the window it came from.
    const stored = await SpaceAuction.findById(auction._id);
    expect(stored.paymentDeadlineAt).not.toBeNull();
    expect(won.data.deadline, 'a deadline a person can act on').toBeTruthy();
    expect(won.data.hours, 'the configured winnerPaymentHours').toBe(48);
    expect(won.body).toContain('48');
  });

  it('links to a vendor route that still exists', async () => {
    const { winner } = await awardedAuction();

    const [won] = await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON');
    expect(won.link).toBe('/vendor/ad-bookings');

    // The pay-per-click screens these replaced are gone.
    expect(won.link).not.toMatch(/\/vendor\/ads/);
    expect(won.link).not.toMatch(/\/ads\//);
  });

  it('uses the window the auction actually granted, not whatever the setting says now', async () => {
    const { winner, auction } = await awardedAuction();

    const stored = await SpaceAuction.findById(auction._id);
    const granted = Math.round((stored.paymentDeadlineAt - stored.awardedAt) / HOUR);

    const [won] = await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON');
    expect(won.data.hours).toBe(granted);
  });
});

/* ========================================================================== *
 * 2. Nobody else hears about it — the expensive question
 * ========================================================================== */

describe('SECURITY: an auction tells one vendor and no other', () => {
  it('sends the winner notification to the winner ONLY', async () => {
    const { winner, loser } = await awardedAuction({ runnerUp: true });

    expect(await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON')).toHaveLength(1);
    expect(
      await notificationsFor(loser.user.id, 'SPACE_AUCTION_WON'),
      'the losing bidder was not told somebody else won',
    ).toHaveLength(0);
  });

  it('never names the rival, or what the rival bid, in the winner notification', async () => {
    const { winner, loser } = await awardedAuction({ runnerUp: true });

    const [won] = await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON');
    const text = textOf(won);

    expect(text).not.toContain('Rival Trading Company');
    expect(text).not.toContain(loser.user.id.toString());
    expect(text).not.toContain(loser.seller._id.toString());
    // The losing bid, formatted and unformatted.
    expect(text).not.toContain('1,800');
    expect(text).not.toContain(String(LOWER));
  });

  it('never names the new winner when telling a lapsed one they lost the slot', async () => {
    const { winner, loser, auction } = await awardedAuction({ runnerUp: true });

    // The window elapses with nothing paid: the slot goes to the runner-up.
    await spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

    const [expired] = await notificationsFor(winner.user.id, 'SPACE_AWARD_EXPIRED');
    expect(expired, 'the lapsed winner was told').toBeDefined();

    const reAwarded = await SpaceAuction.findById(auction._id);
    expect(reAwarded.winner.toString(), 'the slot moved on').toBe(loser.seller._id.toString());

    const text = textOf(expired);
    expect(text).not.toContain('Rival Trading Company');
    expect(text).not.toContain(loser.user.id.toString());
    expect(text).not.toContain(loser.seller._id.toString());

    // It reports what THEY offered, which is theirs to know.
    expect(expired.data.winning).toContain('2,500');
  });

  it('awards the runner-up and tells only them', async () => {
    const { winner, loser } = await awardedAuction({ runnerUp: true });

    await spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

    const [runnerUpWon] = await notificationsFor(loser.user.id, 'SPACE_AUCTION_WON');
    expect(runnerUpWon, 'the runner-up learned they now hold the slot').toBeDefined();
    expect(runnerUpWon.data.winning).toContain('1,800');

    // And the lapsed winner was not told a second time that they won.
    expect(await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON')).toHaveLength(1);
  });

  it('keeps a vendor out of another vendor notification list entirely', async () => {
    const { winner, loser } = await awardedAuction({ runnerUp: true });

    for (const notification of await notificationsFor(loser.user.id)) {
      expect(notification.recipient.toString()).toBe(loser.user.id.toString());
    }
    for (const notification of await notificationsFor(winner.user.id)) {
      expect(notification.recipient.toString()).toBe(winner.user.id.toString());
    }
  });
});

/* ========================================================================== *
 * 3. Moderation decisions reach the advertiser
 * ========================================================================== */

describe('creative moderation tells the vendor', () => {
  it('tells the right vendor their creative was approved', async () => {
    const { winner, booking, space } = await submittedCreative();
    const token = await adminToken();

    const res = await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});
    expect(res.status).toBe(200);

    const [approved] = await notificationsFor(winner.user.id, 'SPACE_CONTENT_APPROVED');
    expect(approved).toBeDefined();
    expect(approved.data.spaceName).toBe(space.name);
    expect(approved.data.period).toBe(PERIOD_LABEL);
    expect(approved.link).toBe('/vendor/ad-bookings');
  });

  it('tells the right vendor their creative was rejected, with the reason a moderator wrote', async () => {
    const { winner, booking } = await submittedCreative();
    const token = await adminToken();

    const res = await authed(token)
      .post(`${ADMIN}/${booking._id}/content/reject`)
      .send({ reason: 'The headline overstates the discount.' });
    expect(res.status).toBe(200);

    const [rejected] = await notificationsFor(winner.user.id, 'SPACE_CONTENT_REJECTED');
    expect(rejected).toBeDefined();
    expect(rejected.data.reason).toBe('The headline overstates the discount.');
    // Action is required, and the body says so.
    expect(rejected.body).toMatch(/submit a revised version/i);
  });

  it('tells the vendor AGAIN when a resubmitted creative is rejected a second time', async () => {
    const { winner, booking } = await submittedCreative();
    const token = await adminToken();

    await authed(token)
      .post(`${ADMIN}/${booking._id}/content/reject`)
      .send({ reason: 'First problem.' });

    // The vendor fixes it and resubmits.
    await authed(winner.token)
      .patch(`${VENDOR}/${booking._id}/content`)
      .send({ headline: 'A more careful headline' });
    await authed(winner.token).post(`${VENDOR}/${booking._id}/content/submit`).send({});

    await authed(token)
      .post(`${ADMIN}/${booking._id}/content/reject`)
      .send({ reason: 'Second problem.' });

    /**
     * TWO notifications, not one. The idempotency key carries the decision
     * instant precisely so a second decision is not mistaken for a replay of
     * the first — being told once about two rejections is how a vendor sits
     * waiting on a placement that is never going to run.
     */
    const rejections = await notificationsFor(winner.user.id, 'SPACE_CONTENT_REJECTED');
    expect(rejections).toHaveLength(2);
    expect(rejections.map((n) => n.data.reason).sort()).toEqual([
      'First problem.',
      'Second problem.',
    ]);
  });
});

/* ========================================================================== *
 * 4. The month starts and the month ends
 * ========================================================================== */

describe('the display lifecycle tells the vendor', () => {
  async function livePlacement() {
    const context = await submittedCreative();
    const token = await adminToken();
    await authed(token).post(`${ADMIN}/${context.booking._id}/content/approve`).send({});

    return { ...context, token };
  }

  it('tells the vendor when the placement goes LIVE', async () => {
    const { winner, booking, space, periodStart } = await livePlacement();

    const inMonth = new Date(periodStart.getTime() + DAY);
    await spaceBookingService.goLive({ now: inMonth });

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.displayStatus).toBe(BOOKING_DISPLAY_STATUS.LIVE);

    const [live] = await notificationsFor(winner.user.id, 'SPACE_PLACEMENT_LIVE');
    expect(live).toBeDefined();
    expect(live.data.spaceName).toBe(space.name);
    expect(live.channels, 'in-app only; a scheduled start is not email-worthy').toEqual(['IN_APP']);
  });

  it('tells the vendor when the placement ENDS', async () => {
    const { winner, booking, periodStart, periodEnd } = await livePlacement();

    await spaceBookingService.goLive({ now: new Date(periodStart.getTime() + DAY) });
    await spaceBookingService.endElapsed({ now: new Date(periodEnd.getTime() + DAY) });

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.displayStatus).toBe(BOOKING_DISPLAY_STATUS.ENDED);

    const [ended] = await notificationsFor(winner.user.id, 'SPACE_PLACEMENT_ENDED');
    expect(ended).toBeDefined();
    expect(ended.body).toMatch(/no longer showing/i);
  });
});

/* ========================================================================== *
 * 5. A sweep that runs every fifteen minutes must not shout
 * ========================================================================== */

describe('repeated housekeeping does not repeat notifications', () => {
  it('reminds an unpaid winner ONCE, however many times the sweep runs', async () => {
    const { winner } = await awardedAuction();

    // Past the halfway point of the 48-hour window, three sweeps in a row.
    const late = new Date(Date.now() + 25 * HOUR);
    await spaceAuctionService.remindUnpaidWinners({ now: late });
    await spaceAuctionService.remindUnpaidWinners({ now: late });
    await spaceAuctionService.remindUnpaidWinners({ now: late });

    const reminders = await notificationsFor(winner.user.id, 'SPACE_PAYMENT_DUE');
    expect(reminders).toHaveLength(1);
    expect(reminders[0].data.deadline).toBeTruthy();
    expect(reminders[0].body).toMatch(/released to the next bidder/i);
  });

  it('does not remind before the window is half gone', async () => {
    const { winner } = await awardedAuction();

    await spaceAuctionService.remindUnpaidWinners({ now: new Date(Date.now() + 1 * HOUR) });

    expect(await notificationsFor(winner.user.id, 'SPACE_PAYMENT_DUE')).toHaveLength(0);
  });

  it('does not remind a winner who has already paid', async () => {
    const { winner, booking } = await awardedAuction();
    await payFor(winner, booking);

    await spaceAuctionService.remindUnpaidWinners({ now: new Date(Date.now() + 25 * HOUR) });

    expect(await notificationsFor(winner.user.id, 'SPACE_PAYMENT_DUE')).toHaveLength(0);
  });

  it('does not duplicate the LIVE or ENDED notification across overlapping sweeps', async () => {
    const { winner, booking, periodStart, periodEnd } = await submittedCreative();
    const token = await adminToken();
    await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});

    const inMonth = new Date(periodStart.getTime() + DAY);
    await spaceBookingService.goLive({ now: inMonth });
    await spaceBookingService.goLive({ now: inMonth });

    const after = new Date(periodEnd.getTime() + DAY);
    await spaceBookingService.endElapsed({ now: after });
    await spaceBookingService.endElapsed({ now: after });

    expect(await notificationsFor(winner.user.id, 'SPACE_PLACEMENT_LIVE')).toHaveLength(1);
    expect(await notificationsFor(winner.user.id, 'SPACE_PLACEMENT_ENDED')).toHaveLength(1);
  });

  it('does not duplicate the winner notification when housekeeping runs twice', async () => {
    const { winner } = await awardedAuction();

    await spaceAuctionService.runHousekeeping({ now: new Date(Date.now() + 3 * HOUR) });
    await spaceAuctionService.runHousekeeping({ now: new Date(Date.now() + 3 * HOUR) });

    expect(await notificationsFor(winner.user.id, 'SPACE_AUCTION_WON')).toHaveLength(1);
  });
});

/* ========================================================================== *
 * 6. A failed payment attempt
 * ========================================================================== */

describe('a failed payment attempt tells the vendor it can be retried', () => {
  it('notifies on FAILED, and says the deadline still stands', async () => {
    const { winner, booking } = await awardedAuction();

    const started = await authed(winner.token).post(`${VENDOR}/${booking._id}/payments`).send({});
    const payment = await SpacePayment.findById(started.body.data.payment.id);

    const body = JSON.stringify({
      id: `evt_${Math.random().toString(16).slice(2)}`,
      paymentId: payment.providerPaymentId,
      status: 'FAILED',
      amount: PRICE,
      currency: 'INR',
    });
    await api().post(WEBHOOK).set('x-mock-signature', signWebhookBody(body)).type('json').send(body);

    const [failed] = await notificationsFor(winner.user.id, 'SPACE_PAYMENT_FAILED');
    expect(failed).toBeDefined();
    expect(failed.body).toMatch(/try again/i);

    // The provider's own words are never repeated into a stored notification.
    expect(failed.data.reason).toBe('The payment was not completed.');

    // And the booking is still theirs to pay for.
    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.paymentStatus).not.toBe('PAID');
  });
});

/* ========================================================================== *
 * 7. A notification can never break the business flow
 * ========================================================================== */

describe('notification failure leaves the core state correct', () => {
  it('a throwing subscriber does not fail a moderation decision', async () => {
    const { winner, booking } = await submittedCreative();
    const token = await adminToken();

    // A handler that explodes, registered alongside the real one.
    const off = on(DOMAIN_EVENTS.SPACE_CONTENT_APPROVED, async () => {
      throw new Error('subscriber exploded');
    });

    try {
      const res = await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});
      expect(res.status, 'the approval still succeeded').toBe(200);
    } finally {
      off();
    }

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.approvalStatus).toBe(BOOKING_APPROVAL_STATUS.APPROVED);
    expect(stored.approvedContent, 'the serving snapshot was still taken').not.toBeNull();

    // The real subscriber still ran; one broken handler does not silence another.
    expect(await notificationsFor(winner.user.id, 'SPACE_CONTENT_APPROVED')).toHaveLength(1);
  });

  it('an award still completes when notification creation throws', async () => {
    const spy = vi
      .spyOn(Notification, 'create')
      .mockRejectedValue(new Error('notification store is down'));

    let auctionId;
    let winnerSeller;
    try {
      const context = await awardedAuction();
      auctionId = context.auction._id;
      winnerSeller = context.winner.seller._id;
    } finally {
      spy.mockRestore();
    }

    // The money side is intact even though nothing could be sent.
    const stored = await SpaceAuction.findById(auctionId);
    expect(stored.status).toBe(AUCTION_STATUS.AWARDED);
    expect(stored.winner.toString()).toBe(winnerSeller.toString());
    expect(stored.winningAmount).toBe(PRICE);
    expect(stored.paymentDeadlineAt).not.toBeNull();

    const booking = await SpaceBooking.findOne({ auction: auctionId });
    expect(booking, 'the booking the winner will pay for exists').not.toBeNull();
    expect(booking.winningAmount).toBe(PRICE);
  });

  it('a placement still goes live when notification creation throws', async () => {
    const { booking, periodStart } = await submittedCreative();
    const token = await adminToken();
    await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});

    const spy = vi
      .spyOn(Notification, 'create')
      .mockRejectedValue(new Error('notification store is down'));

    try {
      const result = await spaceBookingService.goLive({ now: new Date(periodStart.getTime() + DAY) });
      expect(result.started).toBe(1);
    } finally {
      spy.mockRestore();
    }

    const stored = await SpaceBooking.findById(booking._id);
    expect(stored.displayStatus).toBe(BOOKING_DISPLAY_STATUS.LIVE);
  });
});

/* ========================================================================== *
 * 8. Two ad products, two vocabularies
 *
 * On this branch the pay-per-click campaigns run BESIDE the monthly
 * placements, each with its own events and notifications. The checks below
 * hold the line between them: a placement never speaks in the campaign
 * vocabulary, and every placement notification is a vendor's and leads to a
 * placement screen. (Whether campaign events exist is the campaign suite's
 * business, not this one's.)
 * ========================================================================== */

describe('placement notifications stay in their own vocabulary', () => {
  it('a full placement lifecycle emits nothing from the campaign (AD_) vocabulary', async () => {
    const { winner, booking, periodStart, periodEnd } = await submittedCreative();
    const token = await adminToken();
    await authed(token).post(`${ADMIN}/${booking._id}/content/approve`).send({});
    await spaceBookingService.goLive({ now: new Date(periodStart.getTime() + DAY) });
    await spaceBookingService.endElapsed({ now: new Date(periodEnd.getTime() + DAY) });

    const everything = await notificationsFor(winner.user.id);
    expect(everything.length).toBeGreaterThan(0);

    for (const notification of everything) {
      expect(notification.type).not.toMatch(/^AD_/);
      expect(notification.type).not.toMatch(/CAMPAIGN/);
    }
  });

  it('points no sponsored notification at a deleted route', () => {
    const spaceTypes = Object.entries(NOTIFICATION_TYPES).filter(([type]) =>
      type.startsWith('SPACE_'),
    );
    expect(spaceTypes.length).toBe(12);

    for (const [type, definition] of spaceTypes) {
      const link = definition.link?.({});
      expect(link, `${type} has a link`).toBeTruthy();
      expect(['/vendor/ad-auctions', '/vendor/ad-bookings'], `${type} -> ${link}`).toContain(link);
    }
  });

  it('addresses every sponsored notification to a VENDOR', () => {
    for (const [type, definition] of Object.entries(NOTIFICATION_TYPES)) {
      if (!type.startsWith('SPACE_')) continue;
      expect(definition.audience, `${type}`).toBe('VENDOR');
      expect(definition.category, `${type}`).toBe('ADS');
    }
  });
});
