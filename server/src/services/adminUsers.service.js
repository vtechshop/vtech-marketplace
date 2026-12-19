import mongoose from 'mongoose';
import User from '../models/User.js';
import SellerProfile from '../models/SellerProfile.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import ApiError from '../utils/ApiError.js';
import escapeRegex from '../utils/escapeRegex.js';
import { ROLES, ROLE_VALUES } from '../constants/roles.js';
import { PERMISSIONS, resolvePermissions } from '../constants/permissions.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import businessBuyerAccess from './businessBuyerAccess.service.js';
import { revokeRefreshSessions } from '../modules/auth/auth.service.js';

/**
 * ==========================================================================
 *  ADMIN USER MANAGEMENT — the most dangerous surface in the platform.
 * ==========================================================================
 *
 * This is where an attacker who has compromised one administrator tries to
 * become permanent. Three rules exist to stop that, and each one is enforced
 * here rather than in a controller:
 *
 *   1. NO SELF-ACTION. An administrator cannot suspend themselves or change
 *      their own roles. Self-suspension is how somebody locks the platform out
 *      of its own console by accident; self-role-change is how they escalate.
 *
 *   2. THE LAST ADMINISTRATOR CANNOT BE REMOVED. Suspending or demoting the
 *      only remaining active admin leaves a platform nobody can administer,
 *      and no amount of care in a UI prevents somebody doing it at 3am.
 *
 *   3. ROLES ARE VALIDATED AGAINST A CLOSED SET, and changing them is its own
 *      permission (`ROLE_MANAGE`), separate from `USER_MANAGE`. Being able to
 *      suspend a spammer is not the same capability as being able to mint an
 *      administrator.
 *
 * WHAT IS NEVER RETURNED
 * ----------------------
 * `passwordHash` is `select: false` on the model, so it does not arrive in the
 * first place. The DTO below is built field by field regardless — an
 * allowlisted shape rather than a document with a few keys deleted, because
 * deletion is something you can forget and a whitelist is not.
 *
 * NO HARD DELETE
 * --------------
 * There is no `deleteUser`. A user with orders, disputes and audit history is
 * not something to remove; suspension is reversible, auditable, and keeps the
 * commercial record intact.
 */

/* ========================================================================== *
 * DTO
 * ========================================================================== */

/**
 * The administrative view of an account.
 *
 * Built explicitly. `permissions` is RESOLVED from roles rather than read from
 * a field, so what an administrator sees is what `authorize` will actually
 * enforce — a stored copy could drift from the matrix.
 */
