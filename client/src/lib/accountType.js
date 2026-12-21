/**
 * ONE ACCOUNT, ONE ACCOUNT TYPE.
 *
 * Mirror of the server's account-type rule, and of the app's
 * `mobile/src/lib/accountType.ts` (a parity test there reads this file).
 *
 * Every account shows ONE account type. Shopping is something every account
 * can do, not a badge, so a seller is "Vendor" and not "Customer, Vendor".
 * When an account holds several roles, the highest in the precedence below is
 * the one shown. VENDOR and AFFILIATE are mutually exclusive; an older account
 * holding both shows "Vendor" to its owner, and administrators see it flagged
 * for review (`hasRoleConflict`).
 *
 * The server sends `accountType` and `roleConflict` on the user. They are used
 * when present; a cached user or an older server only has `roles`, so the same
 * answer is worked out from those. This decides what is DRAWN, never what an
 * account may do — workspaces and links stay driven by permissions.
 */

/** Highest first. */
export const ACCOUNT_TYPE_PRECEDENCE = Object.freeze(['ADMIN', 'VENDOR', 'AFFILIATE', 'B2B_BUYER', 'CUSTOMER']);

export const ACCOUNT_TYPE_LABELS = Object.freeze({
  ADMIN: 'Admin',
  VENDOR: 'Vendor',
  AFFILIATE: 'Affiliate',
  B2B_BUYER: 'Business buyer',
  CUSTOMER: 'Customer',
});

export const ROLE_CONFLICT_LABEL = 'Needs review: Vendor + Affiliate';

const rolesOf = (user) => (Array.isArray(user?.roles) ? user.roles : []);

/** The one account type to show for this user. */
export function accountTypeOf(user) {
  if (ACCOUNT_TYPE_PRECEDENCE.includes(user?.accountType)) return user.accountType;
  const roles = rolesOf(user);
  return ACCOUNT_TYPE_PRECEDENCE.find((type) => roles.includes(type)) ?? 'CUSTOMER';
}

/** Its label: "Vendor", "Business buyer"... */
export function accountTypeLabel(user) {
  return ACCOUNT_TYPE_LABELS[accountTypeOf(user)];
}

/** A legacy account holding both VENDOR and AFFILIATE — an administrator decides which it keeps. */
export function hasRoleConflict(user) {
  if (typeof user?.roleConflict === 'boolean') return user.roleConflict;
  const roles = rolesOf(user);
  return roles.includes('VENDOR') && roles.includes('AFFILIATE');
}
