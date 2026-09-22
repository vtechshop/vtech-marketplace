/**
 * Canonical role list for the whole platform.
 *
 * Mirrored in `client/src/constants/roles.js` — keep the two in sync.
 *
 * Design notes
 * ------------
 * - A user holds an ARRAY of roles, not a single role. One person can be a
 *   CUSTOMER and an AFFILIATE at the same time without a second account.
 * - There is exactly one seller role: VENDOR. Selling B2C vs B2B is a property
 *   of a listing/offer, not of the account, so no separate seller roles exist.
 * - "Sponsor" is not a role. Sponsored ads are a capability a VENDOR buys and
 *   an ADMIN moderates (see SPONSORSHIP_* permissions), so it needs no
 *   separate account type.
 */

export const ROLES = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  B2B_BUYER: 'B2B_BUYER',
  VENDOR: 'VENDOR',
  AFFILIATE: 'AFFILIATE',
  ADMIN: 'ADMIN',
});

export const ROLE_VALUES = Object.freeze(Object.values(ROLES));

/** The role a self-service signup receives when none is requested. */
export const DEFAULT_ROLE = ROLES.CUSTOMER;

/**
 * Roles a user may request during public self-service registration.
 * ADMIN is intentionally excluded — it is granted, never claimed.
 */
/**
 * Roles a visitor may claim at signup.
 *
 * VENDOR IS NOT ONE OF THEM, and that is the point.
 *
 * Selling is not a checkbox on a registration form: it is a SellerProfile, a
 * set of documents, and an administrator's decision. The role is granted by
 * `POST /vendor/register` (seller.service.js `$addToSet`), at the moment the
 * profile that gives it meaning is created.
 *
 * Letting it be self-assigned produced an account that held the role and none
 * of the substance — the token carried every seller permission, so the portal
 * offered a seller workspace, and every vendor endpoint answered 403 "This
 * account is not registered as a seller". The user was told they were a vendor
 * by one half of the system and that they were not by the other.
 *
 * AFFILIATE IS NOT ONE OF THEM EITHER, FOR EXACTLY THE SAME REASON.
 *
 * It was, and that was the same defect wearing different clothes. An affiliate
 * is an AffiliateProfile — a referral code, a commission rate, an attribution
 * window, and a status an administrator moves — and `POST /affiliate/register`
 * creates that profile and grants the role in one transaction, exactly as
 * `/vendor/register` does for sellers.
 *
 * Claiming it at signup skipped the profile and handed out the permissions
 * anyway: AFFILIATE_DASHBOARD_READ, AFFILIATE_PROFILE_MANAGE and
 * COMMISSION_READ_OWN, on an account with nothing behind them. Worse than the
 * vendor case, because it also skipped the REVIEW — the programme's whole
 * admission control is the PENDING status that `/affiliate/register` sets, and
 * a self-assigned affiliate never had a status to review.
 *
 * ADMIN is absent for the older reason: it is granted, never claimed.
 */
export const SELF_ASSIGNABLE_ROLES = Object.freeze([
  ROLES.CUSTOMER,
  ROLES.B2B_BUYER,
]);

export function isValidRole(role) {
  return ROLE_VALUES.includes(role);
}
