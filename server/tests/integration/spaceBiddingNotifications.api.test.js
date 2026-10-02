import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { AUCTION_STATUS, BOOKING_PAYMENT_STATUS, SPACE_PLACEMENT } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor, formatMoney } from '../../src/utils/money.js';
import Notification from '../../src/models/Notification.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService, { CLOSING_SOON_LEAD_HOURS } from '../../src/services/spaceAuction.service.js';
import { DOMAIN_EVENTS, emit } from '../../src/domain/events.js';
import { signWebhookBody } from '../../src/services/payment/providers/mock.provider.js';

/**
 * ==========================================================================
 *  SPONSORED PLACEMENT NOTIFICATIONS — the bidding, and the money arriving
 * ==========================================================================
 *
 * `spaceNotifications.api.test.js` covers what a WINNER is told. This covers
 * what the bidding itself says, to everyone who took part:
 *
 *   SPACE_BID_OUTBID            you were leading and now you are not
 *   SPACE_AUCTION_CLOSING_SOON  bidding closes within the day
 *   SPACE_AUCTION_LOST          the outcome is final, and it was not you
 *   SPACE_PAYMENT_RECEIVED      your payment was applied
 *
 * Ordered by what a wrong answer costs:
 *
 *   1. Does anyone learn who else bid, or who won?           (a commercial leak)
 *   2. Is somebody told they LOST while they may still win?  (they stop watching
 *      a slot that is about to be offered to them)
 *   3. Is "payment received" said for money that was taken
 *      but applied to nothing?                               (the P0 this must
 *      never contradict)
 *   4. Does a sweep that runs repeatedly say it repeatedly?
 *   5. Is the right person told at all?
 *
 * There is no "auction opened" notification and none is tested: nothing records
 * which sellers want to hear about a space, so it has no audience to address.
 *
 * Assertions read the DATABASE.
 */

const VENDOR = '/api/v1/vendor/ad-bookings';
const WEBHOOK = '/api/v1/ad-space/payments/webhook/mock';

const HOUR = 60 * 60 * 1000;
const LOW = toMinor('1000.00');
const MID = toMinor('1800.00');
const HIGH = toMinor('2500.00');

const PERIOD = '2099-08';
const PERIOD_LABEL = 'August 2099';
const SPACE_NAME = 'Home hero banner';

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

async function seller(businessName) {
  const account = await registerAndLogin({ role: ROLES.VENDOR });
  const { seller: profile } = await makeSeller({ user: { _id: account.user.id }, businessName });
  return { ...account, seller: profile, businessName };
}

/** An OPEN auction whose bidding closes `closesIn` from now. */
async function openAuction({ closesIn = HOUR } = {}) {
  await ensureIndexes();

  const space = await SponsoredSpace.create({
    key: uniqueKey('HOME_HERO'),
    name: SPACE_NAME,
    placement: SPACE_PLACEMENT.HOME,
    slotCount: 1,
    reservePrice: 0,
    isActive: true,
    createdBy: new mongoose.Types.ObjectId(),
  });

  const now = Date.now();
  const { periodStart, periodEnd } = spaceAuctionService.periodBounds(PERIOD);

  return SpaceAuction.create({
    space: space._id,
    period: PERIOD,
    periodStart,
    periodEnd,
    bidsOpenAt: new Date(now - HOUR),
    bidsCloseAt: new Date(now + closesIn),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });
}

/** A bid through the real endpoint. Fails loudly: a fixture that did not bid proves nothing. */
async function bid(account, auction, amount) {
  const response = await authed(account.token)
    .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
    .send({ amount });
  if (response.status !== 201) {
    throw new Error(`bid fixture failed: ${response.status} ${JSON.stringify(response.body)}`);
  }
  return response.body.data.bid;
}

