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

/* ========================================================================== *
 * WHICH WORKSPACES AN ACCOUNT IS OFFERED
 * ========================================================================== */

/**
 * The refusals, in the server's words (`server/src/constants/roles.js`
 * ACCOUNT_TYPE_MESSAGES), plus the notice a legacy Vendor + Affiliate account
 * sees in place of the affiliate screens. `__tests__/workspaceAccessParity.test.ts`
 * holds them to the website's.
 */
export const WORKSPACE_GUARD_MESSAGES = Object.freeze({
  AFFILIATE_CANNOT_SELL: "This is an affiliate account. An affiliate account can't also register as a seller.",
  SELLER_CANNOT_AFFILIATE: "This is a seller account. A seller account can't also become an affiliate.",
  ROLE_CONFLICT:
    'This account is both a seller and an affiliate. An administrator will review it and keep one. Your affiliate commission history and any unpaid earnings are kept.',
});

export type WorkspaceGuardKey = keyof typeof WORKSPACE_GUARD_MESSAGES;

/**
 * The affiliate statuses the server refuses a seller registration for
 * (seller.service `AFFILIATE_BLOCKING_STATUSES`). A REJECTED or CLOSED
 * application does not block selling there, so it does not block it here.
 */
export const AFFILIATE_BLOCKING_STATUSES: readonly string[] = Object.freeze(['PENDING', 'ACTIVE', 'SUSPENDED']);

const SETTLEMENT_READ_OWN = 'settlement:read:own';
const B2B_QUOTE_REQUEST = 'b2b:quote:request';

type WorkspaceUser = (NonNullable<AccountLike> & { permissions?: string[] | null }) | null | undefined;

export type WorkspaceAccess = {
  accountType: AccountType;
  roleConflict: boolean;
  seller: boolean;
  sellerEarnings: boolean;
  affiliate: boolean;
  procurement: boolean;
  /** The affiliate application's status, for a plain status row in the account area. */
  affiliateApplication: string | null;
  /** The seller screens show AFFILIATE_CANNOT_SELL instead. */
  sellerBlocked: boolean;
  /** Which notice the affiliate screens show instead, if any. */
  affiliateBlocked: 'SELLER_CANNOT_AFFILIATE' | 'ROLE_CONFLICT' | null;
};

const permissionsOf = (user: WorkspaceUser): string[] =>
  Array.isArray(user?.permissions) ? user.permissions : [];

/** `GET /affiliate/me`'s record, a bare status, or nothing → the status or null. */
function affiliateStatusOf(affiliateRecord: { status?: string | null } | string | null | undefined): string | null {
  if (typeof affiliateRecord === 'string') return affiliateRecord || null;
  return affiliateRecord?.status ?? null;
}

/**
 * The ONE rule for which workspaces an account is offered, and which seller or
 * affiliate screens it is turned away from — the website's `workspaceAccess`
 * (`client/src/lib/accountType.js`), line for line. Pure: the caller supplies
 * the user, whether `GET /vendor/me` says a SellerProfile exists (any status),
 * and `GET /affiliate/me`'s record (or its status, or null).
 *
 * By account type (`accountTypeOf`):
 *   ADMIN      unchanged: the Console, plus whatever the checks below always gave it
 *   VENDOR     Seller, Earnings (when a seller with the permission), Procurement
 *              only with B2B_QUOTE_REQUEST. Never Affiliate — also not with an
 *              old affiliate application, and not for a legacy Vendor +
 *              Affiliate account, which an administrator resolves.
 *   AFFILIATE  Affiliate. Never Seller, never seller Earnings.
 *   B2B_BUYER  Procurement only.
 *   CUSTOMER   shopping only. An affiliate applicant's application appears as a
 *              status row in the account area, never as a workspace.
 *
 * This decides what is DRAWN and which screen is shown in place of another. It
 * grants nothing and protects no data: the server authorises every request.
 */
export function workspaceAccess(
  user: WorkspaceUser,
  {
    isSeller = false,
    affiliateRecord = null,
  }: { isSeller?: boolean; affiliateRecord?: { status?: string | null } | string | null } = {},
): WorkspaceAccess {
  const accountType = accountTypeOf(user);
  const roleConflict = hasRoleConflict(user);
  const roles = rolesOf(user);
  const permissions = permissionsOf(user);
  const holds = (permission: string) => permissions.includes(permission);
  const affiliateStatus = affiliateStatusOf(affiliateRecord);
  const seller = Boolean(isSeller);

  const access: WorkspaceAccess = {
    accountType,
    roleConflict,
    seller: false,
    sellerEarnings: false,
    affiliate: false,
    procurement: holds(B2B_QUOTE_REQUEST),
    affiliateApplication: null,
    sellerBlocked: false,
    affiliateBlocked: null,
  };

  switch (accountType) {
    case 'ADMIN':
      // Unchanged: an administrator was always offered these on these checks.
      access.seller = true;
      access.sellerEarnings = seller && holds(SETTLEMENT_READ_OWN);
      access.affiliate = roles.includes('AFFILIATE') || Boolean(affiliateStatus);
      break;
    case 'VENDOR':
      access.seller = true;
      access.sellerEarnings = seller && holds(SETTLEMENT_READ_OWN);
      access.affiliateBlocked = roleConflict ? 'ROLE_CONFLICT' : 'SELLER_CANNOT_AFFILIATE';
      break;
    case 'AFFILIATE':
      access.affiliate = true;
      access.sellerBlocked = true;
      break;
    default:
      // CUSTOMER and B2B_BUYER: shopping (and Procurement on its permission).
      if (seller) {
        // A seller profile with no VENDOR role behind it: the vendor track.
        access.seller = accountType === 'CUSTOMER';
        access.affiliateBlocked = 'SELLER_CANNOT_AFFILIATE';
      } else if (affiliateStatus) {
        access.affiliateApplication = affiliateStatus;
        access.sellerBlocked = AFFILIATE_BLOCKING_STATUSES.includes(affiliateStatus);
      }
  }

  return access;
}