export function toAdminUserJSON(user, { profiles } = {}) {
  return {
    id: user._id.toString(),
    firstName: user.firstName,
    lastName: user.lastName,
    fullName: `${user.firstName} ${user.lastName}`.trim(),
    email: user.email,
    phone: user.phone ?? null,
    roles: [...user.roles],
    permissions: resolvePermissions(user.roles),
    status: user.status,
    emailVerified: Boolean(user.emailVerifiedAt),
    lastLoginAt: user.lastLoginAt ?? null,
    avatar: user.avatar?.url ?? null,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    ...(profiles && {
      profiles: {
        sellerId: profiles.sellerId ?? null,
        sellerStatus: profiles.sellerStatus ?? null,
        affiliateId: profiles.affiliateId ?? null,
        affiliateStatus: profiles.affiliateStatus ?? null,
      },
    }),
  };
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/**
 * Search and list accounts.
 *
 * `search` is ESCAPED before it reaches a regex. An unescaped term lets a
 * caller send `.*` and scan the collection, or send a catastrophically
 * backtracking pattern — both are denial of service through a search box.
 */
export async function list({ page = 1, limit = 20, search, role, status } = {}) {
  const filter = {};

  if (status) filter.status = status;
  if (role && ROLE_VALUES.includes(role)) filter.roles = role;

  if (search && String(search).trim()) {
    const escaped = escapeRegex(String(search).trim());
    const pattern = new RegExp(escaped, 'i');
    filter.$or = [{ email: pattern }, { firstName: pattern }, { lastName: pattern }];
  }

  const [items, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/** One account, with the profiles hanging off it. */
export async function getById(userId) {
  if (!mongoose.isValidObjectId(userId)) throw ApiError.notFound('User not found');

  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound('User not found');

  const [seller, affiliate] = await Promise.all([
    SellerProfile.findOne({ user: user._id }).select('_id status'),
    AffiliateProfile.findOne({ user: user._id }).select('_id status'),
  ]);

  return {
    user,
    profiles: {
      sellerId: seller?._id?.toString() ?? null,
      sellerStatus: seller?.status ?? null,
      affiliateId: affiliate?._id?.toString() ?? null,
      affiliateStatus: affiliate?.status ?? null,
    },
  };
}

/* ========================================================================== *
 * Guards
 * ========================================================================== */

/**
 * How many administrators would still be able to sign in if this one went away?
 *
 * Counts ACTIVE admins other than the target. Used before both suspension and
 * demotion, because either one removes an administrator just as completely.
 */
async function otherActiveAdmins(excludingUserId) {
  return User.countDocuments({
    _id: { $ne: excludingUserId },
    roles: ROLES.ADMIN,
    status: 'ACTIVE',
  });
}

function assertNotSelf(targetId, actorId, action) {
  if (targetId.toString() === String(actorId)) {
    throw ApiError.badRequest(`You cannot ${action} your own account.`);
  }
}

/* ========================================================================== *
 * Mutations
 * ========================================================================== */

/**
 * Suspend an account.
 *
 * Bumps `tokenVersion`, which invalidates every access token already issued —
 * without it, a suspended user keeps working until their current token expires,
 * which is exactly the window that matters when you are suspending somebody for
 * abuse.
 *
 * Idempotent: an already-suspended account returns unchanged.
 */
export async function suspend(userId, { actorId, reason, req } = {}) {
  const { user } = await getById(userId);

  assertNotSelf(user._id, actorId, 'suspend');

  if (user.status === 'SUSPENDED') return user;

  if (user.roles.includes(ROLES.ADMIN) && (await otherActiveAdmins(user._id)) === 0) {
    throw ApiError.conflict(
      'This is the last active administrator. Promote another before suspending this one.',
    );
  }

  const before = { status: user.status };

  // Conditional, so two administrators suspending at once write once.
  const claim = await User.updateOne(
    { _id: user._id, status: { $ne: 'SUSPENDED' } },
    { $set: { status: 'SUSPENDED' }, $inc: { tokenVersion: 1 } },
  );

  const fresh = await User.findById(user._id);
  if (claim.matchedCount === 0) return fresh;

  // The version bump ends the access tokens; this ends the sessions behind
  // them, so a later reactivation does not bring the old ones back to life.
  await revokeRefreshSessions(user._id);

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.USER_SUSPENDED,
    resourceType: 'User',
    resourceId: fresh._id,
    message: reason ? `Suspended: ${reason}` : 'Account suspended',
    before,
    after: { status: 'SUSPENDED' },
  }).catch(() => {});

  return fresh;
}

/** Restore a suspended account. Idempotent. */
export async function reactivate(userId, { actorId, reason, req } = {}) {
  const { user } = await getById(userId);

  if (user.status === 'ACTIVE') return user;

  const before = { status: user.status };

  const claim = await User.updateOne(
    { _id: user._id, status: { $ne: 'ACTIVE' } },
    { $set: { status: 'ACTIVE' } },
  );

  const fresh = await User.findById(user._id);
  if (claim.matchedCount === 0) return fresh;

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.USER_REACTIVATED,
    resourceType: 'User',
    resourceId: fresh._id,
    message: reason ? `Reactivated: ${reason}` : 'Account reactivated',
    before,
    after: { status: 'ACTIVE' },
  }).catch(() => {});

  return fresh;
}

