/**
 * ==========================================================================
 *  023 — sponsored placement payments: one attempt per REAL gateway id
 * ==========================================================================
 *
 * `spacepayments` carried a unique SPARSE index on `providerPaymentId`
 * (`one_payment_per_provider_id`, built by 020). Sparse skips a document that
 * lacks the field; this field is always present and defaults to null, so every
 * attempt without a gateway id was indexed under null and a second one was a
 * duplicate key. One attempt the gateway could not be reached for was enough to
 * refuse every later attempt, by any seller.
 *
 * This replaces it with a unique PARTIAL index over non-empty string ids
 * (`one_payment_per_real_provider_id`). A real gateway id is still unique; an
 * attempt with no id no longer takes part.
 *
 * SAFE TO RUN AGAIN. The old index is dropped only if it is there, and the new
 * one is created only if it is not. No document is read, written or removed.
 *
 * CANNOT FAIL ON EXISTING DATA. The new index is narrower than the old: every
 * pair of rows it covers was already covered, and already unique.
 */
export const name = '023-space-payment-provider-id-index';

/** The index 020 built. Named here so this file keeps working if the model moves on. */
export const OLD_INDEX = 'one_payment_per_provider_id';
export const NEW_INDEX = 'one_payment_per_real_provider_id';

export async function up({ logger }) {
  const { default: SpacePayment } = await import('../src/models/SpacePayment.js');

  // A collection that does not exist yet has no indexes to drop.
  const before = await SpacePayment.collection.indexes().catch(() => []);

  if (before.some((index) => index.name === OLD_INDEX)) {
    await SpacePayment.collection.dropIndex(OLD_INDEX);
    logger.info('Index dropped: SpacePayment', { name: OLD_INDEX });
  }

  // Builds whatever the schema declares and the collection lacks — the new
  // partial index among them. An index that already exists is left alone.
  await SpacePayment.createIndexes();

  const built = await SpacePayment.collection.indexes();
  logger.info('Indexes ensured: SpacePayment', {
    count: built.length,
    names: built.map((index) => index.name),
  });
}