/** Three bidders, lowest first, so the last bid wins. Closed and awarded through the real sweeps. */
async function decidedAuction() {
  const auction = await openAuction();
  const third = await seller('Third Place Supplies');
  const runnerUp = await seller('Rival Trading Company');
  const winner = await seller('Winning Traders');

  await bid(third, auction, LOW);
  await bid(runnerUp, auction, MID);
  await bid(winner, auction, HIGH);

  await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
  await spaceAuctionService.awardClosed({});

  const booking = await SpaceBooking.findOne({ auction: auction._id });
  if (String(booking.seller) !== String(winner.seller._id)) {
    throw new Error('fixture: the highest bidder did not win');
  }

  return { auction, third, runnerUp, winner, booking };
}

async function startPayment(account, booking) {
  const started = await authed(account.token).post(`${VENDOR}/${booking._id}/payments`).send({});
  if (started.status !== 201) {
    throw new Error(`payment fixture failed: ${started.status} ${JSON.stringify(started.body)}`);
  }
  return SpacePayment.findById(started.body.data.payment.id);
}

/** A signed callback, exactly as the mock gateway would send one. */
function webhook(payment, { status = 'PAID', amount = payment.amount } = {}) {
  const raw = JSON.stringify({
    id: `evt_${Math.random().toString(16).slice(2)}`,
    type: 'payment.update',
    paymentId: payment.providerPaymentId,
    status,
    amount,
    currency: 'INR',
    reference: 'mock-ref',
  });
  return api().post(WEBHOOK).set('x-mock-signature', signWebhookBody(raw)).type('json').send(raw);
}

const lapseTheWindow = () =>
  spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

const told = (account, type) => Notification.find({ recipient: account.user.id, type }).lean();
const count = (account, type) => Notification.countDocuments({ recipient: account.user.id, type });

/** Everything a notification could possibly leak, as one searchable string. */
const textOf = (notification) =>
  JSON.stringify({
    title: notification.title,
    body: notification.body,
    data: notification.data,
    link: notification.link,
  });

/** Nothing about `other` appears in a message meant for somebody else. */
function expectSilentAbout(notification, other, { amount } = {}) {
  const text = textOf(notification);
  expect(text).not.toContain(other.businessName);
  expect(text).not.toContain(String(other.seller._id));
  expect(text).not.toContain(String(other.user.id));
  expect(text).not.toContain(other.email);
  if (amount !== undefined) expect(text).not.toContain(formatMoney(amount));
}

const emailsFor = (notification) =>
  NotificationDelivery.countDocuments({ notification: notification._id, channel: 'EMAIL' });

/* ========================================================================== *
 * 1. Outbid
 * ========================================================================== */

describe('being outbid tells the bidder who was displaced, and only them', () => {
  it('tells the displaced leader their own bid and the amount now leading — never whose it is', async () => {
    const auction = await openAuction();
    const first = await seller('First Bidder Mills');
    const second = await seller('Second Bidder Works');

    await bid(first, auction, MID);
    expect(await count(first, 'SPACE_BID_OUTBID')).toBe(0);

    await bid(second, auction, HIGH);

    const [notification, ...rest] = await told(first, 'SPACE_BID_OUTBID');
    expect(rest).toEqual([]);
    expect(notification.recipientType).toBe('VENDOR');
    expect(notification.title).toContain(SPACE_NAME);
    expect(notification.body).toContain(PERIOD_LABEL);
    expect(notification.body).toContain(formatMoney(MID));
    expect(notification.body).toContain(formatMoney(HIGH));
    expect(notification.link).toBe(`/vendor/ad-auctions/${auction._id}`);
    expectSilentAbout(notification, second);

    // In-app only: one bidder can be outbid many times in one auction.
    expect(await emailsFor(notification)).toBe(0);

    // The bidder who took the lead has been outbid by nobody.
    expect(await count(second, 'SPACE_BID_OUTBID')).toBe(0);
  });

  it('does not tell a seller who raised their own bid that they were outbid', async () => {
    const auction = await openAuction();
    const only = await seller('Only Bidder Mills');

    await bid(only, auction, MID);
    await bid(only, auction, HIGH);

    expect(await count(only, 'SPACE_BID_OUTBID')).toBe(0);
  });

  it('tells a bidder again when they bid again and are outbid again — and never twice for one displacement', async () => {
    const auction = await openAuction();
    const first = await seller('First Bidder Mills');
    const second = await seller('Second Bidder Works');

    const opening = await bid(first, auction, LOW);
    await bid(second, auction, MID); // first is outbid — once
    await bid(first, auction, HIGH); // second is outbid — once
    await bid(second, auction, toMinor('3000.00')); // first is outbid — again

    expect(await count(first, 'SPACE_BID_OUTBID')).toBe(2);
    expect(await count(second, 'SPACE_BID_OUTBID')).toBe(1);

    // The same displacement, replayed: refused by the notification's own key.
    await emit(DOMAIN_EVENTS.SPACE_BID_OUTBID, { auctionId: auction._id, bidId: opening.id });
    await emit(DOMAIN_EVENTS.SPACE_BID_OUTBID, { auctionId: auction._id, bidId: opening.id });

    expect(await count(first, 'SPACE_BID_OUTBID')).toBe(2);
    expect(await count(second, 'SPACE_BID_OUTBID')).toBe(1);
  });

  it('is not "lost": being outbid while bidding is open says nothing final', async () => {
    const auction = await openAuction();
    const first = await seller('First Bidder Mills');
    const second = await seller('Second Bidder Works');

    await bid(first, auction, MID);
    await bid(second, auction, HIGH);

    expect(await count(first, 'SPACE_AUCTION_LOST')).toBe(0);
    expect(await count(second, 'SPACE_AUCTION_LOST')).toBe(0);
  });
});