/**
 * Change an account's roles.
 *
 * GUARDED BY `ROLE_MANAGE`, not `USER_MANAGE` — see the header.
 *
 * The roles arrive as a whole set, validated against `ROLE_VALUES`. There is no
 * merge with what the request sent and no spread of a body: the caller names
 * the complete set, this function checks every member against a closed list,
 * and anything unrecognised is refused rather than stored.
 *
 * `tokenVersion` is bumped so the change takes effect on the user's very next
 * request rather than whenever their current token happens to expire. That
 * matters in both directions — a demotion that leaves elevated permissions live
 * for fifteen minutes is not a demotion.
 */
export async function setRoles(userId, roles, { actorId, req } = {}) {
  const { user } = await getById(userId);

  assertNotSelf(user._id, actorId, 'change the roles on');

  if (!Array.isArray(roles) || roles.length === 0) {
    throw ApiError.badRequest('An account needs at least one role.');
  }

  const invalid = roles.filter((role) => !ROLE_VALUES.includes(role));
  if (invalid.length > 0) {
    throw ApiError.badRequest(`Unknown role: ${invalid.join(', ')}`);
  }

  const next = [...new Set(roles)];

  // Phase 3: while business buyer verification is enforced — and, for an
  // account migration 031 moved to verification, already before that — the
  // role follows an APPROVED application. An administrator cannot hand it out
  // around the review (nor around the documents it checks).
  if (
    next.includes(ROLES.B2B_BUYER) &&
    !user.roles.includes(ROLES.B2B_BUYER) &&
    ((await businessBuyerAccess.isEnforced()) ||
      (await businessBuyerAccess.wasMovedToVerification(user._id))) &&
    !(await businessBuyerAccess.hasApprovedApplication(user._id))
  ) {
    throw ApiError.conflict(
      'Business buyer access comes with an approved application. Review it under Business buyers.',
    );
  }
  const losingAdmin = user.roles.includes(ROLES.ADMIN) && !next.includes(ROLES.ADMIN);

  if (losingAdmin && (await otherActiveAdmins(user._id)) === 0) {
    throw ApiError.conflict(
      'This is the last active administrator. Promote another before removing this role.',
    );
  }

  const before = { roles: [...user.roles] };

  await User.updateOne(
    { _id: user._id },
    { $set: { roles: next }, $inc: { tokenVersion: 1 } },
  );

  // A changed role ends the sessions issued under the old one. The version
  // bump alone did not: the client refreshed and carried on.
  await revokeRefreshSessions(user._id);

  const fresh = await User.findById(user._id);

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
    resourceType: 'User',
    resourceId: fresh._id,
    message: `Roles changed to ${next.join(', ')}`,
    before,
    after: { roles: next },
  }).catch(() => {});

  return fresh;
}

/**
 * Force every session for an account to end.
 *
 * A single `tokenVersion` bump. Useful when a credential is believed
 * compromised but the account itself is not being suspended — and it is the
 * whole of what an administrator can do to somebody's credentials here.
 *
 * THERE IS NO ADMIN PASSWORD RESET. Setting a password on somebody's behalf
 * means either transmitting it back through the console — where it lands in a
 * log, a screenshot or a support ticket — or storing it somewhere to hand over.
 * The existing account-recovery flow, which sends the user a link and never
 * shows anybody else the credential, is the right mechanism, and adding a
 * second one here would only weaken it.
 */
export async function revokeSessions(userId, { actorId, reason, req } = {}) {
  const { user } = await getById(userId);

  await User.updateOne({ _id: user._id }, { $inc: { tokenVersion: 1 } });

  // What the name promises. Without it the "revoked" client simply refreshed.
  await revokeRefreshSessions(user._id);

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
    resourceType: 'User',
    resourceId: user._id,
    message: reason ? `Sessions revoked: ${reason}` : 'All sessions revoked',
  }).catch(() => {});

  return User.findById(user._id);
}

export const adminUsersService = Object.freeze({
  toAdminUserJSON,
  list,
  getById,
  suspend,
  reactivate,
  setRoles,
  revokeSessions,
  ADMIN_ROLE: ROLES.ADMIN,
  ROLE_PERMISSION: PERMISSIONS.ROLE_MANAGE,
});

export default adminUsersService;
