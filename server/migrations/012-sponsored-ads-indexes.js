/**
 * ==========================================================================
 *  012 — sponsored ads indexes  (Phase I)
 *  RETIRED BY 021. KEPT AS A NO-OP SO THE LEDGER AND ORDERING SURVIVE.
 * ==========================================================================
 *
 * THIS MIGRATION NO LONGER BUILDS ANYTHING, AND MUST NOT
 * ------------------------------------------------------
 * It owned the indexes for `sponsoredcampaigns` and `adevents`, the two
 * collections of the pay-per-click advertising product. That product was
 * retired: its models, services, routes and clients are gone, and migration
 * 021 drops both collections once it has confirmed they are empty.
 *
 * So the `import('../src/models/SponsoredCampaign.js')` this file used to open
 * with pointed at a file that no longer exists. On any database that had
 * already recorded 012 the runner skipped it and nobody noticed. On a FRESH
 * database it threw ERR_MODULE_NOT_FOUND, the runner stopped — "Nothing after
 * this point was applied" — and migrations 013 through 021 never ran. With
 * `autoIndex: !env.isProduction`, a fresh production database would then have
 * had no `one_auction_per_space_month`, no live-booking partial uniqueness and
 * no SpacePayment idempotency key: the uniqueness rules that ARE the
 * fixed-placement product, silently absent.
 *
 * WHY A NO-OP RATHER THAN A DELETED FILE
 * --------------------------------------
 * The ledger keys on `name`. Deleting the file would leave `012-...` recorded
 * as applied on every existing database with nothing on disk to match it, and
 * would renumber nothing while making the history lie about what ran. The file
 * stays, the name stays, the position stays; only the work is gone — which is
 * the honest description of what happened to it.
 *
 * WHY NOT REBUILD THE INDEXES SOME OTHER WAY
 * ------------------------------------------
 * There is no reachable case that wants them:
 *
 *   - Fresh database: neither collection exists, nothing writes to either, and
 *     021 drops them nine migrations later. Creating indexes here would create
 *     the collections for the sole purpose of dropping them again.
 *   - Existing database with real advertising history: 012 is already in the
 *     ledger, so this file is skipped entirely. The data is untouched, and 021
 *     refuses to drop a collection that holds anything.
 *
 * An index exists to serve a query. No query remains.
 *
 * ==========================================================================
 *  WHAT IT DID, FOR THE RECORD
 * ==========================================================================
 *
 * ONE UNIQUENESS RULE, AND IT WAS THE WHOLE PHASE
 *
 *   one_event_per_campaign_event_id   unique { campaign, eventId }
 *     Every charge inserted an AdEvent BEFORE it touched the budget, so a
 *     replayed click, a double-fired beacon, or two instances processing the
 *     same report could not charge twice — the second insert was refused by
 *     the database rather than by an `if (alreadySeen)` that both copies would
 *     pass.
 *
 *     `eventId` was `<placementId>:<type>`, derived from the SIGNED placement
 *     token the server minted when it served the ad. A client could not invent
 *     one, so it could not forge a fresh id to slip past this index.
 *
 * QUERY INDEXES
 *
 *   SponsoredCampaign
 *     { seller, status, createdAt }        the vendor's campaign list
 *     { status, channel, startAt, endAt, remainingBudget }
 *                                          THE serving query. Field order was
 *                                          deliberate: the two equalities
 *                                          narrowed first, then the ranges,
 *                                          with remainingBudget last as the
 *                                          least selective.
 *     { product, status } / { category, status }
 *                                          resolving what targeted a product
 *                                          or a category
 *     { status, submittedAt }              the moderation queue
 *
 *   AdEvent
 *     { campaign, type, at }               per-campaign reporting
 *     { product, type, at }                per-product reporting
 *     { seller, at }                       a seller's spend timeline
 *
 * No TTL anywhere. An ad event was what a seller was billed for; expiring the
 * events would have destroyed the answer to "why is my spend this figure?",
 * which is the only question anyone ever asks about them. It would also have
 * retired the replay guard, so an old report could be processed and charged a
 * second time.
 */

export const name = '012-sponsored-ads-indexes';

export async function up({ logger }) {
  logger.info(
    'Skipped: 012 built indexes for the retired pay-per-click collections ' +
      '(sponsoredcampaigns, adevents). Both are dropped by 021 once confirmed ' +
      'empty, and no code writes to either. Recorded so the ledger stays whole.',
    { built: 0, reason: 'RETIRED_BY_021' },
  );
}
