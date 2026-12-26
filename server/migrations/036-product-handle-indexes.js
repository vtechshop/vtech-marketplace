/**
 * SaaS S4b — the new `producthandles` collection's indexes.
 *
 * A new collection: nothing existing is touched, no document is written.
 * `createIndexes` only adds the indexes the model declares.
 *
 *   producthandles { seller, handle }  unique — a handle is unique per seller
 *                  { product }         unique — one handle per product
 *
 * Must run before handles are created in production (037, or the store
 * subscriber once `stores` is switched on): without the unique indexes two
 * products could share a handle.
 */

export const name = '036-product-handle-indexes';

export async function up({ logger }) {
  const { default: ProductHandle } = await import('../src/models/ProductHandle.js');
  await ProductHandle.createIndexes();
  const built = await ProductHandle.collection.indexes();
  logger.info('Indexes ensured: ProductHandle', { names: built.map((index) => index.name) });
}