/* ========================================================================== *
 * 2. Closing soon
 * ========================================================================== */

describe('bidding about to close tells the auction’s bidders, once', () => {
  it('tells each bidder once, with their own bid, however many times the sweep runs', async () => {
    const auction = await openAuction({ closesIn: 2 * HOUR });
    const leader = await seller('Leading Bidder Mills');
    const trailer = await seller('Trailing Bidder Works');
    const bystander = await seller('Never Bid Traders');

    await bid(trailer, auction, MID);
    await bid(leader, auction, HIGH);

    const first = await spaceAuctionService.remindClosingSoon({});
    expect(first.closingSoon).toBe(1);
    await spaceAuctionService.remindClosingSoon({});
    await spaceAuctionService.remindClosingSoon({});

    const [toLeader, ...moreLeader] = await told(leader, 'SPACE_AUCTION_CLOSING_SOON');
    const [toTrailer, ...moreTrailer] = await told(trailer, 'SPACE_AUCTION_CLOSING_SOON');
    expect(moreLeader).toEqual([]);
    expect(moreTrailer).toEqual([]);

    expect(toLeader.title).toContain(SPACE_NAME);
    expect(toLeader.body).toContain(PERIOD_LABEL);
    expect(toLeader.body).toContain(formatMoney(HIGH));
    expect(toLeader.link).toBe(`/vendor/ad-auctions/${auction._id}`);
    expect(toTrailer.body).toContain(formatMoney(MID));

    // Each is told about their own bid and nothing about the other bidder.
    expectSilentAbout(toLeader, trailer, { amount: MID });
    expectSilentAbout(toTrailer, leader, { amount: HIGH });

    // A seller who did not bid on this auction is not part of it.
    expect(await count(bystander, 'SPACE_AUCTION_CLOSING_SOON')).toBe(0);

    // Once per bidder, so it is worth an email.
    expect(await emailsFor(toLeader)).toBe(1);
    expect(await emailsFor(toTrailer)).toBe(1);
  });

  it('says nothing while closing is more than the lead time away', async () => {
    const auction = await openAuction({ closesIn: (CLOSING_SOON_LEAD_HOURS + 6) * HOUR });
    const bidder = await seller('Early Bidder Mills');
    await bid(bidder, auction, MID);

    expect((await spaceAuctionService.remindClosingSoon({})).closingSoon).toBe(0);
    expect(await count(bidder, 'SPACE_AUCTION_CLOSING_SOON')).toBe(0);

    // The same auction, seen from inside its last day.
    const later = new Date(Date.now() + 7 * HOUR);
    expect((await spaceAuctionService.remindClosingSoon({ now: later })).closingSoon).toBe(1);
    expect(await count(bidder, 'SPACE_AUCTION_CLOSING_SOON')).toBe(1);
  });

  it('does not look at an auction nobody has bid on', async () => {
    await openAuction({ closesIn: 2 * HOUR });
    expect((await spaceAuctionService.remindClosingSoon({})).closingSoon).toBe(0);
    expect(await Notification.countDocuments({ type: 'SPACE_AUCTION_CLOSING_SOON' })).toBe(0);
  });

  it('says nothing once bidding has closed', async () => {
    const auction = await openAuction({ closesIn: HOUR });
    const bidder = await seller('Late Notice Mills');
    await bid(bidder, auction, MID);

    const afterClose = new Date(Date.now() + 2 * HOUR);
    await spaceAuctionService.closeDue({ now: afterClose });
    expect((await SpaceAuction.findById(auction._id)).status).toBe(AUCTION_STATUS.CLOSED);

    expect((await spaceAuctionService.remindClosingSoon({ now: afterClose })).closingSoon).toBe(0);
    // Even an event that arrives anyway is refused by the handler.
    await emit(DOMAIN_EVENTS.SPACE_AUCTION_CLOSING_SOON, { auctionId: auction._id });

    expect(await count(bidder, 'SPACE_AUCTION_CLOSING_SOON')).toBe(0);
  });

  it('is part of housekeeping, and two housekeeping runs still tell each bidder once', async () => {
    const auction = await openAuction({ closesIn: 2 * HOUR });
    const bidder = await seller('Housekeeping Bidder Mills');
    await bid(bidder, auction, MID);

    const first = await spaceAuctionService.runHousekeeping({});
    expect(first.closingSoon.closingSoon).toBeGreaterThanOrEqual(1);
    await spaceAuctionService.runHousekeeping({});

    expect(await count(bidder, 'SPACE_AUCTION_CLOSING_SOON')).toBe(1);
  });
});

