/**
 * ==========================================================================
 *  022 — product reviews
 * ==========================================================================
 *
 * One new collection, `productreviews`: customers' reviews of products they
 * have received. Nothing existing is altered.
 *
 * NUMBERED 022, NOT 021. The runner orders migrations by filename and records
 * them by name; 021 belongs to a migration that was deliberately left out of
 * this branch (the retirement of CPC sponsored ads), so this one does not take
 * its number.
 *
 * WHY THIS IS NOT OPTIONAL
 * ------------------------
 * `autoIndex` is off in production, so an index that exists only in the schema
 * exists only in development. The first below is correctness, not speed:
 *
 *   { product, user } UNIQUE   'one_review_per_customer_per_product'
 *     One review per customer per product. The service checks first, but two
 *     submissions racing each other are settled by this index.
 *
 *   { product, createdAt }     'product_reviews_recent'
 *     A product's reviews newest first, and the per-product rating summary.
 *
 * BACKFILL
 * --------
 * None. The collection starts empty — no review could exist before the code
 * that writes one — so nothing can violate the unique constraint.
 */
export const name = '022-product-review-indexes';

export async function up({ logger }) {
  const { default: ProductReview } = await import('../src/models/ProductReview.js');

  await ProductReview.createIndexes();

  const built = await ProductReview.collection.indexes();
  logger.info('Indexes ensured: ProductReview', {
    count: built.length,
    names: built.map((index) => index.name),
  });
}
