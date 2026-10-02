import { describe, it, expect, vi, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import {
  AUCTION_STATUS,
  BOOKING_DISPLAY_STATUS,
  SPACE_BID_STATUS,
  SPACE_PLACEMENT,
} from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';
import { toMinor } from '../../src/utils/money.js';
import Notification from '../../src/models/Notification.js';
import SponsoredSpace from '../../src/models/SponsoredSpace.js';
import SpaceAuction from '../../src/models/SpaceAuction.js';
import SpaceBid from '../../src/models/SpaceBid.js';
import SpaceBooking from '../../src/models/SpaceBooking.js';
import SpacePayment from '../../src/models/SpacePayment.js';
import spaceAuctionService from '../../src/services/spaceAuction.service.js';

/**
 * ==========================================================================
 *  SPONSORED PLACEMENT AWARDS — the edges of the calendar, and of a crash
 * ==========================================================================
 *
 * Three things an award could do that it should not:
 *
 *   1. be made after the month it sells had already begun — a winner asked to
 *      pay full price for a month under way;
 *   2. grant a payment window that ran past the start of that month — a winner
 *      still "inside their window" for a placement already due to be showing;
 *   3. be taken back from an unpaid winner in four separate writes, so that a
 *      process dying between them left the slot neither sold nor free.
 *
 * Who wins is not changed by any of this: the highest live bid that clears the
 * reserve, exactly as before. Only WHEN an award may stand, and whether taking
 * one back is all-or-nothing.
 *
 * The clock is a parameter. Nothing here waits.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LOW = toMinor('1800.00');
const HIGH = toMinor('2500.00');

afterEach(() => {
  vi.restoreAllMocks();
});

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
  return { ...account, seller: profile };
}

/**
 * A closed auction with two bidders, for a month that starts `startsIn` from
 * now. The higher bidder is `winner`; the lower is `runnerUp`. Bids go through
 * the real endpoint and the auction is closed by the real sweep.
 */
async function closedAuction({ startsIn }) {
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

  const now = Date.now();
  const periodStart = new Date(now + startsIn);
  const auction = await SpaceAuction.create({
    space: space._id,
    period: '2099-09',
    periodStart,
    periodEnd: new Date(periodStart.getTime() + 30 * DAY),
    bidsOpenAt: new Date(now - HOUR),
    bidsCloseAt: new Date(now + HOUR),
    status: AUCTION_STATUS.OPEN,
    reservePrice: 0,
  });

  const runnerUp = await seller('Rival Trading Company');
  const winner = await seller('Winning Traders');
  for (const [account, amount] of [
    [runnerUp, LOW],
    [winner, HIGH],
  ]) {
    // eslint-disable-next-line no-await-in-loop
    const response = await authed(account.token)
      .post(`/api/v1/vendor/ad-auctions/${auction._id}/bids`)
      .send({ amount });
    if (response.status !== 201) throw new Error(`bid fixture failed: ${response.status}`);
  }

  await spaceAuctionService.closeDue({ now: new Date(now + 2 * HOUR) });
  return { auction, periodStart, winner, runnerUp };
}

const count = (account, type) => Notification.countDocuments({ recipient: account.user.id, type });
const liveBookings = (auctionId) =>
  SpaceBooking.find({
    auction: auctionId,
    displayStatus: { $in: [BOOKING_DISPLAY_STATUS.SCHEDULED, BOOKING_DISPLAY_STATUS.LIVE] },
  });

/* ========================================================================== *
 * 1 · No award once the month has begun
 * ========================================================================== */

describe('an auction is not awarded once its month has begun', () => {
  it('awards normally while the month is still ahead, with the full payment window', async () => {
    const { auction, winner, runnerUp } = await closedAuction({ startsIn: 30 * DAY });

    const result = await spaceAuctionService.awardClosed({});
    expect(result).toMatchObject({ awarded: 1, unsold: 0 });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(after.winner)).toBe(String(winner.seller._id));
    expect(after.winningAmount).toBe(HIGH);
    // The window the policy grants: 48 hours, untouched.
    expect(after.paymentDeadlineAt.getTime() - after.awardedAt.getTime()).toBe(48 * HOUR);

    expect(await liveBookings(auction._id)).toHaveLength(1);
    expect(await count(winner, 'SPACE_AUCTION_WON')).toBe(1);
    expect(await count(runnerUp, 'SPACE_AUCTION_LOST')).toBe(0);
  });

  it('closes it UNSOLD instead, with no winner, no booking and nothing to pay', async () => {
    const { auction, periodStart, winner, runnerUp } = await closedAuction({ startsIn: 10 * HOUR });

    // Housekeeping reaches it an hour after the month began.
    const late = new Date(periodStart.getTime() + HOUR);
    const result = await spaceAuctionService.awardClosed({ now: late });
    expect(result).toMatchObject({ awarded: 0, unsold: 1 });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(after.winner).toBeNull();
    expect(after.winningBid).toBeNull();
    expect(after.paymentDeadlineAt).toBeNull();
    expect(after.statusHistory.at(-1).note).toMatch(/month began/i);

    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(0);
    expect(await SpaceBid.countDocuments({ auction: auction._id, status: SPACE_BID_STATUS.WON })).toBe(0);

    // Nobody is told they won; both bidders are told, once, that they did not.
    for (const account of [winner, runnerUp]) {
      expect(await count(account, 'SPACE_AUCTION_WON')).toBe(0);
      expect(await count(account, 'SPACE_AUCTION_LOST')).toBe(1);
    }

    // Running it again changes nothing and tells nobody again.
    expect(await spaceAuctionService.awardClosed({ now: late })).toMatchObject({ awarded: 0, unsold: 0 });
    expect(await count(winner, 'SPACE_AUCTION_LOST')).toBe(1);
  });

  it('is refused at the very start of the month, and allowed the moment before', async () => {
    const first = await closedAuction({ startsIn: 10 * HOUR });
    expect(
      await spaceAuctionService.awardAuction(first.auction._id, { now: new Date(first.periodStart.getTime()) }),
    ).toBe('UNSOLD');

    const second = await closedAuction({ startsIn: 10 * HOUR });
    expect(
      await spaceAuctionService.awardAuction(second.auction._id, {
        now: new Date(second.periodStart.getTime() - 1),
      }),
    ).toBe('AWARDED');
  });

  it('does not hand a lapsed award to the runner-up once the month has begun', async () => {
    const { auction, periodStart, winner, runnerUp } = await closedAuction({ startsIn: 10 * HOUR });
    expect(await spaceAuctionService.awardAuction(auction._id)).toBe('AWARDED');

    // The winner never pays, and by the time that is noticed the month is under way.
    const sweep = await spaceAuctionService.expireUnpaidAwards({ now: new Date(periodStart.getTime() + HOUR) });
    expect(sweep).toMatchObject({ expired: 1, reAwarded: 0, unsold: 1 });

    const after = await SpaceAuction.findById(auction._id);
    expect(after.status).toBe(AUCTION_STATUS.UNSOLD);
    expect(after.winner).toBeNull();
    expect(await liveBookings(auction._id)).toHaveLength(0);

    expect(await count(winner, 'SPACE_AWARD_EXPIRED')).toBe(1);
    // The runner-up was never the winner, and is told the outcome once.
    expect(await count(runnerUp, 'SPACE_AUCTION_WON')).toBe(0);
    expect(await count(runnerUp, 'SPACE_AUCTION_LOST')).toBe(1);
    // The lapsed winner has already been told what happened to them.
    expect(await count(winner, 'SPACE_AUCTION_LOST')).toBe(0);
  });
});

