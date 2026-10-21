/**
 * Home banners.
 *
 * A new collection, so nothing existing is touched. `createIndexes` (not
 * `syncIndexes`) only ever adds the indexes the model declares and never drops
 * one, so running this cannot remove anything.
 *
 *   storefrontbanners { isActive, position, createdAt } — the storefront's read, in order
 */

export const name = '025-storefront-banner-indexes';

export async function up({ logger }) {
  const { default: StorefrontBanner } = await import('../src/models/StorefrontBanner.js');
  await StorefrontBanner.createIndexes();
  const built = await StorefrontBanner.collection.indexes();
  logger.info('Indexes ensured: StorefrontBanner', { names: built.map((index) => index.name) });
}
