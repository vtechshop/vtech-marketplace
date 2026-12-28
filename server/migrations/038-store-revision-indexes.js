/**
 * SaaS S6a — the new `storerevisions` collection's index.
 *
 * A new collection: nothing existing is touched, no document is written.
 * `createIndexes` only adds the index the model declares.
 *
 *   storerevisions { store, version }  unique — one revision per published
 *                                        version of a store's design
 *
 * Must run before the `storeBuilder` switch is turned on in production
 * (`autoIndex` is off there): without the unique index, two publishes at once
 * could both write version N.
 *
 * The new `design` field on stores needs no migration: a store without it
 * reads as the classic theme, never published.
 *
 * NOT RUN IN PRODUCTION YET. Needs the owner's go-ahead, like 034.
 */

export const name = '038-store-revision-indexes';

export async function up({ logger }) {
  const { default: StoreRevision } = await import('../src/models/StoreRevision.js');
  await StoreRevision.createIndexes();
  const built = await StoreRevision.collection.indexes();
  logger.info('Indexes ensured: StoreRevision', { names: built.map((index) => index.name) });
}