/* ========================================================================== *
 * 2 · The payment window never runs past the start of the month
 * ========================================================================== */

describe('the payment window ends no later than the month begins', () => {
  it('shortens the window to the start of the month, and tells the winner the window they really have', async () => {
    const { auction, periodStart, winner } = await closedAuction({ startsIn: 10 * HOUR });

    expect(await spaceAuctionService.awardAuction(auction._id)).toBe('AWARDED');

    const after = await SpaceAuction.findById(auction._id);
    // Not awardedAt + 48h, which would be a day and a half into the month.
    expect(after.paymentDeadlineAt.getTime()).toBe(periodStart.getTime());
    expect(after.paymentDeadlineAt.getTime()).toBeLessThan(after.awardedAt.getTime() + 48 * HOUR);
    expect(after.paymentDeadlineAt.getTime()).toBeGreaterThan(after.awardedAt.getTime());

    // The message states the window that was actually granted, not the setting.
    const [won] = await Notification.find({ recipient: winner.user.id, type: 'SPACE_AUCTION_WON' }).lean();
    expect(won.body).not.toMatch(/within 48 hours/);
    expect(won.body).toMatch(/within (9|10) hours/);
  });

  it('leaves a window that already fits before the month exactly as the policy grants it', async () => {
    const { auction } = await closedAuction({ startsIn: 30 * DAY });
    const now = new Date();

    expect(await spaceAuctionService.awardAuction(auction._id, { now })).toBe('AWARDED');

    const after = await SpaceAuction.findById(auction._id);
    expect(after.paymentDeadlineAt.getTime()).toBe(now.getTime() + 48 * HOUR);
  });

  it('gives a re-awarded runner-up a window that also stops at the start of the month', async () => {
    const { auction, periodStart, runnerUp } = await closedAuction({ startsIn: 60 * HOUR });
    expect(await spaceAuctionService.awardAuction(auction._id)).toBe('AWARDED');

    // 49 hours on: the first winner lapsed, and 11 hours remain before the month.
    const reAwardAt = new Date(Date.now() + 49 * HOUR);
    const sweep = await spaceAuctionService.expireUnpaidAwards({ now: reAwardAt });
    expect(sweep).toMatchObject({ expired: 1, reAwarded: 1, unsold: 0 });

    const after = await SpaceAuction.findById(auction._id);
    expect(String(after.winner)).toBe(String(runnerUp.seller._id));
    expect(after.winningAmount).toBe(LOW);
    expect(after.paymentDeadlineAt.getTime()).toBe(periodStart.getTime());
  });
});

