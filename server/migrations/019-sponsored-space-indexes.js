/**
 * ==========================================================================
 *  019 — fixed-placement sponsored spaces  (Steps 1-3)
 * ==========================================================================
 *
 * Four new collections for the monthly placement auction: `sponsoredspaces`,
 * `spaceauctions`, `spacebids` and `spacebookings`. Nothing existing is
 * altered — the older pay-per-click system keeps its own collections and its
 * own indexes from migration 012, untouched.
 *
 * WHY THIS MIGRATION IS NOT OPTIONAL
 * ----------------------------------
 * `autoIndex` is deliberately OFF in production (`config/database.js`), so a
 * unique index that exists only in the schema exists only in development. Three
 * of the indexes below are not performance work — they ARE the product rules,
 * and without this migration production would enforce none of them:
 *
 *   - one auction per space per month
 *   - one live booking per space per month
 *   - one live booking per auction
 *
 * Every one of those is a race the application cannot win on its own. Two award
 * sweeps, two generators, or an administrator and a cron running together would
 * each read "nothing there yet" and each write. The index is the only arbiter.
 *
 * WHAT EACH INDEX IS FOR
 * ----------------------
 * SponsoredSpace
 *   { key } UNIQUE                'unique_space_key'
 *     The stable address the storefront and every auction refer to. Two spaces
 *     answering to one key is an ambiguous placement.
 *   { placement, category, isActive }  'space_by_placement'
 *     "Which space serves this page?" — equalities only.
 *   { isActive, createdAt }
 *     The console's default list.
 *
 * SpaceAuction
 *   { space, period } UNIQUE      'one_auction_per_space_month'
 *     THE product rule: one space plus one month equals one winner. If only one
 *     auction row can exist, only one winner can be produced from it.
 *   { status, bidsOpenAt } / { status, bidsCloseAt }
 *     The open and close sweeps.
 *   { status, winnerSettledAt, paymentDeadlineAt }
 *     The unpaid-winner sweep: awarded, unsettled, past the deadline.
 *   { status, period } · { space, period } · { winner, period }
 *     The vendor list, a space's history, and "what did this seller win".
 *
 * SpaceBid
 *   { auction, amount, placedAt }  'bid_ranking'
 *     Ranking and the deterministic tie-break — equal amounts are separated by
 *     who committed first, which resubmitting cannot game.
 *   { seller, placedAt } · { auction, seller, placedAt }
 *     "My bids", and one vendor's history on one auction.
 *   { auction, status, amount }
 *     The award scan over live bids.
 *
 * SpaceBooking
 *   { space, period } UNIQUE, PARTIAL   'one_live_booking_per_space_month'
 *   { auction } UNIQUE, PARTIAL         'one_live_booking_per_auction'
 *     Both filtered to displayStatus in {SCHEDULED, LIVE}. The PARTIAL half
 *     matters as much as the unique half: a plain unique index would honour
 *     "one winner per month" and then permanently block the slot the first time
 *     a winner failed to pay, because the dead booking would still occupy the
 *     key. Filtering on the live statuses lets a cancelled booking step aside
 *     for the runner-up while two simultaneously-active bookings stay
 *     impossible.
 *   { seller, period }             'booking_by_seller'
 *   { space, period, displayStatus, approvalStatus }  'booking_serving'
 *     The serving query, once serving exists.
 *   { paymentStatus, createdAt }   'booking_unpaid'
 *     The payment follow-up, oldest first.
 *
 * BACKFILL
 * --------
 * None. All four collections start empty; nothing in them predates this
 * migration, so there is no existing document that could violate a new unique
 * constraint. That is also why the unique indexes can be created directly
 * rather than being built after a de-duplication pass.
 */

export const name = '019-sponsored-space-indexes';

export async function up({ logger }) {
  const { default: SponsoredSpace } = await import('../src/models/SponsoredSpace.js');
  const { default: SpaceAuction } = await import('../src/models/SpaceAuction.js');
  const { default: SpaceBid } = await import('../src/models/SpaceBid.js');
  const { default: SpaceBooking } = await import('../src/models/SpaceBooking.js');

  for (const Model of [SponsoredSpace, SpaceAuction, SpaceBid, SpaceBooking]) {
    // eslint-disable-next-line no-await-in-loop
    await Model.createIndexes();

    // eslint-disable-next-line no-await-in-loop
    const built = await Model.collection.indexes();
    logger.info(`Indexes ensured: ${Model.modelName}`, {
      count: built.length,
      names: built.map((index) => index.name),
    });
  }
}
