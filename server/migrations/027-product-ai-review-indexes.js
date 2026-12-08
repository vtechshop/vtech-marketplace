/**
 * Seller product AI reviews.
 *
 * A new collection, so nothing existing is touched. `createIndexes` (not
 * `syncIndexes`) only ever adds the indexes the model declares and never drops
 * one, so running this cannot remove anything.
 *
 *   productaireviews { status, nextAttemptAt }          — the worker's due work
 *                    { product, requestedAt: -1 }        — a product's latest review
 *                    { product, submissionKey } unique   — one review per submission
 *                    { lastAttemptAt, seller }           — the daily budgets
 */

export const name = '027-product-ai-review-indexes';

export async function up({ logger }) {
  const { default: ProductAiReview } = await import('../src/models/ProductAiReview.js');
  await ProductAiReview.createIndexes();
  const built = await ProductAiReview.collection.indexes();
  logger.info('Indexes ensured: ProductAiReview', { names: built.map((index) => index.name) });
}
