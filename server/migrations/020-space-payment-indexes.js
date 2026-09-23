/**
 * ==========================================================================
 *  020 — placement payments  (Step 4)
 * ==========================================================================
 *
 * One new collection, `spacepayments`: a vendor's attempts to pay for a
 * placement they won at auction. Nothing existing is altered — order payments
 * keep their own collection and their own indexes, and this money path does not
 * touch them.
 *
 * A SEPARATE MIGRATION FROM 019, DELIBERATELY. The runner records completion by
 * name, so extending an already-applied migration would silently skip these
 * indexes in any environment that had run it. A new file is always applied.
 *
 * WHY THIS IS NOT OPTIONAL
 * ------------------------
 * `autoIndex` is off in production, so a unique index that exists only in the
 * schema exists only in development. Two of the three below are correctness,
 * not speed:
 *
 *   { idempotencyKey } UNIQUE     'one_attempt_per_idempotency_key'
 *     The double-submit guard. Two tabs, or an impatient second click, must not
 *     open two gateway sessions for one booking — a vendor shown two ways to
 *     pay one bill is a vendor who may pay twice.
 *
 *   { providerPaymentId } UNIQUE, SPARSE  'one_payment_per_provider_id'
 *     How a webhook finds the attempt it is about. Unique, because two local
 *     rows claiming one gateway reference would make settlement ambiguous.
 *     SPARSE, because an attempt exists locally for a moment before the gateway
 *     has issued an id, and several such rows must not collide on null.
 *
 *   { booking, createdAt } · { seller, createdAt } · { status, createdAt }
 *     A booking's attempts, a seller's history, and the reconciliation and
 *     stale-attempt scans.
 *
 * BACKFILL
 * --------
 * None. The collection starts empty — no placement could have been paid for
 * before the code that takes payment existed — so no document can violate a new
 * unique constraint and the indexes are created directly.
 */

export const name = '020-space-payment-indexes';

export async function up({ logger }) {
  const { default: SpacePayment } = await import('../src/models/SpacePayment.js');

  await SpacePayment.createIndexes();

  const built = await SpacePayment.collection.indexes();
  logger.info('Indexes ensured: SpacePayment', {
    count: built.length,
    names: built.map((index) => index.name),
  });
}
