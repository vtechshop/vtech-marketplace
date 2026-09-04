/**
 * Phase M — search and discovery.
 *
 * ONE INDEX, ADDED ON MEASURED EVIDENCE
 * -------------------------------------
 *
 *   storefront_recent   Product
 *   { channels: 1, status: 1, publishedAt: -1, createdAt: -1, _id: -1 }
 *
 * `explain()` on the storefront's default listing — match `{channels, status}`,
 * sort `publishedAt` descending — returned:
 *
 *     SORT -> FETCH -> IXSCAN   using channels_1_status_1_category_1
 *
 * The existing compound index served the MATCH but not the ORDER, so every
 * storefront page load performed a blocking in-memory sort. That is invisible
 * on a small catalogue and fatal on a large one: a blocking sort has a 32MB
 * ceiling and fails the query outright once the matched set exceeds it. The
 * busiest query in the platform would begin returning errors at precisely the
 * point the catalogue became worth having.
 *
 * THE KEY PATTERN MATCHES THE SORT SPEC EXACTLY. A first attempt at the
 * three-key `{channels, status, publishedAt}` did NOT remove the sort: the
 * storefront orders by `publishedAt, createdAt, _id`, and the tie-breakers that
 * make pagination stable put the sort straight back in memory. Both were
 * measured against Atlas:
 *
 *     {channels, status, publishedAt}                   SORT  -> FETCH -> IXSCAN
 *     {channels, status, publishedAt, createdAt, _id}   LIMIT -> FETCH -> IXSCAN
 *
 * The five-key version has no SORT stage at all.
 *
 * WHAT WAS DELIBERATELY NOT ADDED
 * -------------------------------
 * M25 says to index real query patterns, not every field. Each of these was
 * considered and rejected with a reason:
 *
 *   { channels, status, brand }
 *     The brand facet groups over the whole matched set regardless, so an
 *     index changes the grouping cost very little. Not worth a write penalty on
 *     every product save.
 *
 *   { seller, ... } for the vendor picker
 *     Already served by `seller_1_status_1_updatedAt_-1` from Phase C.
 *
 *   Anything on Category
 *     The unique `path` index already serves the anchored prefix regex that
 *     resolves a category's descendants — `/^\/electronics\//` uses it as a
 *     range scan. Adding more would be indexing a collection with tens of rows.
 *
 *   A replacement text index
 *     `name_text_description_text_brand_text` already exists from Phase C. The
 *     search service uses escaped regex rather than `$text` deliberately:
 *     `$text` cannot do prefix matching (`"sony wh"` would not match
 *     `"Sony WH-1000XM5"`), cannot be combined with a second `$text` clause,
 *     and its relevance score is not controllable — the deterministic ladder in
 *     `search.service.js` is. The existing text index is left in place rather
 *     than dropped, because dropping it is a one-way operation on a live
 *     collection and it costs only write time.
 *
 * NOTE FOR PHASE O: this collection carries four redundant single-field indexes
 * — `seller_1`, `channels_1`, `status_1`, `category_1` — each of which is a
 * prefix of a compound index that already exists. They cost write throughput
 * and buy nothing. Removing them is a Phase O decision, made against measured
 * query plans, not a Phase M one.
 */

export const name = '016-search-indexes';

export async function up({ logger }) {
  const { default: Product } = await import('../src/models/Product.js');
  const { default: Category } = await import('../src/models/Category.js');

  for (const [label, Model] of [
    ['Product', Product],
    ['Category', Category],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
