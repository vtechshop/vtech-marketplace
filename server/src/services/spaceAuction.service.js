import mongoose from 'mongoose';
import SpaceAuction from '../models/SpaceAuction.js';
import SpaceBid from '../models/SpaceBid.js';
import SponsoredSpace from '../models/SponsoredSpace.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { assertMinor } from '../utils/money.js';
import logger from '../config/logger.js';
import SpaceBooking from '../models/SpaceBooking.js';
import {
  AUCTION_STATUS,
  BOOKING_PAYMENT_STATUS,
  SELLER_STATUS,
  SPACE_BID_STATUS,
} from '../constants/status.js';
import platformSettingsService from './platformSettings.service.js';
import spaceBookingService from './spaceBooking.service.js';
import withTransaction from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';

/**
 * ==========================================================================
 *  SPACE AUCTION SERVICE — monthly bidding for a fixed placement. Person 2.
 * ==========================================================================
 *
 * Step 2 of the fixed-placement system. It generates auctions, runs open
 * bidding, and decides a winner. It knows nothing about payment, product
 * content or serving, and none of those exist yet.
 *
 * EVERY CONTESTED WRITE IS A CONDITIONAL UPDATE
 * ---------------------------------------------
 * Bidding, opening, closing and awarding are all races by nature — two vendors,
 * two sweeps, a sweep and an administrator. None of them is resolved by reading
 * and then writing. Each is one `updateOne` whose filter states the assumption
 * the write depends on, so `matchedCount === 0` means somebody got there first
 * and the caller is told so rather than silently overwriting them.
 *
 * MONTHS ARE ASIA/KOLKATA, RESOLVED ONCE
 * --------------------------------------
 * India has no daylight saving and has been UTC+05:30 without exception, so a
 * month boundary is exact arithmetic rather than a timezone library. It is
 * computed once, when the auction is generated, and stored — every later reader
 * uses the stored Dates, so no two of them can disagree about when October
 * started.
 */

/** Asia/Kolkata is UTC+05:30, with no daylight saving. */
const IST_OFFSET_MINUTES = 330;

/* ========================================================================== *
 * Periods
 * ========================================================================== */

