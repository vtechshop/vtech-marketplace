/**
 * Phase E, Person 2 — payments and gateway callbacks.
 *
 * Three uniqueness rules, all of them structural rather than advisory. Each one
 * exists because the alternative costs real money.
 *
 *   one_attempt_per_key        unique on { order, idempotencyKey }.
 *     A double-clicked "Pay now", or a mobile browser replaying the request on
 *     reconnect, resolves to ONE payment attempt. Without this the customer can
 *     be presented with two gateway sessions for one order and pay twice.
 *
 *   unique_provider_payment    unique on { provider, providerPaymentId },
 *     partial on providerPaymentId being a string.
 *     A gateway reference identifies exactly one payment record, so
 *     reconciliation cannot fork. Partial, because a payment exists locally for
 *     a moment before the gateway has issued its id, and a plain unique index
 *     would collide every one of those nulls with every other.
 *
 *   one_event_per_provider_event_id  unique on { provider, eventId }.
 *     THE replay guard. Every gateway retries webhooks - that is how
 *     at-least-once delivery works - so the same "payment succeeded" callback
 *     WILL arrive more than once, sometimes concurrently on two instances.
 *     Processing it twice would commit the same inventory reservation twice.
 *     A unique insert lets the database decide, once, which copy is the real
 *     one; an `if (alreadySeen)` check cannot, because both copies read
 *     "not seen" before either writes.
 *
 * No TTL anywhere. PaymentEvent rows are the audit trail of what the gateway
 * said and when, which is the first thing anyone asks for in a payment dispute;
 * expiring them would delete the evidence and, worse, retire the replay guard
 * so an old redelivery could be processed a second time.
 */

export const name = '008-payment-indexes';

export async function up({ logger }) {
  const { default: Payment } = await import('../src/models/Payment.js');
  const { default: PaymentEvent } = await import('../src/models/PaymentEvent.js');

  for (const [label, Model] of [
    ['Payment', Payment],
    ['PaymentEvent', PaymentEvent],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
