/**
 * ==========================================================================
 *  021 — retire the pay-per-click sponsored-ads system
 * ==========================================================================
 *
 * The CPC/CPM product has been replaced by the fixed-placement monthly auction
 * (migrations 019 and 020). Its code is gone; this removes the two collections
 * it owned — `sponsoredcampaigns` and `adevents` — and the indexes migration
 * 012 created on them.
 *
 * IT REFUSES TO DROP A COLLECTION THAT HAS ANYTHING IN IT
 * -------------------------------------------------------
 * The development database this was written against holds zero documents in
 * both, and by construction nothing can write to them any more. But a migration
 * runs wherever it is deployed, and "I checked one environment" is not a reason
 * to delete data in another. So each collection is counted first and dropped
 * only if it is genuinely empty; anything else is left exactly as it is and
 * reported loudly.
 *
 * That makes the migration safe to run everywhere and idempotent: a second run
 * finds the collections already absent and does nothing.
 *
 * WHAT A NON-EMPTY COLLECTION WOULD MEAN
 * --------------------------------------
 * Real advertising history — campaigns somebody ran and events they were
 * charged for. Those are financial records, and whether they are archived,
 * exported or kept is a business decision, not a migration's. The log line
 * names the count so an operator can make it.
 *
 * NOT TOUCHED
 * -----------
 *   - `AUDIT_ACTIONS.CAMPAIGN_*` stays in the audit vocabulary. Historical
 *     audit rows may carry those values, and removing an enum member that
 *     existing documents hold is how a read starts failing years later. No new
 *     row can ever be written with one.
 *   - The `AD_CAMPAIGN_*` notification templates stay for the same reason:
 *     they are seeded rows, nothing emits them, and deleting seeded data to
 *     tidy a vocabulary is a worse trade than leaving it.
 */

export const name = '021-retire-cpc-sponsored-ads';

const RETIRED_COLLECTIONS = Object.freeze(['sponsoredcampaigns', 'adevents']);

export async function up({ db, logger }) {
  const present = new Set((await db.listCollections().toArray()).map((c) => c.name));

  for (const name of RETIRED_COLLECTIONS) {
    if (!present.has(name)) {
      logger.info(`Already retired: ${name}`, { dropped: false, reason: 'ABSENT' });
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    const count = await db.collection(name).countDocuments({});

    if (count > 0) {
      logger.warn(
        `Refusing to drop ${name}: it still holds ${count} document(s). ` +
          'The pay-per-click code is gone, so nothing can write to it — but ' +
          'deleting advertising history is a business decision, not a migration.',
        { dropped: false, count },
      );
      continue;
    }

    // eslint-disable-next-line no-await-in-loop
    await db.collection(name).drop();
    logger.info(`Dropped empty collection: ${name}`, { dropped: true, count: 0 });
  }
}
