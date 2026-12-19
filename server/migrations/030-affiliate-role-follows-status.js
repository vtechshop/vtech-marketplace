/**
 * Affiliate role follows the application's status.
 *
 * Until now, applying to the affiliate programme added the AFFILIATE role at
 * once, so PENDING applicants (and REJECTED or CLOSED ones) still hold it. From
 * now on the role belongs only to ACTIVE and SUSPENDED affiliates (SUSPENDED
 * keeps it for read-only access to past earnings and payouts).
 *
 * What this changes:
 *   users.roles   AFFILIATE is removed from every user whose affiliate profile
 *                 is PENDING, REJECTED or CLOSED, and from any user holding the
 *                 role with no profile at all. An account left with no role
 *                 becomes a CUSTOMER account, so it can still sign in.
 *
 * What it never touches: affiliate profiles, referrals, commissions, payouts,
 * and the user's other roles. Nothing is deleted. Running it twice changes
 * nothing the second time (`$pull` of a role that is not there).
 */

export const name = '030-affiliate-role-follows-status';

const ROLE = 'AFFILIATE';
const ROLE_HOLDING = ['ACTIVE', 'SUSPENDED'];

export async function up({ logger }) {
  const { default: User } = await import('../src/models/User.js');
  const { default: AffiliateProfile } = await import('../src/models/AffiliateProfile.js');

  // Users who may keep the role.
  const keep = await AffiliateProfile.distinct('user', { status: { $in: ROLE_HOLDING } });

  const affected = await User.distinct('_id', { roles: ROLE, _id: { $nin: keep } });

  const result = await User.updateMany({ _id: { $in: affected } }, { $pull: { roles: ROLE } });

  // An account whose only role was AFFILIATE keeps a way to sign in and shop:
  // it becomes a customer account (every affiliate signs up as one now).
  const emptied = await User.updateMany(
    { _id: { $in: affected }, roles: { $size: 0 } },
    { $set: { roles: ['CUSTOMER'] } },
  );

  logger.info('Affiliate role removed where the application is not approved', {
    keptFor: keep.length,
    removedFrom: result.modifiedCount,
    becameCustomer: emptied.modifiedCount,
  });
}
