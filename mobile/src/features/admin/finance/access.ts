import { useAuth } from '../../../auth/AuthProvider';

/**
 * ==========================================================================
 *  WHAT THE SIGNED-IN ACCOUNT MAY SEE — finance, affiliates, advertising and
 *  notification operations.
 * ==========================================================================
 *
 * The same question the website's `RoleRoute` and `hasPermission` ask, of the
 * same list: `user.permissions`, which the server works out from the account's
 * roles and sends with the session.
 *
 * THIS IS A COURTESY, NOT A CONTROL. It decides whether a screen is drawn or
 * the "Access denied" page is, and whether a button is offered. Every endpoint
 * behind these screens re-authorises the request itself — `authorize(...)` in
 * `server/src/modules/admin/admin.routes.js` — whatever this file returned.
 *
 * The strings mirror `client/src/constants/roles.js`. When a permission is
 * renamed on the server, it is renamed here in the same change.
 */
export const ADMIN_PERMISSIONS = Object.freeze({
  ADMIN_PANEL_ACCESS: 'admin:panel:access',

  PAYMENT_READ_ANY: 'payment:read:any',
  PAYMENT_REFUND: 'payment:refund',

  SETTLEMENT_READ_ANY: 'settlement:read:any',
  PAYOUT_READ_ANY: 'payout:read:any',
  PAYOUT_MANAGE: 'payout:manage',
  RECONCILIATION_MANAGE: 'reconciliation:manage',

  AFFILIATE_READ_ANY: 'affiliate:read:any',
  AFFILIATE_MANAGE: 'affiliate:manage',
  COMMISSION_MANAGE: 'commission:manage',

  SPONSORSHIP_MODERATE: 'sponsorship:moderate',

  NOTIFICATION_READ_ANY: 'notification:read:any',
  NOTIFICATION_MANAGE: 'notification:manage',
  NOTIFICATION_TEMPLATE_MANAGE: 'notification:template:manage',
} as const);

/**
 * Does the account hold EVERY one of these?
 *
 * "Every", as the website's `hasPermission` and the server's `authorize` both
 * mean it. An account with no permissions list at all holds none.
 */
export function useCan(...wanted: string[]): boolean {
  const { user } = useAuth();
  const held = user?.permissions ?? [];
  return wanted.every((permission) => held.includes(permission));
}
