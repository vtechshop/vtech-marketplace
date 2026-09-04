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
export const SELF_ASSIGNABLE_ROLES = Object.freeze([
  ROLES.CUSTOMER,
  ROLES.B2B_BUYER,
  ROLES.VENDOR,
  ROLES.AFFILIATE,
]);

export function isValidRole(role) {
  return ROLE_VALUES.includes(role);
}
