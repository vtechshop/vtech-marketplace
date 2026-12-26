/**
 * SaaS S3 — the new `stores` collection's indexes.
 *
 * A new collection, so nothing existing is touched, and no document is
 * written. `createIndexes` (not `syncIndexes`) only adds the indexes the model
 * declares and never drops one.
 *
 *   stores { seller }    unique — one store per seller
 *          { slug }      unique — the address
 *          { slugKey }   unique — the look-alike-folded address, so two stores
 *                                 cannot have addresses a person would confuse
 *          { slugHistory.key }   — addresses a store gave up (S5)
 *          { status, updatedAt } — admin lists (S5)
 *
 * Production builds indexes through migrations (`autoIndex` is off there), so
 * this must run BEFORE the `stores` switch is turned on: without the unique
 * indexes, two first visits at once could create two stores for one seller.
 *
 * NOT RUN IN PRODUCTION YET. Needs the owner's go-ahead, a snapshot and a
 * dry run (`--status`) first, like every production migration.
 */

export const name = '034-store-indexes';

export async function up({ logger }) {
  const { default: Store } = await import('../src/models/Store.js');
  await Store.createIndexes();
  const built = await Store.collection.indexes();
  logger.info('Indexes ensured: Store', { names: built.map((index) => index.name) });
}
