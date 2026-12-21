import mongoose from 'mongoose';
import User from '../models/User.js';
import SellerProfile from '../models/SellerProfile.js';
import AffiliateProfile from '../models/AffiliateProfile.js';
import Order from '../models/Order.js';
import Commission from '../models/Commission.js';
import Payout from '../models/Payout.js';
import SettlementLedgerEntry from '../models/SettlementLedgerEntry.js';
import ReplacementRequest from '../models/ReplacementRequest.js';
import ApiError from '../utils/ApiError.js';
import escapeRegex from '../utils/escapeRegex.js';
import {
  ROLES,
  ROLE_VALUES,
  ACCOUNT_TYPE_MESSAGES,
  accountTypeOf,
  hasRoleConflict,
} from '../constants/roles.js';
import {
  AFFILIATE_STATUS,
  COMMISSION_STATUS,
  LEDGER_STATE,
  ORDER_STATUS,
  PAYEE_TYPE,
  PAYOUT_STATUS,
  SELLER_STATUS,
} from '../constants/status.js';
import { PERMISSIONS, resolvePermissions } from '../constants/permissions.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import businessBuyerAccess from './businessBuyerAccess.service.js';
import { revokeRefreshSessions } from '../modules/auth/auth.service.js';
import affiliateService from './affiliate.service.js';
import sellerService from './seller.service.js';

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
    accountType: accountTypeOf(user.roles),
    roleConflict: hasRoleConflict(user.roles),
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
export async function list({ page = 1, limit = 20, search, role, status, roleConflict } = {}) {
  const filter = {};

  if (status) filter.status = status;
  if (role && ROLE_VALUES.includes(role)) filter.roles = role;

  // Legacy accounts holding both VENDOR and AFFILIATE — the queue an
  // administrator works through with `resolveAccountType`.
  if (roleConflict === true) {
    const required = [ROLES.VENDOR, ROLES.AFFILIATE];
    if (filter.roles && !required.includes(filter.roles)) required.push(filter.roles);
    filter.roles = { $all: required };
  }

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

  // One account type (docs/RBAC.md): VENDOR and AFFILIATE never together. An
  // account that already holds both is resolved with its own action, which
  // closes or suspends the profile behind the role it drops.
  if (hasRoleConflict(next)) {
    throw ApiError.validation(
      'An account cannot be both Vendor and Affiliate. To fix an account that already holds both, use "Resolve account type" and choose which one it keeps.',
      [
        {
          field: 'body.roles',
          message: 'VENDOR and AFFILIATE cannot be held together',
        },
      ],
    );
  }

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

/* ========================================================================== *
 * One account type — resolving a legacy VENDOR + AFFILIATE account
 * ========================================================================== */

/**
 * Order statuses in which a seller still owes the buyer something. Delivered,
 * cancelled, returned or refunded orders need nothing more from the shop; a
 * refund request or a dispute after delivery does, so those stay open.
 */
const SELLER_DONE_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.BUYER_CONFIRMED,
  ORDER_STATUS.COMPLETED,
  ORDER_STATUS.CANCELLED,
  ORDER_STATUS.RETURNED,
  ORDER_STATUS.REFUNDED,
]);

/** A payout that has been asked for and has not reached an end. */
const PAYOUT_IN_FLIGHT = Object.freeze([
  PAYOUT_STATUS.REQUESTED,
  PAYOUT_STATUS.PROCESSING,
  PAYOUT_STATUS.UNKNOWN,
]);

/** Earned (or being earned) affiliate commission not yet paid. */
const COMMISSION_UNPAID = Object.freeze([
  COMMISSION_STATUS.PENDING,
  COMMISSION_STATUS.APPROVED,
  COMMISSION_STATUS.PAYABLE,
]);