/** `YYYY-MM` for the Asia/Kolkata month containing `date`. */
export function periodOf(date = new Date()) {
  const ist = new Date(date.getTime() + IST_OFFSET_MINUTES * 60_000);
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${ist.getUTCFullYear()}-${month}`;
}

/** The UTC instants at which an Asia/Kolkata month begins and ends. */
export function periodBounds(period) {
  const [year, month] = period.split('-').map(Number);

  const startUtc = Date.UTC(year, month - 1, 1) - IST_OFFSET_MINUTES * 60_000;
  const endUtc = Date.UTC(year, month, 1) - IST_OFFSET_MINUTES * 60_000;

  return { periodStart: new Date(startUtc), periodEnd: new Date(endUtc) };
}

/** Days before a month begins that its bidding closes, unless settings say otherwise. */
export const DEFAULT_BID_CLOSE_LEAD_DAYS = 7;

/**
 * When bidding for `period` closes: `leadDays` before the month begins, so a
 * winner has time to pay before their placement is due to go live.
 */
export function bidsCloseFor(period, leadDays = DEFAULT_BID_CLOSE_LEAD_DAYS) {
  const { periodStart } = periodBounds(period);
  return new Date(periodStart.getTime() - leadDays * 24 * 60 * 60 * 1000);
}

/**
 * The next `count` months that can still be BID ON at `from`.
 *
 * Counted from the month AFTER the one containing `from`, skipping any month
 * whose bidding would already have closed. That skip is the whole point: in the
 * last `leadDays` of a month, next month's close is already in the past, and
 * generating its auction then produced one that could never open — so that
 * month could never be sold, and the generator filled one of its `count` slots
 * with it. Skipping it keeps every generated auction biddable and still yields
 * `count` sellable months. Month and year boundaries are `Date.UTC`'s own
 * overflow (December + 1 is January of the next year), in Asia/Kolkata months.
 */
export function upcomingPeriods(
  count,
  from = new Date(),
  { bidCloseLeadDays = DEFAULT_BID_CLOSE_LEAD_DAYS } = {},
) {
  const ist = new Date(from.getTime() + IST_OFFSET_MINUTES * 60_000);
  const periods = [];

  // Bounded: the lead is at most a few months (the setting caps it at 60 days),
  // so a sellable month is always found well inside this range.
  for (let offset = 1; periods.length < count && offset <= count + 24; offset += 1) {
    const target = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + offset, 1));
    const month = String(target.getUTCMonth() + 1).padStart(2, '0');
    const period = `${target.getUTCFullYear()}-${month}`;

    if (bidsCloseFor(period, bidCloseLeadDays).getTime() > from.getTime()) {
      periods.push(period);
    }
  }

  return periods;
}

/* ========================================================================== *
 * Configuration
 * ========================================================================== */

export async function auctionConfig({ fresh = false } = {}) {
  const settings = await platformSettingsService.current({ fresh });

  return Object.freeze({
    minimumBidIncrement: settings.spaceAuctions?.minimumBidIncrement ?? 10_000,
    bidCloseLeadDays: settings.spaceAuctions?.bidCloseLeadDays ?? DEFAULT_BID_CLOSE_LEAD_DAYS,
    winnerPaymentHours: settings.spaceAuctions?.winnerPaymentHours ?? 48,
    monthsAhead: settings.spaceAuctions?.monthsAhead ?? 3,
  });
}

/* ========================================================================== *
 * Helpers
 * ========================================================================== */

function move(auction, next, { by = null, byType = 'SYSTEM', note = null } = {}) {
  return {
    status: next,
    at: new Date(),
    by,
    byType,
    note,
  };
}

export async function loadById(auctionId) {
  if (!mongoose.isValidObjectId(auctionId)) throw ApiError.notFound('Auction not found');

  const auction = await SpaceAuction.findById(auctionId).populate('space');
  if (!auction) throw ApiError.notFound('Auction not found');

  return auction;
}

/* ========================================================================== *
 * Generation
 * ========================================================================== */

/**
 * Create the next N months of auctions for every ACTIVE space.
 *
 * IDEMPOTENT BY INDEX, NOT BY PRE-CHECK. A `findOne` before the insert is a
 * race: two generators running together would both find nothing and both
 * create. The unique `{ space, period }` index is the only thing that actually
 * decides, and a duplicate-key error here is the expected outcome of a second
 * pass rather than a fault.
 *
 * An INACTIVE space generates nothing. Retiring a space is how the platform
 * stops selling it, and that has to mean no new months appear — the auctions
 * already generated for it keep their own lifecycle, because vendors may
 * already have bid in them.
 */
export async function generateUpcoming({ monthsAhead, now = new Date() } = {}) {
  const config = await auctionConfig();
  const months = monthsAhead ?? config.monthsAhead;

  const spaces = await SponsoredSpace.find({ isActive: true });
  const periods = upcomingPeriods(months, now, { bidCloseLeadDays: config.bidCloseLeadDays });

  let created = 0;
  let existing = 0;

  for (const space of spaces) {
    for (const period of periods) {
      const { periodStart, periodEnd } = periodBounds(period);

      // Bidding closes before the month begins, leaving the winner time to pay.
      // `upcomingPeriods` already left out any month whose close has passed.
      const bidsCloseAt = bidsCloseFor(period, config.bidCloseLeadDays);

      try {
        // eslint-disable-next-line no-await-in-loop
        await SpaceAuction.create({
          space: space._id,
          period,
          periodStart,
          periodEnd,
          bidsOpenAt: now,
          bidsCloseAt,
          status: AUCTION_STATUS.SCHEDULED,
          // Snapshotted, so a later change to the space does not move this floor.
          reservePrice: space.reservePrice,
          statusHistory: [move(null, AUCTION_STATUS.SCHEDULED, { note: 'Generated' })],
        });
        created += 1;
      } catch (error) {
        if (error?.code === 11000) {
          existing += 1;
          continue;
        }
        throw error;
      }
    }
  }

  return { created, existing, spaces: spaces.length, periods };
}

/* ========================================================================== *
 * Lifecycle sweeps
 * ========================================================================== */

/** SCHEDULED -> OPEN, once the window has arrived. */
export async function openDue({ limit = 200, now = new Date() } = {}) {
  const due = await SpaceAuction.find({
    status: AUCTION_STATUS.SCHEDULED,
    bidsOpenAt: { $lte: now },
    bidsCloseAt: { $gt: now },
  }).limit(limit);

  let opened = 0;

  for (const auction of due) {
    // eslint-disable-next-line no-await-in-loop
    const claim = await SpaceAuction.updateOne(
      { _id: auction._id, status: AUCTION_STATUS.SCHEDULED },
      {
        $set: { status: AUCTION_STATUS.OPEN },
        $push: { statusHistory: move(auction, AUCTION_STATUS.OPEN, { note: 'Bidding opened' }) },
      },
    );
    if (claim.modifiedCount > 0) opened += 1;
  }

  return { opened, examined: due.length };
}

/** OPEN -> CLOSED, once the window has elapsed. */
export async function closeDue({ limit = 200, now = new Date() } = {}) {
  const due = await SpaceAuction.find({
    status: AUCTION_STATUS.OPEN,
    bidsCloseAt: { $lte: now },
  }).limit(limit);

  let closed = 0;

  for (const auction of due) {
    // eslint-disable-next-line no-await-in-loop
    const claim = await SpaceAuction.updateOne(
      { _id: auction._id, status: AUCTION_STATUS.OPEN },
      {
        $set: { status: AUCTION_STATUS.CLOSED, closedAt: now },
        $push: { statusHistory: move(auction, AUCTION_STATUS.CLOSED, { note: 'Bidding closed' }) },
      },
    );
    if (claim.modifiedCount > 0) closed += 1;
  }

  return { closed, examined: due.length };
}

/**
 * Decide one closed auction.
 *
 * The winner is the highest STILL-LIVE bid that clears the reserve. A bid that
 * already won and lapsed unpaid is EXPIRED_UNPAID and is skipped — the slot is
 * not offered back to somebody who has already let it go.
 *
 * THE CLAIM IS CONDITIONAL ON `winner: null`, so two award passes running
 * together cannot both award. The loser of that race writes nothing.
 *
 * @returns {'AWARDED'|'UNSOLD'|'SKIPPED'}
 */
export async function awardAuction(
  auctionId,
  { actorId = null, byType = 'SYSTEM', req, now = new Date() } = {},
) {
  const auction = await SpaceAuction.findById(auctionId);
  if (!auction || auction.status !== AUCTION_STATUS.CLOSED) return 'SKIPPED';

  const config = await auctionConfig();

  /**
   * A SELLER WHO LET AN AWARD LAPSE IS OUT OF THIS AUCTION — every bid of
   * theirs, not just the one that won.
   *
   * Only the lapsed bid used to be retired. A seller could therefore bid the
   * reserve, then an amount nobody could top, win with it, decline to pay, and
   * be awarded the slot again on the reserve bid that had been sitting behind
   * it — the high bid did nothing but keep rivals out. Excluded here, at the one
   * place a winner is chosen, so the first award, a re-award and an
   * administrator's "award now" all apply the same rule.
   */
  const lapsedSellers = await SpaceBid.distinct('seller', {
    auction: auction._id,
    status: SPACE_BID_STATUS.EXPIRED_UNPAID,
  });

  const candidate = await SpaceBid.findOne({
    auction: auction._id,
    status: { $in: [SPACE_BID_STATUS.PLACED, SPACE_BID_STATUS.OUTBID] },
    amount: { $gte: auction.reservePrice },
    ...(lapsedSellers.length > 0 && { seller: { $nin: lapsedSellers } }),
  }).sort({ amount: -1, placedAt: 1 });

  /**
   * THE MONTH HAS ALREADY BEGUN.
   *
   * Bidding closes days before the month starts "so a winner has time to pay
   * before their placement is due to go live" (`bidsCloseFor`). An auction
   * reaching this point after its month began — housekeeping that did not run,
   * or a chain of winners who each let the window lapse — has no such time left
   * to give: the winner would be asked to pay full price for a month already
   * under way. It is closed unsold instead, exactly as if no bid had cleared
   * the reserve, and its bidders are told the same way.
   */
  const monthBegan = Boolean(auction.periodStart) && now.getTime() >= auction.periodStart.getTime();

  if (!candidate || monthBegan) {
    const claim = await SpaceAuction.updateOne(
      { _id: auction._id, status: AUCTION_STATUS.CLOSED },
      {
        $set: { status: AUCTION_STATUS.UNSOLD },
        $push: {
          statusHistory: move(auction, AUCTION_STATUS.UNSOLD, {
            by: actorId,
            byType,
            note: candidate
              ? 'The placement month began before the auction could be awarded'
              : 'No bid reached the reserve',
          }),
        },
      },
    );

    if (claim.modifiedCount > 0) {
      // Everything still live lost. An expired bid keeps its own status.
      await SpaceBid.updateMany(
        { auction: auction._id, status: { $in: [SPACE_BID_STATUS.PLACED, SPACE_BID_STATUS.OUTBID] } },
        { $set: { status: SPACE_BID_STATUS.LOST } },
      );

      // UNSOLD is final: nobody is awarded this month, so whoever bid may be
      // told. (An AWARD is not final — see `adPayment.service`, which emits the
      // same event once the winner has actually paid.)
      await emit(DOMAIN_EVENTS.SPACE_AUCTION_LOST, { auctionId: auction._id });
    }

    return claim.modifiedCount > 0 ? 'UNSOLD' : 'SKIPPED';
  }

  /**
   * The window the policy grants, but never past the start of the month.
   *
   * `bidCloseLeadDays` "has to exceed the payment window" (PlatformSetting),
   * and nothing enforced it: a long window, a short lead, or a late re-award
   * could set a deadline AFTER the placement was due to begin — a winner still
   * "inside their window" for a month already running unpaid. The deadline is
   * therefore the earlier of the two. What the winner is told is derived from
   * the deadline actually set, so a shortened window is stated as it is.
   */
  const promisedDeadline = now.getTime() + config.winnerPaymentHours * 60 * 60 * 1000;
  const paymentDeadlineAt = new Date(
    auction.periodStart ? Math.min(promisedDeadline, auction.periodStart.getTime()) : promisedDeadline,
  );

  /**
   * THE AWARD AND THE BOOKING ARE ONE STEP.
   *
   * An auction marked AWARDED with no booking behind it would be a winner with
   * nothing to pay for — and nothing for the payment step to attach to. So the
   * status change, the booking and the bid outcomes are one transaction: if the
   * booking cannot be written, the auction stays CLOSED and the next pass tries
   * again, rather than the system believing it sold something it did not.
   */
  let awarded = false;

  try {
    await withTransaction(
      async (session) => {
        const claim = await SpaceAuction.updateOne(
          { _id: auction._id, status: AUCTION_STATUS.CLOSED, winner: null },
          {
            $set: {
              status: AUCTION_STATUS.AWARDED,
              winner: candidate.seller,
              winningBid: candidate._id,
              winningAmount: candidate.amount,
              awardedAt: now,
              paymentDeadlineAt,
              winnerSettledAt: null,
              winnerRefundedAt: null,
            },
            $inc: { awardAttempts: 1 },
            $push: {
              statusHistory: move(auction, AUCTION_STATUS.AWARDED, {
                by: actorId,
                byType,
                note: `Awarded at ${candidate.amount} paise`,
              }),
            },
          },
          { session },
        );

        // Somebody else awarded it between the read and the write. Write nothing.
        if (claim.modifiedCount === 0) return;

        // Every commercial field comes from the auction, never from a request.
        await spaceBookingService.createForAward(
          {
            _id: auction._id,
            space: auction.space,
            period: auction.period,
            periodStart: auction.periodStart,
            periodEnd: auction.periodEnd,
            winner: candidate.seller,
            winningBid: candidate._id,
            winningAmount: candidate.amount,
          },
          { session, req, actorId },
        );

        await SpaceBid.updateOne(
          { _id: candidate._id },
          { $set: { status: SPACE_BID_STATUS.WON } },
          { session },
        );
        await SpaceBid.updateMany(
          {
            auction: auction._id,
            _id: { $ne: candidate._id },
            status: { $in: [SPACE_BID_STATUS.PLACED, SPACE_BID_STATUS.OUTBID] },
          },
          { $set: { status: SPACE_BID_STATUS.LOST } },
          { session },
        );

        awarded = true;
      },
      { label: 'spaceAuction.award' },
    );
  } catch (error) {
    /**
     * A duplicate key means a live booking already exists for this auction —
     * another pass got there first. The transaction aborted, so the auction is
     * untouched and reporting SKIPPED is the truth.
     */
    if (error?.code === 11000) return 'SKIPPED';
    throw error;
  }

  if (!awarded) return 'SKIPPED';

  await recordAudit({
    req,
    actor: actorId,
    seller: candidate.seller,
    action: AUDIT_ACTIONS.SPACE_AUCTION_AWARDED,
    resourceType: 'SpaceAuction',
    resourceId: auction._id,
    message: `Auction for ${auction.period} awarded at ${candidate.amount} paise`,
    after: { winner: candidate.seller.toString(), amount: candidate.amount },
  }).catch(() => {});

  /**
   * AFTER the commit, and after the audit row.
   *
   * The winner has a payment window measured in hours and a sweep that hands
   * the slot to the next bidder when it elapses, so being told is not a
   * courtesy — it is the difference between losing a placement and choosing
   * not to pay for one. The bus swallows handler failures, so a notification
   * that cannot be built never turns a completed award into a failed one.
   */
  await emit(DOMAIN_EVENTS.SPACE_AUCTION_WON, { auctionId: auction._id });

  return 'AWARDED';
}

/** Award every closed auction waiting for a decision. */
export async function awardClosed({ limit = 200, now = new Date() } = {}) {
  const due = await SpaceAuction.find({ status: AUCTION_STATUS.CLOSED }).limit(limit);

  let awarded = 0;
  let unsold = 0;

  for (const auction of due) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await awardAuction(auction._id, { now });
    if (outcome === 'AWARDED') awarded += 1;
    if (outcome === 'UNSOLD') unsold += 1;
  }

  return { awarded, unsold, examined: due.length };
}

/**
 * The 48-hour unpaid-winner rule.
 *
 * PAYMENT DOES NOT EXIST YET, and this deliberately does not pretend otherwise.
 * What it does is the part that must be right before money arrives: a winner
 * who has not settled by the deadline loses the slot, their bid is marked
 * EXPIRED_UNPAID so it cannot win again, the auction returns to CLOSED, and the
 * next highest bidder is awarded — or the month goes UNSOLD and stays empty.
 *
 * `winnerSettledAt` is the single seam. The step that introduces payment sets
 * it, and this sweep needs no change at all.
 */
export async function expireUnpaidAwards({ limit = 200, now = new Date() } = {}) {
  const due = await SpaceAuction.find({
    status: AUCTION_STATUS.AWARDED,
    winnerSettledAt: null,
    // A REFUNDED award is not an unpaid one. It waits for a person.
    winnerRefundedAt: null,
    paymentDeadlineAt: { $lte: now },
  }).limit(limit);

  let expired = 0;
  let reAwarded = 0;
  let unsold = 0;

  for (const auction of due) {
    /**
     * Held BEFORE the re-award below, which will overwrite `winner` and
     * `winningAmount` on this same auction. The bid is the only remaining
     * record of what the lapsed winner offered.
     */
    const lapsedBidId = auction.winningBid;

    /**
     * RELEASING A SLOT IS ONE STEP, NOT FOUR.
     *
     * The auction going back to CLOSED, the lapsed bid being retired, the
     * booking being cancelled and the other bids coming back into the running
     * were four separate writes. A process that died after the first left an
     * auction that was CLOSED with a winner's booking still standing — and the
     * booking's unique index then refused every re-award, for ever, with the
     * slot neither sold nor free. They are one transaction now: all four
     * happen or none does, and the next pass simply tries again.
     */
    let released = false;

    // eslint-disable-next-line no-await-in-loop
    await withTransaction(
      async (session) => {
        // The callback can be retried; a retry starts from nothing.
        released = false;

        // Conditional on the SAME winning bid and on being unsettled, so a
        // payment landing between the read and the write is not trampled — it
        // and this are both conditional on `winnerSettledAt: null`, and
        // whichever commits first, the other matches nothing.
        const claim = await SpaceAuction.updateOne(
          {
            _id: auction._id,
            status: AUCTION_STATUS.AWARDED,
            winnerSettledAt: null,
            // Refunded between the read above and this write: not ours to release.
            winnerRefundedAt: null,
            winningBid: auction.winningBid,
          },
          {
            $set: {
              status: AUCTION_STATUS.CLOSED,
              winner: null,
              winningBid: null,
              winningAmount: null,
              awardedAt: null,
              paymentDeadlineAt: null,
            },
            $push: {
              statusHistory: move(auction, AUCTION_STATUS.CLOSED, {
                note: 'Winner did not pay in time; slot released',
              }),
            },
          },
          { session },
        );

        if (claim.modifiedCount === 0) return;

        // The lapsed bid is out of the running for good.
        await SpaceBid.updateOne(
          { _id: lapsedBidId },
          { $set: { status: SPACE_BID_STATUS.EXPIRED_UNPAID } },
          { session },
        );

        /**
         * Release the booking too.
         *
         * It is not deleted — the vendor did win it, and what became of that
         * is worth keeping. Cancelling is also what frees the partial unique
         * index on `{ space, period }`, so the runner-up's booking can be
         * written on the re-award below.
         */
        await spaceBookingService.cancelForAuction(auction._id, {
          reason: 'Winner did not pay within the payment window',
          session,
        });

        // Everything else that lost when this bid won becomes live again, so
        // the next highest can be considered.
        await SpaceBid.updateMany(
          { auction: auction._id, status: SPACE_BID_STATUS.LOST },
          { $set: { status: SPACE_BID_STATUS.PLACED } },
          { session },
        );

        released = true;
      },
      { label: 'spaceAuction.expireUnpaid' },
    );

    if (!released) continue;

    expired += 1;

    /**
     * AFTER the commit — nobody is told about a release that did not happen.
     * Told before the slot is offered to anyone else, so the sequence a vendor
     * sees matches the sequence that happened. Only this seller is addressed;
     * whoever wins the re-award is not named to them, and they are not named to
     * whoever wins it.
     */
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.SPACE_AWARD_EXPIRED, {
      auctionId: auction._id,
      bidId: lapsedBidId,
    });

    // eslint-disable-next-line no-await-in-loop
    const outcome = await awardAuction(auction._id, { now });
    if (outcome === 'AWARDED') reAwarded += 1;
    if (outcome === 'UNSOLD') unsold += 1;
  }

  return { expired, reAwarded, unsold, examined: due.length };
}

/**
 * Remind winners whose payment window is running out.
 *
 * WHY THIS IS A SWEEP AND NOT A SCHEDULED JOB PER WINNER
 * ------------------------------------------------------
 * The housekeeping cron already runs every fifteen minutes and already reads
 * exactly this set of auctions to expire them. A reminder is the same query one
 * threshold earlier, so it costs one more pass over a bounded set rather than a
 * second scheduling mechanism with its own failure modes.
 *
 * THE THRESHOLD IS DERIVED, NOT CONFIGURED
 * ----------------------------------------
 * Halfway through the window the auction itself granted — 24 hours into a
 * 48-hour deadline. That needs no new setting to keep in step with
 * `winnerPaymentHours`, and it moves automatically if an operator changes it.
 *
 * SENT ONCE, AND THE NOTIFICATION DOMAIN IS WHAT GUARANTEES IT
 * -----------------------------------------------------------
 * This emits on every run while an auction sits in the window. The subscriber's
 * idempotency key — auction, recipient, type — means the first one is written
 * and every later one is refused by a unique index. No `remindedAt` column was
 * added: a second record of "have we said this" is a second thing that can
 * disagree with the first.
 */
export async function remindUnpaidWinners({ limit = 200, now = new Date() } = {}) {
  const due = await SpaceAuction.find({
    status: AUCTION_STATUS.AWARDED,
    winnerSettledAt: null,
    // Nobody whose money was sent back is asked to pay.
    winnerRefundedAt: null,
    paymentDeadlineAt: { $gt: now },
    awardedAt: { $ne: null },
  }).limit(limit);

  let reminded = 0;

  for (const auction of due) {
    const granted = auction.paymentDeadlineAt - auction.awardedAt;
    const remaining = auction.paymentDeadlineAt - now;

    // Not yet halfway through the window this winner was given.
    if (granted <= 0 || remaining > granted / 2) continue;

    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.SPACE_PAYMENT_DUE, { auctionId: auction._id });
    reminded += 1;
  }

  return { reminded, examined: due.length };
}

/**
 * How long before bidding closes the bidders are told it is about to.
 *
 * A fixed day. Unlike the payment reminder, this cannot be "half the window":
 * a bidding window is weeks long, and half of weeks is not "soon".
 */
export const CLOSING_SOON_LEAD_HOURS = 24;

/**
 * Tell an auction's bidders that bidding is about to close.
 *
 * The same shape as `remindUnpaidWinners`, and for the same reason: it emits on
 * every run while an auction sits inside the last day, and the notification's
 * own idempotency key — auction, recipient, type — is what makes each bidder
 * hear it once. An auction that has already closed is not in this query at all.
 */
export async function remindClosingSoon({ limit = 200, now = new Date() } = {}) {
  const horizon = new Date(now.getTime() + CLOSING_SOON_LEAD_HOURS * 60 * 60 * 1000);

  const due = await SpaceAuction.find({
    status: AUCTION_STATUS.OPEN,
    bidsCloseAt: { $gt: now, $lte: horizon },
    // Nobody has bid, so there is nobody to tell.
    bidCount: { $gt: 0 },
  })
    .select('_id')
    .limit(limit);

  for (const auction of due) {
    // eslint-disable-next-line no-await-in-loop
    await emit(DOMAIN_EVENTS.SPACE_AUCTION_CLOSING_SOON, { auctionId: auction._id });
  }

  return { closingSoon: due.length, examined: due.length };
}

/* ========================================================================== *
 * Bidding
 * ========================================================================== */

/**
 * The smallest amount this auction would accept next.
 *
 * EXTRACTED, NOT COPIED. `placeBid` enforces this and the vendor screen displays
 * it; if the two were written separately they would eventually disagree, and a
 * vendor would be shown a figure the server then rejects. There is one
 * expression and both callers use it.
 *
 * With no standing bid the floor is the reserve — a first bid does not have to
 * clear an increment over nothing. After that it is the leader plus the
 * configured increment.
 */
export function requiredBidFor(auction, config) {
  const standing = auction?.highestBid?.amount ?? null;
  return standing === null
    ? (auction?.reservePrice ?? 0)
    : standing + config.minimumBidIncrement;
}

/**
 * Place a bid.
 *
 * ORDER OF OPERATIONS, and none of it is negotiable:
 *
 *   1. validate the auction, the clock, the seller and the amount
 *   2. INSERT the bid           — append-only; the history keeps the attempt
 *   3. claim `highestBid` atomically, conditional on clearing the increment
 *   4. demote the bid this one displaced
 *
 * Step 3 is the whole concurrency story. Its filter carries the increment rule,
 * so two bids arriving together are ordered by the database rather than by
 * whichever handler read first — the loser is told it was outbid and its row is
 * marked OUTBID rather than silently discarded.
 */
export async function placeBid(auctionId, sellerId, amount, { actorId, req } = {}) {
  assertMinor(amount, 'bid amount');
  if (amount < 1) throw ApiError.badRequest('A bid must be a positive amount.');

  const auction = await loadById(auctionId);
  const config = await auctionConfig();
  const now = new Date();

  if (!auction.isBiddable(now)) {
    throw ApiError.conflict(
      auction.status === AUCTION_STATUS.OPEN
        ? 'Bidding on this placement is not open right now.'
        : `An auction that is ${auction.status} is not accepting bids.`,
    );
  }

  // The seller has to be a live business at the moment of bidding, not merely
  // to have been one when they registered.
  const seller = await SellerProfile.findById(sellerId).select('status');
  if (!seller || seller.status !== SELLER_STATUS.APPROVED) {
    throw ApiError.forbidden('Your seller account must be approved before you can bid.');
  }

  if (amount < auction.reservePrice) {
    throw ApiError.badRequest(
      `This placement has a reserve of ${auction.reservePrice} paise.`,
      { errors: [{ field: 'amount', message: 'BELOW_RESERVE' }] },
    );
  }

  const standing = auction.highestBid?.amount ?? null;
  const required = requiredBidFor(auction, config);

  if (standing !== null && amount < required) {
    // Said plainly when it is their own bid they are failing to beat, because
    // "you were outbid" would be actively misleading.
    const alreadyLeading = String(auction.highestBid.seller) === String(sellerId);

    throw ApiError.badRequest(
      alreadyLeading
        ? `You are already the highest bidder. A new bid must be at least ${required} paise.`
        : `A bid must be at least ${required} paise.`,
      {
        errors: [
          {
            field: 'amount',
            message: alreadyLeading ? 'ALREADY_HIGHEST_BIDDER' : 'BELOW_MINIMUM_INCREMENT',
          },
        ],
      },
    );
  }

  // --- 2. Append the bid ----------------------------------------------------
  const bid = await SpaceBid.create({
    auction: auction._id,
    space: auction.space._id ?? auction.space,
    period: auction.period,
    seller: sellerId,
    placedBy: actorId,
    amount,
    status: SPACE_BID_STATUS.PLACED,
    placedAt: now,
  });

  // --- 3. Claim the lead, atomically ---------------------------------------
  const displaced = auction.highestBid?.bid ?? null;

  const claim = await SpaceAuction.updateOne(
    {
      _id: auction._id,
      status: AUCTION_STATUS.OPEN,
      bidsCloseAt: { $gt: now },
      $or: [
        { highestBid: null },
        // The increment rule, enforced by the database rather than by the
        // check above — which two concurrent bids would both have passed.
        { 'highestBid.amount': { $lte: amount - config.minimumBidIncrement } },
      ],
    },
    {
      $set: {
        highestBid: { bid: bid._id, seller: sellerId, amount, at: now },
      },
      $inc: { bidCount: 1 },
    },
  );

  if (claim.modifiedCount === 0) {
    // Somebody cleared the increment first. The attempt is real and stays on
    // the record; it simply never led.
    await SpaceBid.updateOne({ _id: bid._id }, { $set: { status: SPACE_BID_STATUS.OUTBID } });

    throw ApiError.conflict(
      'Another vendor bid higher while this was being placed. Refresh and bid again.',
      { errors: [{ field: 'amount', message: 'OUTBID' }] },
    );
  }

  // --- 4. Demote what this displaced ---------------------------------------
  if (displaced) {
    await SpaceBid.updateOne(
      { _id: displaced, status: SPACE_BID_STATUS.PLACED },
      { $set: { status: SPACE_BID_STATUS.OUTBID } },
    );

    /**
     * Tell whoever was leading — unless that was this same seller raising
     * their own bid, who has been outbid by nobody. The payload names the
     * DISPLACED bid; the handler addresses that bid's seller and no one else.
     */
    if (String(auction.highestBid.seller) !== String(sellerId)) {
      await emit(DOMAIN_EVENTS.SPACE_BID_OUTBID, { auctionId: auction._id, bidId: displaced });
    }
  }

  await recordAudit({
    req,
    actor: actorId,
    seller: sellerId,
    action: AUDIT_ACTIONS.SPACE_BID_PLACED,
    resourceType: 'SpaceAuction',
    resourceId: auction._id,
    message: `Bid of ${amount} paise placed for ${auction.period}`,
  }).catch(() => {});

  return bid;
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/** A seller's own highest bid on one auction, for their view of it. */
async function highestBidOf(auctionId, sellerId) {
  const bid = await SpaceBid.findOne({ auction: auctionId, seller: sellerId }).sort({
    amount: -1,
    placedAt: 1,
  });

  return bid?.amount ?? null;
}

export async function listForVendor({ page = 1, limit = 20, status, spaceId } = {}) {
  const filter = {
    // A vendor sees what they can act on or has just been decided — never a
    // draft month that has not opened.
    status: status
      ? status
      : { $in: [AUCTION_STATUS.OPEN, AUCTION_STATUS.CLOSED, AUCTION_STATUS.AWARDED, AUCTION_STATUS.UNSOLD] },
  };
  if (spaceId && mongoose.isValidObjectId(spaceId)) filter.space = spaceId;

  const [items, total] = await Promise.all([
    SpaceAuction.find(filter)
      .populate('space')
      .sort({ period: 1, createdAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpaceAuction.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function getForVendor(auctionId, sellerId) {
  const auction = await loadById(auctionId);
  const yourHighestBid = await highestBidOf(auction._id, sellerId);

  return { auction, yourHighestBid };
}

/** A seller's own bidding history. Never anybody else's. */
export async function listBidsForSeller(sellerId, { page = 1, limit = 20, auctionId } = {}) {
  const filter = { seller: sellerId };
  if (auctionId && mongoose.isValidObjectId(auctionId)) filter.auction = auctionId;

  const [items, total] = await Promise.all([
    SpaceBid.find(filter)
      .sort({ placedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpaceBid.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function listForAdmin({ page = 1, limit = 20, status, spaceId, period } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (period) filter.period = period;
  if (spaceId && mongoose.isValidObjectId(spaceId)) filter.space = spaceId;

  const [items, total] = await Promise.all([
    SpaceAuction.find(filter)
      .populate('space')
      .sort({ period: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpaceAuction.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/** The full bid history, bidders included. Admin only — see the DTOs. */
export async function listBidsForAuction(auctionId, { page = 1, limit = 50 } = {}) {
  await loadById(auctionId);

  const filter = { auction: auctionId };

  const [items, total] = await Promise.all([
    SpaceBid.find(filter)
      .sort({ amount: -1, placedAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    SpaceBid.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/* ========================================================================== *
 * Administrative actions
 * ========================================================================== */

/** Close bidding early. The award still runs through the same path. */
export async function closeNow(auctionId, { actorId, req } = {}) {
  const auction = await loadById(auctionId);

  if (auction.status === AUCTION_STATUS.CLOSED) return auction;
  if (auction.status !== AUCTION_STATUS.OPEN) {
    throw ApiError.conflict(`An auction that is ${auction.status} cannot be closed.`);
  }

  const now = new Date();
  await SpaceAuction.updateOne(
    { _id: auction._id, status: AUCTION_STATUS.OPEN },
    {
      $set: { status: AUCTION_STATUS.CLOSED, closedAt: now },
      $push: {
        statusHistory: move(auction, AUCTION_STATUS.CLOSED, {
          by: actorId,
          byType: 'ADMIN',
          note: 'Closed by an administrator',
        }),
      },
    },
  );

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.SPACE_AUCTION_CLOSED,
    resourceType: 'SpaceAuction',
    resourceId: auction._id,
    message: `Auction for ${auction.period} closed`,
  }).catch(() => {});

  return loadById(auctionId);
}

/** Decide a closed auction now rather than waiting for the sweep. */
export async function awardNow(auctionId, { actorId, req } = {}) {
  const auction = await loadById(auctionId);

  if (auction.status !== AUCTION_STATUS.CLOSED) {
    throw ApiError.conflict(`An auction that is ${auction.status} cannot be awarded.`);
  }

  await awardAuction(auction._id, { actorId, byType: 'ADMIN', req });

  return loadById(auctionId);
}

/**
 * Cancel. Terminal, and it does not pretend bids never happened.
 *
 * Live bids become LOST rather than vanishing: a vendor who bid deserves a
 * record of what became of it, and deleting the rows would leave the auction's
 * own history describing events with no evidence behind them.
 */
export async function cancelAuction(auctionId, { actorId, reason, req } = {}) {
  const auction = await loadById(auctionId);

  if (auction.status === AUCTION_STATUS.CANCELLED) return auction;
  if ([AUCTION_STATUS.UNSOLD].includes(auction.status)) {
    throw ApiError.conflict(`An auction that is ${auction.status} cannot be cancelled.`);
  }

  /**
   * A PAID PLACEMENT IS NOT CANCELLED OUT FROM UNDER ITS MONEY.
   *
   * This used to cancel anything that was not UNSOLD — including an auction
   * whose winner had paid. The booking was cancelled, the advertisement came
   * down, and the payment stayed PAID with nothing to say it was owed back.
   *
   * A refund is a call to the payment provider and cannot be part of this
   * database transaction, so this does not pretend to do both. It refuses, and
   * says what to do first: refund the payment (which un-pays the booking and
   * clears the settled mark), then cancel.
   */
  const PAID_MESSAGE =
    'This placement has been paid for. Refund the payment first, then cancel the auction.';

  const paidBooking = await SpaceBooking.exists({
    auction: auction._id,
    paymentStatus: BOOKING_PAYMENT_STATUS.PAID,
  });
  if (auction.winnerSettledAt || paidBooking) throw ApiError.conflict(PAID_MESSAGE);

  /**
   * One transaction: the auction, its bids and its booking move together or
   * not at all. The claim is conditional on the auction still being UNSETTLED,
   * so a payment landing between the check above and this write is not
   * trampled — settlement claims the same field, and whichever commits first,
   * the other matches nothing.
   */
  let cancelled = false;

  await withTransaction(
    async (session) => {
      cancelled = false;

      const claim = await SpaceAuction.updateOne(
        { _id: auction._id, status: { $ne: AUCTION_STATUS.CANCELLED }, winnerSettledAt: null },
        {
          $set: {
            status: AUCTION_STATUS.CANCELLED,
            cancelledAt: new Date(),
            cancelReason: reason ?? null,
            winner: null,
            winningBid: null,
            winningAmount: null,
            paymentDeadlineAt: null,
          },
          $push: {
            statusHistory: move(auction, AUCTION_STATUS.CANCELLED, {
              by: actorId,
              byType: 'ADMIN',
              note: reason ?? 'Cancelled',
            }),
          },
        },
        { session },
      );

      if (claim.modifiedCount === 0) return;

      await SpaceBid.updateMany(
        {
          auction: auction._id,
          status: { $in: [SPACE_BID_STATUS.PLACED, SPACE_BID_STATUS.OUTBID, SPACE_BID_STATUS.WON] },
        },
        { $set: { status: SPACE_BID_STATUS.LOST } },
        { session },
      );

      // Whatever was booked against it goes with it.
      await spaceBookingService.cancelForAuction(auction._id, {
        reason: reason ?? 'Auction cancelled',
        actorId,
        req,
        session,
      });

      cancelled = true;
    },
    { label: 'spaceAuction.cancel' },
  );

  if (!cancelled) {
    // Nothing was written. Either somebody else cancelled it, or it was paid for
    // in the moment between the check and the claim.
    const fresh = await loadById(auctionId);
    if (fresh.status === AUCTION_STATUS.CANCELLED) return fresh;
    throw ApiError.conflict(PAID_MESSAGE);
  }

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.SPACE_AUCTION_CANCELLED,
    resourceType: 'SpaceAuction',
    resourceId: auction._id,
    message: `Auction for ${auction.period} cancelled`,
  }).catch(() => {});

  return loadById(auctionId);
}

/**
 * One full housekeeping pass, in dependency order.
 *
 * Generate before opening, open before closing, close before awarding, award
 * before expiring — so a single run can carry an auction as far as it is due to
 * go rather than needing one run per transition.
 */
export async function runHousekeeping({ limit = 200, now = new Date() } = {}) {
  const generated = await generateUpcoming({ now });
  const opened = await openDue({ limit, now });

  // Before closing, in the same pass: an auction this run closes is past
  // "closing soon", and the query below would not find it afterwards anyway.
  const closingSoon = await remindClosingSoon({ limit, now });
  const closed = await closeDue({ limit, now });
  const awarded = await awardClosed({ limit, now });

  /**
   * Remind BEFORE expiring, in the same pass.
   *
   * A winner whose deadline passes during this run is expired below; one whose
   * deadline is merely close is reminded here. Running the reminder second
   * would mean the run that takes the slot away is also the run that asks for
   * the money.
   */
  const reminded = await remindUnpaidWinners({ limit, now });
  const expired = await expireUnpaidAwards({ limit, now });

  /**
   * The DISPLAY lifecycle runs last, and in the same pass.
   *
   * It belongs here rather than in a second cron because it depends on what the
   * steps above just decided: a booking created by this pass's award, paid and
   * approved earlier, becomes eligible to go live the moment it exists. Two
   * schedules would mean a placement whose month has started waiting up to a
   * whole extra interval for a different job to notice.
   */
  const display = await spaceBookingService.runDisplayLifecycle({ limit, now });

  logger.debug?.('Space auction housekeeping', {
    generated,
    opened,
    closingSoon,
    closed,
    awarded,
    reminded,
    expired,
    display,
  });

  return { generated, opened, closingSoon, closed, awarded, reminded, expired, display };
}

export const spaceAuctionService = Object.freeze({
  periodOf,
  periodBounds,
  upcomingPeriods,
  bidsCloseFor,
  auctionConfig,
  requiredBidFor,
  loadById,
  generateUpcoming,
  openDue,
  closeDue,
  awardAuction,
  awardClosed,
  remindUnpaidWinners,
  remindClosingSoon,
  expireUnpaidAwards,
  placeBid,
  listForVendor,
  getForVendor,
  listBidsForSeller,
  listForAdmin,
  listBidsForAuction,
  closeNow,
  awardNow,
  cancelAuction,
  runHousekeeping,
});

export default spaceAuctionService;
