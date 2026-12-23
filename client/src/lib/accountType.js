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

/* ========================================================================== *
 * WHICH WORKSPACES AN ACCOUNT IS OFFERED
 * ========================================================================== */

/**
 * The refusals, in the server's words (`server/src/constants/roles.js`
 * ACCOUNT_TYPE_MESSAGES), plus the notice a legacy Vendor + Affiliate account
 * sees in place of the affiliate pages. The app's copy must say the same.
 */
export const WORKSPACE_GUARD_MESSAGES = Object.freeze({
  AFFILIATE_CANNOT_SELL: "This is an affiliate account. An affiliate account can't also register as a seller.",
  SELLER_CANNOT_AFFILIATE: "This is a seller account. A seller account can't also become an affiliate.",
  ROLE_CONFLICT:
    'This account is both a seller and an affiliate. An administrator will review it and keep one. Your affiliate commission history and any unpaid earnings are kept.',
});

/**
 * The affiliate statuses the server refuses a seller registration for
 * (seller.service `AFFILIATE_BLOCKING_STATUSES`). A REJECTED or CLOSED
 * application does not block selling there, so it does not block it here.
 */
export const AFFILIATE_BLOCKING_STATUSES = Object.freeze(['PENDING', 'ACTIVE', 'SUSPENDED']);

const SETTLEMENT_READ_OWN = 'settlement:read:own';
const B2B_QUOTE_REQUEST = 'b2b:quote:request';

const permissionsOf = (user) => (Array.isArray(user?.permissions) ? user.permissions : []);

/** `GET /affiliate/me`'s record, a bare status, or nothing → the status or null. */
function affiliateStatusOf(affiliateRecord) {
  if (typeof affiliateRecord === 'string') return affiliateRecord || null;
  return affiliateRecord?.status ?? null;
}

/**
 * The ONE rule for which workspaces an account is offered, and which seller or
 * affiliate pages it is turned away from. Pure: the caller supplies
 *
 *   user             the signed-in user (roles, permissions, accountType, roleConflict)
 *   isSeller         `GET /vendor/me` says a SellerProfile exists, in any status
 *   affiliateRecord  `GET /affiliate/me`'s `affiliate` (or its status), null when none
 *
 * and gets back what to draw:
 *
 *   seller              the Seller workspace ("Sell" on the website, the seller card in the app)
 *   sellerEarnings      the seller's Earnings
 *   affiliate           the Affiliate workspace
 *   procurement         the B2B Procurement workspace
 *   affiliateApplication  the affiliate status, for a plain status row in the
 *                       account area (an applicant's own application), or null
 *   sellerBlocked       the seller pages show AFFILIATE_CANNOT_SELL instead
 *   affiliateBlocked    null, or which notice the affiliate pages show instead:
 *                       'SELLER_CANNOT_AFFILIATE' or 'ROLE_CONFLICT'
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
 * This decides what is DRAWN and which page is shown in place of another. It
 * grants nothing and protects no data: the server authorises every request.
 */
export function workspaceAccess(user, { isSeller = false, affiliateRecord = null } = {}) {
  const accountType = accountTypeOf(user);
  const roleConflict = hasRoleConflict(user);
  const roles = rolesOf(user);
  const permissions = permissionsOf(user);
  const holds = (permission) => permissions.includes(permission);
  const affiliateStatus = affiliateStatusOf(affiliateRecord);
  const seller = Boolean(isSeller);

  const access = {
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
