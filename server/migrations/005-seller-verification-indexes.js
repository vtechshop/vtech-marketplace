/**
 * Phase B, Person 2 — vendor foundation.
 *
 * `one_verification_per_round` is unique on { seller, round }. A seller who
 * double-taps Submit, or whose request is retried by a flaky connection, would
 * otherwise open two review rounds for the same evidence and appear twice in
 * the admin queue.
 *
 * SellerDocument carries no unique index: the same document TYPE can legitimately
 * be uploaded more than once (a re-scan, a clearer photo, a renewed certificate),
 * and the review decision records which one it looked at.
 */

export const name = '005-seller-verification-indexes';

export async function up({ logger }) {
  const { default: SellerVerification } = await import('../src/models/SellerVerification.js');
  const { default: SellerDocument } = await import('../src/models/SellerDocument.js');

  for (const [label, Model] of [
    ['SellerVerification', SellerVerification],
    ['SellerDocument', SellerDocument],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
