/**
 * Phase K — settlement and payout.
 *
 * THREE UNIQUENESS RULES, AND THEY ARE THE WHOLE PHASE
 * ----------------------------------------------------
 *
 *   one_entry_per_reference       unique { referenceKey }   SettlementLedgerEntry
 *     THE settlement idempotency guard. Every ledger entry's key is derived
 *     from the event that produced it — `settlement:order:<id>:seller:<id>:earning`
 *     — so a replayed `order.delivered`, a retried sweep, or two instances
 *     handling the same event all compute the same string and the second insert
 *     is refused by the database rather than by an `if (!existing)` that both
 *     copies would pass.
 *
 *     The reversal key carries the order's CUMULATIVE refunded total, which is
 *     what makes partial refunds work: a repeat of the same refund collides,
 *     while a genuinely new partial refund has a new total and so a new key.
 *
 *   one_payout_per_idempotency_key
 *     unique { payeeType, seller, affiliate, idempotencyKey }   Payout
 *     A retried payout request returns the payout it already made instead of
 *     sending money twice. Scoped per payee rather than globally, so two
 *     sellers may each use the key "monthly-2026-09" without colliding, and
 *     `payeeType` is in the key so a seller and an affiliate behind the same
 *     user account cannot collide either.
 *
 *   one_balance_per_seller        unique { seller }        SellerBalance
 *     The cache is a materialised sum, and two rows for one seller would mean
 *     two different answers to "what am I owed" depending on which one a query
 *     happened to read.
 *
 *   one_profile_per_seller / one_profile_per_affiliate     PayoutProfile
 *     Partial unique indexes — partial because a profile carries exactly one of
 *     the two ids and indexing thousands of nulls as a unique value would
 *     refuse the second document outright.
 *
 * QUERY INDEXES
 * -------------
 * Built for queries that exist in the services, not speculatively:
 *
 *   SettlementLedgerEntry
 *     { seller, payeeType, state }     THE payout claim and the balance read.
 *                                      Two equalities narrow to a handful of
 *                                      rows before anything is summed.
 *     { seller, createdAt }            the seller's statement, newest first
 *     { state, releaseAt }             the sweep: HELD entries now due
 *     { order, type }                  reversal, and "what did this order settle to"
 *     { payeeType, type, createdAt }   platform fee revenue reporting
 *     { payout }                       "what did this payout actually cover"
 *
 *   Payout
 *     { seller, status, createdAt } / { affiliate, status, createdAt }
 *                                      the payee's own history
 *     { status, createdAt }            the admin queue and the exceptions list
 *     { provider, providerReference }  reconciliation lookup. PARTIAL, because
 *                                      most payouts have no reference until the
 *                                      rail accepts them and indexing nulls
 *                                      buys nothing.
 *
 *   SellerBalance
 *     { payable }                      "who is owed money", largest first
 *
 *   PayoutProfile
 *     { fingerprint }                  the fraud check: has this bank account
 *                                      been registered by somebody else?
 *                                      PARTIAL — only rows that have one.
 *
 * NO TTL ANYWHERE, ON ANY OF THESE COLLECTIONS.
 * ---------------------------------------------
 * This is financial history. Expiring a ledger entry would destroy the answer
 * to "why is my balance this figure", which is the only question anyone ever
 * asks about it — and it would retire the idempotency guard with it, so an old
 * event could be replayed and paid a second time. The models refuse deletes at
 * the schema level for the same reason; this is the storage-layer half of that
 * decision.
 */

export const name = '014-settlement-payout-indexes';

export async function up({ logger }) {
  const { default: SettlementLedgerEntry } = await import(
    '../src/models/SettlementLedgerEntry.js'
  );
  const { default: SellerBalance } = await import('../src/models/SellerBalance.js');
  const { default: Payout } = await import('../src/models/Payout.js');
  const { default: PayoutProfile } = await import('../src/models/PayoutProfile.js');

  for (const [label, Model] of [
    ['SettlementLedgerEntry', SettlementLedgerEntry],
    ['SellerBalance', SellerBalance],
    ['Payout', Payout],
    ['PayoutProfile', PayoutProfile],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }

  /**
   * Phase H put `Commission.payout` on the model in anticipation of this phase
   * and indexed it then. Re-syncing is a no-op that costs a round trip and
   * guarantees the index is actually present before the first affiliate payout
   * tries to claim against it.
   */
  const { default: Commission } = await import('../src/models/Commission.js');
  await Commission.syncIndexes();
  logger.info('Indexes verified: Commission (payout claim)');
}
