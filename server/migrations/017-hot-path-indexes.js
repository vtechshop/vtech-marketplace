/**
 * ==========================================================================
 *  017 — indexes that remove a MEASURED blocking sort  (Phase N3 / N17)
 * ==========================================================================
 *
 * THE PATTERN THIS FIXES
 * ----------------------
 * Almost every list surface in the platform had an index of the shape
 * `{ owner, status, createdAt }`. It serves the FILTERED view perfectly:
 *
 *     Order.find({ sellers, status: 'CONFIRMED' }).sort({ createdAt: -1 })
 *       -> LIMIT -> FETCH -> IXSCAN          (sort comes from the index)
 *
 * It cannot serve the UNFILTERED view at all. With `status` absent, `createdAt`
 * is no longer a continuation of the key pattern, so MongoDB reads the owner's
 * entire history and sorts it in memory:
 *
 *     Order.find({ sellers }).sort({ createdAt: -1 })
 *       -> SORT  -> FETCH -> IXSCAN          (blocking, in memory)
 *
 * And the unfiltered view is the one that opens by DEFAULT. The vendor order
 * list, the notification bell, the affiliate earnings page, the supplier inbox,
 * the vendor catalogue — every one of them landed on the slow path, while the
 * fast path served the filter a user has to apply deliberately.
 *
 * WHY THIS IS A CORRECTNESS PROBLEM, NOT A SPEED ONE
 * --------------------------------------------------
 * A blocking sort does not degrade gracefully. MongoDB refuses any in-memory
 * sort over 32MB and returns an ERROR. So these endpoints work perfectly in
 * development, work in staging, work in production for months — and then one
 * seller's order list stops loading entirely, with a database error, at a size
 * nobody was watching for. That is why this is in a hardening phase rather than
 * a performance backlog.
 *
 * EVERY INDEX BELOW WAS MEASURED
 * ------------------------------
 * `explain('queryPlanner')` against the live Atlas cluster, for the filter and
 * sort the service actually issues — not a plausible reconstruction of it. Two
 * of the original candidates were dropped when measurement disagreed with the
 * guess, and two queries were re-measured after the first attempt used the
 * wrong field name. Index selection and stage shape are properties of the
 * INDEXES rather than of the data, so an empty collection answers the question.
 *
 *   surface                          before                     after
 *   ------------------------------------------------------------------------
 *   Order   vendor list              SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Order   admin list               SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   Product vendor catalogue         SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Notification bell                SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Notification bell (unread)       SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Notification admin list          SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   Commission affiliate list        SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Commission admin list            SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   Quotation seller / buyer         SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Quotation admin list             SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   RFQ     supplier inbox           SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   RFQ     admin list               SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   Dispute seller list              SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Dispute admin queue              SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   Payout  seller / affiliate       SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   Payout  admin queue              SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   User    admin list               SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   AuditLog admin list              SORT -> COLLSCAN           LIMIT -> FETCH -> IXSCAN
 *   Conversation inbox               SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> IXSCAN
 *   SponsoredCampaign serving        SORT -> FETCH -> IXSCAN    LIMIT -> FETCH -> SORT_MERGE
 *                                    [RETIRED — see below]
 *
 * SORT_MERGE on the last line is NOT a blocking sort. The campaign filter used
 * `status: { $in: [ACTIVE, APPROVED] }`, so the planner walked the index once
 * per branch and merged the two already-ordered streams — an "explode for
 * sort" plan. No sorting occurred; the merge was streaming.
 *
 * THE SponsoredCampaign ROW IS HISTORY, NOT WORK
 * ----------------------------------------------
 * That measurement stands, but the collection does not. The pay-per-click
 * product was retired: `SponsoredCampaign.js` is deleted and migration 021
 * drops `sponsoredcampaigns` once it confirms the collection is empty. This
 * migration imported the model by name, so on a FRESH database it threw
 * ERR_MODULE_NOT_FOUND and stopped the whole run before 018–021 could apply.
 *
 * It has been removed from `COLLECTIONS` and from nowhere else. The other
 * eleven collections, their indexes and the measurements above are unchanged —
 * this migration's reason for existing is those eleven, and every one of them
 * is still live.
 *
 * WHAT WAS CONSIDERED AND REJECTED
 * --------------------------------
 *   Rewriting queries instead of indexing
 *     The same explode-for-sort trick was tried on Order and Product by adding
 *     `status: { $in: <every status> }` to the query — the same result set,
 *     expressed so the existing three-key index could serve it end to end. It
 *     did NOT work on either: `Order.sellers` and `Product.channels` are ARRAYS,
 *     so any index leading with them is multikey, and a multikey key cannot
 *     provide an ordering for a field that follows it. Measured, both times.
 *
 *   `{ order, createdAt }` on Payment
 *     "Latest payment for an order" does blocking-sort — over the two or three
 *     attempts one order ever has. Indexing that would cost every payment write
 *     to save sorting three documents.
 *
 *   Anything on AdEvent
 *     It is only ever aggregated, never listed. The `at`-based compound indexes
 *     from Phase I already serve those pipelines.
 *
 * INDEX DUPLICATION
 * -----------------
 * No index added here duplicates or supersedes another EXCEPT
 * `inbox_recent`, which extends `participants.user_1_lastMessageAt_-1` by one
 * key and makes it a redundant prefix.
 *
 * It is not dropped. Dropping an index is one-way on a live collection, and
 * rebuilding a multikey index over a large `participants` array is expensive to
 * undo if the decision turns out wrong. It joins the four redundant Product
 * single-field indexes (`seller_1`, `channels_1`, `status_1`, `category_1`) that
 * migration 016 recorded for the same reason. Index REMOVAL is one decision made
 * once, against production index-usage statistics — not a side effect of a
 * migration whose purpose is to add.
 *
 * WHY createIndexes() AND NOT syncIndexes()
 * -----------------------------------------
 * `syncIndexes()` DROPS any index not declared in the schema. That is fine for
 * a collection one migration owns end to end, which is why 016 used it on
 * Product and Category. It is the wrong tool across eleven collections: a single
 * undeclared index — one added by hand during an incident, or by a future
 * migration this one predates — would be silently destroyed mid-deploy.
 * `createIndexes()` only ever adds, which also makes this migration idempotent
 * by construction: re-running it is a no-op that returns the existing names.
 *
 * BACKFILL
 * --------
 * None. Indexes are derived from data that already exists; no document is read,
 * written or reshaped by this migration.
 *
 * PRODUCTION ORDERING
 * -------------------
 * Safe to run before or after the code that uses it. An index nothing queries
 * costs only write time; a query with no index still returns correct results,
 * just slowly. There is no window in which this migration and the deploy
 * disagree about what is correct.
 *
 * Atlas builds indexes without blocking reads or writes from 4.2 onward, so
 * this can run against a live cluster. On a large existing collection the build
 * still takes time and I/O — schedule it away from peak if the collections are
 * already large.
 */

export const name = '017-hot-path-indexes';

const COLLECTIONS = [
  'Order',
  'Product',
  'Notification',
  'Commission',
  'Quotation',
  'RFQ',
  'Dispute',
  'Payout',
  'User',
  'AuditLog',
  'Conversation',
];

export async function up({ logger }) {
  for (const modelName of COLLECTIONS) {
    const { default: Model } = await import(`../src/models/${modelName}.js`);

    // Adds every index the schema declares; never drops. See the header.
    await Model.createIndexes();

    const built = await Model.collection.indexes();
    logger.info(`Indexes ensured: ${modelName}`, {
      count: built.length,
      names: built.map((index) => index.name),
    });
  }
}
