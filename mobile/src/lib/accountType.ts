/**
 * ONE ACCOUNT, ONE ACCOUNT TYPE.
 *
 * The app's copy of `client/src/lib/accountType.js` (the website's) and of the
 * server's rule. `__tests__/accountType.test.ts` reads the website's file and
 * fails if the precedence or the labels drift.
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

export type AccountType = 'ADMIN' | 'VENDOR' | 'AFFILIATE' | 'B2B_BUYER' | 'CUSTOMER';

/** Highest first. */
export const ACCOUNT_TYPE_PRECEDENCE: readonly AccountType[] = Object.freeze([
  'ADMIN',
  'VENDOR',
  'AFFILIATE',
  'B2B_BUYER',
  'CUSTOMER',
] as AccountType[]);

export const ACCOUNT_TYPE_LABELS: Readonly<Record<AccountType, string>> = Object.freeze({
  ADMIN: 'Admin',
  VENDOR: 'Vendor',
  AFFILIATE: 'Affiliate',
  B2B_BUYER: 'Business buyer',
  CUSTOMER: 'Customer',
});

export const ROLE_CONFLICT_LABEL = 'Needs review: Vendor + Affiliate';

type AccountLike = {
  roles?: string[] | null;
  accountType?: string | null;
  roleConflict?: boolean | null;
} | null | undefined;

const rolesOf = (user: AccountLike): string[] => (Array.isArray(user?.roles) ? user.roles : []);

const isAccountType = (value: unknown): value is AccountType =>
  typeof value === 'string' && (ACCOUNT_TYPE_PRECEDENCE as readonly string[]).includes(value);

/** The one account type to show for this user. */
export function accountTypeOf(user: AccountLike): AccountType {
  if (isAccountType(user?.accountType)) return user.accountType;
  const roles = rolesOf(user);
  return ACCOUNT_TYPE_PRECEDENCE.find((type) => roles.includes(type)) ?? 'CUSTOMER';
}

/** Its label: "Vendor", "Business buyer"... */
export function accountTypeLabel(user: AccountLike): string {
  return ACCOUNT_TYPE_LABELS[accountTypeOf(user)];
}

/** A legacy account holding both VENDOR and AFFILIATE — an administrator decides which it keeps. */
export function hasRoleConflict(user: AccountLike): boolean {
  if (typeof user?.roleConflict === 'boolean') return user.roleConflict;
  const roles = rolesOf(user);
  return roles.includes('VENDOR') && roles.includes('AFFILIATE');
}