const AFFILIATE_OPEN = Object.freeze([
  AFFILIATE_STATUS.PENDING,
  AFFILIATE_STATUS.ACTIVE,
  AFFILIATE_STATUS.SUSPENDED,
]);

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Keep VENDOR: refuse while the affiliate side holds money not yet paid.
 *
 * A CLOSED affiliate can never be paid out — `payout.service` `assertPayable`
 * requires ACTIVE, and CLOSED is terminal — so closing an account with unpaid
 * commission would strand it. This does not change that rule; it waits for the
 * money to be paid first. Nothing is reversed, voided or recalculated here.
 */
async function assertAffiliateMoneySettled(affiliateId) {
  const [commissions, payouts] = await Promise.all([
    Commission.countDocuments({ affiliate: affiliateId, status: { $in: COMMISSION_UNPAID } }),
    Payout.countDocuments({
      payeeType: PAYEE_TYPE.AFFILIATE,
      affiliate: affiliateId,
      status: { $in: PAYOUT_IN_FLIGHT },
    }),
  ]);
  if (commissions === 0 && payouts === 0) return;

  const owed = [
    commissions && `${plural(commissions, 'commission')} not yet paid out`,
    payouts && `${plural(payouts, 'payout')} still in progress`,
  ]
    .filter(Boolean)
    .join(' and ');
  throw ApiError.conflict(
    `This affiliate account has ${owed}. Closing it would stop that money being paid, so pay it out first, then resolve the account.`,
  );
}

/**
 * Keep AFFILIATE: refuse while the shop still owes buyers an order or an
 * active replacement request, or holds earnings not yet paid out.
 *
 * Suspending a seller pauses its payouts (`assertPayable`, unless the
 * `suspendedSellerPayoutsAllowed` policy is on) and the account would also
 * lose the VENDOR role it collects them with. So the balance is paid out
 * first; the ledger itself is never touched here.
 */
async function assertShopCanClose(sellerId) {
  const open = { sellers: sellerId, status: { $nin: SELLER_DONE_ORDER_STATUSES } };
  const [retail, wholesale, replacements] = await Promise.all([
    Order.countDocuments({ ...open, channel: { $ne: 'B2B' } }),
    Order.countDocuments({ ...open, channel: 'B2B' }),
    // A delivered order can still owe the buyer a replacement.
    ReplacementRequest.countDocuments({
      seller: sellerId,
      status: { $in: ReplacementRequest.ACTIVE },
    }),
  ]);
  if (retail + wholesale + replacements > 0) {
    const parts = [
      retail && plural(retail, 'open retail order'),
      wholesale && plural(wholesale, 'open wholesale order'),
      replacements && plural(replacements, 'active replacement request'),
    ].filter(Boolean);
    const list =
      parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
    throw ApiError.conflict(
      `This seller has ${list}. They must be finished first (orders delivered or cancelled, replacement requests completed or rejected) before the seller account can be suspended.`,
    );
  }

  const [unpaid, payouts] = await Promise.all([
    SettlementLedgerEntry.countDocuments({
      seller: sellerId,
      payeeType: PAYEE_TYPE.SELLER,
      state: { $ne: LEDGER_STATE.PAID },
    }),
    Payout.countDocuments({
      payeeType: PAYEE_TYPE.SELLER,
      seller: sellerId,
      status: { $in: PAYOUT_IN_FLIGHT },
    }),
  ]);
  if (unpaid === 0 && payouts === 0) return;

  const owed = [
    unpaid && `${unpaid} ${unpaid === 1 ? 'earning entry' : 'earning entries'} not yet paid out`,
    payouts && `${plural(payouts, 'payout')} still in progress`,
  ]
    .filter(Boolean)
    .join(' and ');
  throw ApiError.conflict(
    `This seller has ${owed}. Suspending the shop would pause those payouts, so pay them out first, then resolve the account.`,
  );
}

