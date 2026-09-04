/**
 * Phase H — affiliate programme: AffiliateProfile, Referral, Commission.
 *
 * THREE UNIQUENESS RULES, EACH PREVENTING A SPECIFIC LOSS OF MONEY
 * ----------------------------------------------------------------
 *
 *   AffiliateProfile.user           unique
 *     One affiliate account per person. A second profile against the same user
 *     would mean two referral codes, two balances, and no way to say which is
 *     the real one. Same guarantee `SellerProfile.user` gives.
 *
 *   AffiliateProfile.referralCode   unique
 *     A code identifies exactly ONE affiliate. The service pre-checks before
 *     generating, but the pre-check is an optimisation — two concurrent
 *     registrations that happened to draw the same code would both pass it.
 *     The index is what actually decides, and it is why a collision costs a
 *     retry rather than somebody else's commissions.
 *
 *   Commission.order                unique
 *     THE idempotency guard for the whole phase. An order event delivered
 *     twice, a retried request, two instances processing the same webhook —
 *     none of them can produce a second commission. Unique on ORDER alone, not
 *     on { affiliate, order }: a compound key would let two affiliates both
 *     earn from one sale, which is precisely the failure "one order must not
 *     produce multiple commissions" describes.
 *
 *   one_active_referral_per_customer  unique { customer }, partial on ACTIVE
 *     This is what makes LAST VALID REFERRAL WINS a property of the data rather
 *     than a rule the service has to remember. Two concurrent clicks on two
 *     different affiliates' links cannot both end up active. Partial, because a
 *     customer legitimately accumulates superseded, expired and converted rows
 *     over time — those are the history, and a plain unique index would make
 *     the first referral the only one they could ever have.
 *
 * QUERY INDEXES
 * -------------
 * Built for queries that exist in the services, not speculatively:
 *
 *   AffiliateProfile { referralCode, status }  resolving a code to a live
 *                    affiliate — the hottest read in the phase
 *                    { status, createdAt }     the admin review queue
 *   Referral   { customer, status, expiresAt } the attribution lookup at order
 *              { affiliate, createdAt }        the affiliate's referral list
 *              { status, expiresAt }           the expiry sweep
 *   Commission { affiliate, status, createdAt } the dashboard's main query
 *              { status, approvedAt }           the PAYABLE promotion sweep
 *              { payout }                       Phase K settles by payout; the
 *                                               field exists now, so does the index
 *
 * No TTL anywhere. A referral is the evidence for a commission and a commission
 * is a financial record — expiring either would destroy the answer to "why was
 * I paid this?", which is the only question that ever gets asked about them.
 */

export const name = '011-affiliate-indexes';

export async function up({ logger }) {
  const { default: AffiliateProfile } = await import('../src/models/AffiliateProfile.js');
  const { default: Referral } = await import('../src/models/Referral.js');
  const { default: Commission } = await import('../src/models/Commission.js');

  for (const [label, Model] of [
    ['AffiliateProfile', AffiliateProfile],
    ['Referral', Referral],
    ['Commission', Commission],
  ]) {
    const dropped = await Model.syncIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes synced: ${label}`, {
      dropped: Array.isArray(dropped) ? dropped.length : 0,
      names: built.map((index) => index.name),
    });
  }
}
