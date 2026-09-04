/**
 * Phase A4, Person 1 — retail orders.
 *
 * `orderNumber` is unique because it is the reference a customer quotes to
 * support and a vendor quotes back; two orders sharing one would make every
 * such conversation ambiguous.
 *
 * The `sellers` index is built now even though no vendor endpoint exists yet.
 * It is the index Person 2's fulfilment queue will run on, and adding it here
 * costs nothing while the collection is empty — building it later, against a
 * live orders collection, is a foreground operation on the busiest table in the
 * system.
 */

export const name = '004-order-indexes';

export async function up({ logger }) {
  const { default: Order } = await import('../src/models/Order.js');

  const dropped = await Order.syncIndexes();
  const built = await Order.collection.indexes();

  logger.info('Indexes synced: Order', {
    dropped: Array.isArray(dropped) ? dropped.length : 0,
    names: built.map((index) => index.name),
  });
}