/**
 * Resolve a legacy account that holds both VENDOR and AFFILIATE by choosing
 * the ONE account type it keeps (docs/RBAC.md "One account type").
 *
 *   keep VENDOR     the affiliate profile is CLOSED through the affiliate
 *                   state machine (`affiliateService.close`), then AFFILIATE
 *                   is pulled. Refused while commission is unpaid.
 *   keep AFFILIATE  an APPROVED shop is SUSPENDED through the seller state
 *                   machine (`sellerService.setSuspension`), then VENDOR is
 *                   pulled. Refused while the shop has open orders, active
 *                   replacement requests or unpaid earnings. A shop not yet approved, already suspended or
 *                   rejected is left in that status: it is not on sale, and
 *                   `seller.service` refuses to approve or reinstate it while
 *                   the account holds AFFILIATE.
 *
 * Nothing is deleted: profiles, orders, commissions, ledger entries and
 * payouts all stay. Like `setRoles`, `tokenVersion` is bumped and refresh
 * sessions are revoked so the change applies on the next request.
 *
 * Not one transaction: the two profile services each run their own, and
 * `setRoles` uses none either. Profile first, role second, so a failure part
 * way leaves the profile closed or suspended (both reversible or harmless to
 * repeat: closing a CLOSED profile and suspending a SUSPENDED one are no-ops)
 * and never a role without the profile change behind it. `authenticate`
 * re-reads roles on every request, so the role change applies at once even
 * before the token bump.
 */
export async function resolveAccountType(userId, { keep, reason, actorId, req } = {}) {
  const { user } = await getById(userId);

  assertNotSelf(user._id, actorId, 'change the account type of');

  if (keep !== ROLES.VENDOR && keep !== ROLES.AFFILIATE) {
    throw ApiError.validation('Choose the account type to keep', [
      { field: 'body.keep', message: 'Must be VENDOR or AFFILIATE' },
    ]);
  }

  if (!hasRoleConflict(user.roles)) {
    throw ApiError.conflict(ACCOUNT_TYPE_MESSAGES.NO_CONFLICT);
  }

  const note = `Account type resolved: keep ${keep}. ${reason}`;
  const drop = keep === ROLES.VENDOR ? ROLES.AFFILIATE : ROLES.VENDOR;

  if (keep === ROLES.VENDOR) {
    const affiliate = await AffiliateProfile.findOne({ user: user._id }).select('_id status');
    if (affiliate) {
      await assertAffiliateMoneySettled(affiliate._id);
      if (AFFILIATE_OPEN.includes(affiliate.status)) {
        await affiliateService.close(affiliate._id, { actorId, reason: note, req });
      }
    }
  } else {
    const seller = await SellerProfile.findOne({ user: user._id }).select('_id status');
    if (seller) {
      await assertShopCanClose(seller._id);
      if (seller.status === SELLER_STATUS.APPROVED) {
        await sellerService.setSuspension(seller._id, true, {
          reason: note,
          adminUserId: actorId,
          req,
        });
      }
    }
  }

  const before = { roles: [...user.roles] };

  // `affiliateService.close` has usually pulled AFFILIATE already; the pull
  // here makes sure of it either way, and the bump ends the old tokens. Only
  // while the account still holds the type being kept: if another
  // administrator resolved it the other way meanwhile, their change stands.
  const claim = await User.updateOne(
    { _id: user._id, roles: keep },
    { $pull: { roles: drop }, $inc: { tokenVersion: 1 } },
  );

  const fresh = await User.findById(user._id);

  if (claim.matchedCount === 0) return fresh;

  await revokeRefreshSessions(user._id);

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
    resourceType: 'User',
    resourceId: fresh._id,
    message: `Account type resolved: kept ${keep}, removed ${drop}. Reason: ${reason}`,
    before,
    after: { roles: [...fresh.roles], keep, reason },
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
  resolveAccountType,
  revokeSessions,
  ADMIN_ROLE: ROLES.ADMIN,
  ROLE_PERMISSION: PERMISSIONS.ROLE_MANAGE,
});

export default adminUsersService;
