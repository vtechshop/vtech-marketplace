/**
 * SaaS S6b — the indexes of the two new collections behind store home pages.
 *
 * New collections only: nothing existing is touched, no document is written.
 * `createIndexes` adds only the indexes the models declare.
 *
 *   storecollections { seller, updatedAt }   a seller's collections, newest first
 *   storeimages      { store, publicId }     unique — one record per uploaded
 *                                             picture, which is how a section
 *                                             proves a picture is its store's
 *
 * Must run before the `storeBuilder` switch is turned on in production
 * (`autoIndex` is off there), after 038.
 *
 * Home page sections themselves need no migration: a store without them reads
 * as no sections, and its page shows its products as before.
 *
 * NOT RUN IN PRODUCTION YET. Needs the owner's go-ahead, like 034 and 038.
 */

export const name = '039-store-sections-indexes';

export async function up({ logger }) {
  const { default: StoreCollection } = await import('../src/models/StoreCollection.js');
  const { default: StoreImage } = await import('../src/models/StoreImage.js');
  for (const model of [StoreCollection, StoreImage]) {
    await model.createIndexes();
    const built = await model.collection.indexes();
    logger.info(`Indexes ensured: ${model.modelName}`, { names: built.map((index) => index.name) });
  }
}