/* ========================================================================== *
 * 3 · Taking an unpaid award back is all-or-nothing
 * ========================================================================== */

describe('releasing an unpaid award is atomic', () => {
  const lapse = () => spaceAuctionService.expireUnpaidAwards({ now: new Date(Date.now() + 49 * HOUR) });

  it('a failure part-way leaves the award exactly as it stood — and the next run completes it', async () => {
    const { auction, winner, runnerUp } = await closedAuction({ startsIn: 30 * DAY });
    expect(await spaceAuctionService.awardAuction(auction._id)).toBe('AWARDED');
    const awarded = await SpaceAuction.findById(auction._id);
    const [booking] = await liveBookings(auction._id);

    // The last of the four writes fails, after the auction, the lapsed bid and
    // the booking have all been written inside the same transaction.
    vi.spyOn(SpaceBid, 'updateMany').mockImplementationOnce(() => {
      throw new Error('database went away');
    });

    await expect(lapse()).rejects.toThrow('database went away');

    // Nothing moved. Not the auction…
    const stillAwarded = await SpaceAuction.findById(auction._id);
    expect(stillAwarded.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(stillAwarded.winner)).toBe(String(winner.seller._id));
    expect(String(stillAwarded.winningBid)).toBe(String(awarded.winningBid));
    expect(stillAwarded.paymentDeadlineAt.getTime()).toBe(awarded.paymentDeadlineAt.getTime());
    expect(stillAwarded.statusHistory).toHaveLength(awarded.statusHistory.length);
    // …not the winning bid…
    expect((await SpaceBid.findById(awarded.winningBid)).status).toBe(SPACE_BID_STATUS.WON);
    // …and not the booking, which is what used to be left behind.
    const sameBooking = await SpaceBooking.findById(booking._id);
    expect(sameBooking.displayStatus).toBe(BOOKING_DISPLAY_STATUS.SCHEDULED);
    expect(sameBooking.cancelledAt ?? null).toBeNull();

    // And nobody was told about a release that did not happen.
    expect(await count(winner, 'SPACE_AWARD_EXPIRED')).toBe(0);
    expect(await count(runnerUp, 'SPACE_AUCTION_WON')).toBe(0);

    // The next pass does the whole thing.
    const next = await lapse();
    expect(next).toMatchObject({ expired: 1, reAwarded: 1 });

    const moved = await SpaceAuction.findById(auction._id);
    expect(moved.status).toBe(AUCTION_STATUS.AWARDED);
    expect(String(moved.winner)).toBe(String(runnerUp.seller._id));
    expect((await SpaceBid.findById(awarded.winningBid)).status).toBe(SPACE_BID_STATUS.EXPIRED_UNPAID);
    expect((await SpaceBooking.findById(booking._id)).displayStatus).toBe(BOOKING_DISPLAY_STATUS.CANCELLED);

    const standing = await liveBookings(auction._id);
    expect(standing).toHaveLength(1);
    expect(String(standing[0].seller)).toBe(String(runnerUp.seller._id));
  });

  it('re-awards to the runner-up, and tells each of them once however often it runs', async () => {
    const { auction, winner, runnerUp } = await closedAuction({ startsIn: 30 * DAY });
    expect(await spaceAuctionService.awardAuction(auction._id)).toBe('AWARDED');

    const first = await lapse();
    expect(first).toMatchObject({ expired: 1, reAwarded: 1, unsold: 0 });

    // The same instant again: the runner-up's own window has only just begun.
    const again = await lapse();
    expect(again).toMatchObject({ expired: 0, reAwarded: 0 });

    const after = await SpaceAuction.findById(auction._id);
    expect(String(after.winner)).toBe(String(runnerUp.seller._id));
    expect(after.winnerSettledAt).toBeNull();
    expect(await liveBookings(auction._id)).toHaveLength(1);

    expect(await count(winner, 'SPACE_AUCTION_WON')).toBe(1);
    expect(await count(winner, 'SPACE_AWARD_EXPIRED')).toBe(1);
    expect(await count(runnerUp, 'SPACE_AUCTION_WON')).toBe(1);
    expect(await count(runnerUp, 'SPACE_AWARD_EXPIRED')).toBe(0);
    for (const account of [winner, runnerUp]) {
      expect(await count(account, 'SPACE_AUCTION_LOST')).toBe(0);
    }
  });

  it('two sweeps at once release the award once', async () => {
    const { auction, winner, runnerUp } = await closedAuction({ startsIn: 30 * DAY });
    expect(await spaceAuctionService.awardAuction(auction._id)).toBe('AWARDED');

    const results = await Promise.all([lapse(), lapse(), lapse()]);
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(1);

    const after = await SpaceAuction.findById(auction._id);
    expect(String(after.winner)).toBe(String(runnerUp.seller._id));
    expect(await liveBookings(auction._id)).toHaveLength(1);
    expect(await SpaceBooking.countDocuments({ auction: auction._id })).toBe(2);
    expect(await count(winner, 'SPACE_AWARD_EXPIRED')).toBe(1);
    expect(await count(runnerUp, 'SPACE_AUCTION_WON')).toBe(1);
  });
});
