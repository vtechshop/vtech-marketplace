/**
 * Retail replacement requests — the new collection's indexes.
 *
 * A new collection, so nothing existing is touched. `createIndexes` (not
 * `syncIndexes`) only ever adds the indexes the model declares and never drops
 * one, so running this cannot remove anything.
 *
 *   replacementrequests { order, item } unique      — ONE request per order line,
 *                                                     ever; the duplicate guard
 *                       { requestNumber } unique
 *                       { buyer, createdAt }         — the customer's list
 *                       { seller, status, createdAt } / { seller, createdAt }
 *                                                   — the seller desk
 *                       { status, createdAt } / { createdAt }
 *                                                   — the admin queue, and the
 *                                                     settlement sweep's lookup
 *                                                     of active requests
 *
 * Production builds indexes through migrations (`autoIndex` is off there), so
 * this must run before the feature is used: without the unique index a
 * double-submitted request could create two rows for one line.
 */

export const name = '032-replacement-request-indexes';

export async function up({ logger }) {
  const { default: ReplacementRequest } = await import('../src/models/ReplacementRequest.js');
  await ReplacementRequest.createIndexes();
  const built = await ReplacementRequest.collection.indexes();
  logger.info('Indexes ensured: ReplacementRequest', { names: built.map((index) => index.name) });
}
