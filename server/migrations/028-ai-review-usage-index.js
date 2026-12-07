/**
 * The daily count of AI review provider requests (Product AI Review Phase 3).
 *
 * A new collection, so nothing existing is touched. `createIndexes` (not
 * `syncIndexes`) only ever adds the index the model declares and never drops
 * one, so running this cannot remove anything.
 *
 *   aireviewusages { day } unique — one counter per UTC day
 *
 * Production runs with `autoIndex` off. Without this index two workers could
 * each create a counter for the same day, and the daily request ceiling would
 * be counted twice over.
 */

export const name = '028-ai-review-usage-index';

export async function up({ logger }) {
  const { default: AiReviewUsage } = await import('../src/models/AiReviewUsage.js');
  await AiReviewUsage.createIndexes();
  const built = await AiReviewUsage.collection.indexes();
  logger.info('Indexes ensured: AiReviewUsage', { names: built.map((index) => index.name) });
}
