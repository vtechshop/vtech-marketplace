/**
 * SaaS S6c — collection handles (the web address of a collection page).
 *
 * Collections made before S6c have no `handle`. This gives each one a handle
 * made from its title, unique within its store (`festive-picks`,
 * `festive-picks-2`…), the same way the collections service makes them, and
 * then ensures the model's indexes, among them the unique partial index
 * { seller, handle }.
 *
 * Writes only `handle`, and only on collections that have none. Nothing else
 * changes, and a second run finds nothing to do. Until it runs, a collection
 * without a handle is still reached by its id, so nothing breaks meanwhile.
 *
 * Production has no collections yet (the `storeBuilder` switch is off there),
 * so this is expected to write nothing. Run after 039, before `storeBuilder`
 * is turned on in production.
 *
 * NOT RUN IN PRODUCTION YET. Needs the owner's go-ahead, like 034, 038 and 039.
 */

export const name = '040-store-collection-handles';

export async function up({ logger }) {
  const { default: StoreCollection } = await import('../src/models/StoreCollection.js');
  const { handleFromTitle, uniqueHandle } =
    await import('../src/services/storeCollectionHandles.js');

  const missing = await StoreCollection.find({ handle: { $not: { $type: 'string' } } })
    .select('_id seller title')
    .sort({ _id: 1 })
    .lean();

  const takenBySeller = new Map();
  let written = 0;
  for (const collection of missing) {
    const key = String(collection.seller);
    if (!takenBySeller.has(key)) {
      const rows = await StoreCollection.find({
        seller: collection.seller,
        handle: { $type: 'string' },
      })
        .select('handle')
        .lean();
      takenBySeller.set(key, new Set(rows.map((row) => row.handle)));
    }
    const taken = takenBySeller.get(key);
    const handle = uniqueHandle(handleFromTitle(collection.title), taken);
    const result = await StoreCollection.updateOne(
      { _id: collection._id, handle: { $not: { $type: 'string' } } },
      { $set: { handle } },
    );
    if (result.modifiedCount === 1) {
      taken.add(handle);
      written += 1;
    }
  }
  logger.info('Collection handles backfilled', { found: missing.length, written });

  await StoreCollection.createIndexes();
  const built = await StoreCollection.collection.indexes();
  logger.info('Indexes ensured: StoreCollection', { names: built.map((index) => index.name) });
}