/* ========================================================================== *
 * 3. Lost
 * ========================================================================== */

describe('losing is said only when it is final', () => {
  it('says nothing at the award: the winner has not paid, and the slot may yet move', async () => {
    const { third, runnerUp, winner } = await decidedAuction();

    expect(await count(winner, 'SPACE_AUCTION_WON')).toBe(1);
    for (const account of [third, runnerUp, winner]) {
      expect(await count(account, 'SPACE_AUCTION_LOST')).toBe(0);
    }
  });

  it('tells every other bidder once the winner has paid — their own bid, and nothing about the winner', async () => {
    const { auction, third, runnerUp, winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);
    expect((await webhook(payment)).status).toBe(200);

    const [toRunnerUp, ...moreRunnerUp] = await told(runnerUp, 'SPACE_AUCTION_LOST');
    const [toThird, ...moreThird] = await told(third, 'SPACE_AUCTION_LOST');
    expect(moreRunnerUp).toEqual([]);
    expect(moreThird).toEqual([]);

    expect(toRunnerUp.recipientType).toBe('VENDOR');
    expect(toRunnerUp.title).toContain(SPACE_NAME);
    expect(toRunnerUp.title).toContain(PERIOD_LABEL);
    expect(toRunnerUp.body).toContain(formatMoney(MID));
    expect(toRunnerUp.link).toBe('/vendor/ad-auctions');
    expect(toThird.body).toContain(formatMoney(LOW));

    // Not who won, not what they paid, not what the other loser bid.
    expectSilentAbout(toRunnerUp, winner, { amount: HIGH });
    expectSilentAbout(toRunnerUp, third, { amount: LOW });
    expectSilentAbout(toThird, winner, { amount: HIGH });
    expectSilentAbout(toThird, runnerUp, { amount: MID });
    expect(textOf(toRunnerUp)).not.toContain(String(auction.winner ?? winner.seller._id));

    expect(await emailsFor(toRunnerUp)).toBe(1);

    // The winner did not lose.
    expect(await count(winner, 'SPACE_AUCTION_LOST')).toBe(0);
  });

  it('a replayed settlement does not tell anyone twice', async () => {
    const { third, runnerUp, winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);

    await webhook(payment);
    await webhook(payment);
    await emit(DOMAIN_EVENTS.SPACE_PAYMENT_RECEIVED, { paymentId: payment._id });
    await emit(DOMAIN_EVENTS.SPACE_AUCTION_LOST, { auctionId: booking.auction });

    expect(await count(runnerUp, 'SPACE_AUCTION_LOST')).toBe(1);
    expect(await count(third, 'SPACE_AUCTION_LOST')).toBe(1);
    expect(await count(winner, 'SPACE_AUCTION_LOST')).toBe(0);
  });

  it('an unpaid winner lapsing does not tell the runner-up they lost — they are the next winner', async () => {
    const { auction, third, runnerUp, winner } = await decidedAuction();

    const sweep = await lapseTheWindow();
    expect(sweep.reAwarded).toBe(1);
    const moved = await SpaceAuction.findById(auction._id);
    expect(String(moved.winner)).toBe(String(runnerUp.seller._id));

    // The lapsed winner is told what happened to THEM, in its own words.
    expect(await count(winner, 'SPACE_AWARD_EXPIRED')).toBe(1);
    expect(await count(runnerUp, 'SPACE_AUCTION_WON')).toBe(1);

    // And nobody has been told they lost: the new winner has not paid either.
    for (const account of [third, runnerUp, winner]) {
      expect(await count(account, 'SPACE_AUCTION_LOST')).toBe(0);
    }

    // The runner-up pays. Now it is final.
    const reBooking = await SpaceBooking.findOne({ auction: auction._id, seller: runnerUp.seller._id });
    expect((await webhook(await startPayment(runnerUp, reBooking), { amount: MID })).status).toBe(200);
    expect((await SpaceBooking.findById(reBooking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);

    expect(await count(third, 'SPACE_AUCTION_LOST')).toBe(1);
    expect(await count(runnerUp, 'SPACE_AUCTION_LOST')).toBe(0);
    // Already told their award expired; not told a second, vaguer thing.
    expect(await count(winner, 'SPACE_AUCTION_LOST')).toBe(0);
  });

  it('a month that goes unsold tells its bidders once', async () => {
    const auction = await openAuction();
    const one = await seller('Under Reserve Mills');
    const two = await seller('Also Under Reserve Works');
    await bid(one, auction, LOW);
    await bid(two, auction, MID);

    // The reserve is raised above every bid before the auction is decided.
    await SpaceAuction.updateOne({ _id: auction._id }, { $set: { reservePrice: toMinor('9000.00') } });
    await spaceAuctionService.closeDue({ now: new Date(Date.now() + 2 * HOUR) });
    const decided = await spaceAuctionService.awardClosed({});
    expect(decided.unsold).toBe(1);

    await spaceAuctionService.awardClosed({});
    await emit(DOMAIN_EVENTS.SPACE_AUCTION_LOST, { auctionId: auction._id });

    const [toOne, ...moreOne] = await told(one, 'SPACE_AUCTION_LOST');
    expect(moreOne).toEqual([]);
    expect(toOne.body).toContain(formatMoney(LOW));
    expectSilentAbout(toOne, two, { amount: MID });
    expect(await count(two, 'SPACE_AUCTION_LOST')).toBe(1);
  });

  it('an event for an auction that is not final tells nobody', async () => {
    const { auction, third, runnerUp, winner } = await decidedAuction();

    await emit(DOMAIN_EVENTS.SPACE_AUCTION_LOST, { auctionId: auction._id });

    for (const account of [third, runnerUp, winner]) {
      expect(await count(account, 'SPACE_AUCTION_LOST')).toBe(0);
    }
  });
});

/* ========================================================================== *
 * 4. Payment received
 * ========================================================================== */

describe('payment received is said only for money that was applied', () => {
  it('tells the seller who paid, with the amount, the space and the month', async () => {
    const { runnerUp, winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);
    expect((await webhook(payment)).status).toBe(200);
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PAID);

    const [notification, ...rest] = await told(winner, 'SPACE_PAYMENT_RECEIVED');
    expect(rest).toEqual([]);
    expect(notification.recipientType).toBe('VENDOR');
    expect(notification.title).toContain(SPACE_NAME);
    expect(notification.body).toContain(PERIOD_LABEL);
    expect(notification.body).toContain(formatMoney(HIGH));
    expect(notification.link).toBe('/vendor/ad-bookings');
    expectSilentAbout(notification, runnerUp, { amount: MID });
    expect(await emailsFor(notification)).toBe(1);

    // Nobody else is told money arrived.
    expect(await count(runnerUp, 'SPACE_PAYMENT_RECEIVED')).toBe(0);
  });

  it('a duplicate webhook says it once', async () => {
    const { winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);

    await webhook(payment);
    await webhook(payment);
    await webhook(payment);

    expect(await count(winner, 'SPACE_PAYMENT_RECEIVED')).toBe(1);
  });

  it('a failed payment is not "received"', async () => {
    const { winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);
    await webhook(payment, { status: 'FAILED' });

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(await count(winner, 'SPACE_PAYMENT_FAILED')).toBe(1);
    expect(await count(winner, 'SPACE_PAYMENT_RECEIVED')).toBe(0);
  });

  it('a payment whose amount does not match is not "received"', async () => {
    const { winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);
    await webhook(payment, { amount: HIGH - 100 });

    expect((await SpaceBooking.findById(booking._id)).paymentStatus).toBe(BOOKING_PAYMENT_STATUS.PENDING);
    expect(await count(winner, 'SPACE_PAYMENT_RECEIVED')).toBe(0);
  });

  it('a payment captured after the slot was re-awarded is NOT "received", and nobody is told they lost', async () => {
    const { auction, third, runnerUp, winner, booking } = await decidedAuction();

    // The winner opens a payment, lets the window lapse, and the slot moves on.
    const stale = await startPayment(winner, booking);
    await lapseTheWindow();
    expect(String((await SpaceAuction.findById(auction._id)).winner)).toBe(String(runnerUp.seller._id));

    // Then the gateway reports the old payment as captured.
    expect((await webhook(stale)).status).toBe(200);
    await webhook(stale);

    // The P0 rule, unchanged: captured, applied to nothing.
    const after = await SpacePayment.findById(stale._id);
    expect(after.failure?.code).toBe('PLACEMENT_NOT_PAYABLE');
    expect((await SpaceBooking.findById(booking._id)).paymentStatus).not.toBe(BOOKING_PAYMENT_STATUS.PAID);
    expect((await SpaceAuction.findById(auction._id)).winnerSettledAt).toBeNull();

    // So nothing is announced for it — to the payer or to anybody else.
    expect(await count(winner, 'SPACE_PAYMENT_RECEIVED')).toBe(0);
    for (const account of [third, runnerUp, winner]) {
      expect(await count(account, 'SPACE_AUCTION_LOST')).toBe(0);
    }

    // Even an event that names the stale payment is refused by the handler.
    await emit(DOMAIN_EVENTS.SPACE_PAYMENT_RECEIVED, { paymentId: stale._id });
    expect(await count(winner, 'SPACE_PAYMENT_RECEIVED')).toBe(0);
    expect(await count(third, 'SPACE_AUCTION_LOST')).toBe(0);
  });

  it('a payment arriving after an administrator cancelled the auction is not "received"', async () => {
    const { auction, winner, booking } = await decidedAuction();
    const payment = await startPayment(winner, booking);

    await spaceAuctionService.cancelAuction(auction._id, { actorId: null, reason: 'Withdrawn' });
    await webhook(payment);

    expect((await SpacePayment.findById(payment._id)).failure?.code).toBe('PLACEMENT_NOT_PAYABLE');
    expect(await count(winner, 'SPACE_PAYMENT_RECEIVED')).toBe(0);
  });
});
