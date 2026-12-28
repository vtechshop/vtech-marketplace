import { useAuth } from '../../auth/AuthProvider';
import type { SessionUser } from '../../auth/session';

/**
 * ==========================================================================
 *  ADMIN PERMISSIONS — what the console OFFERS, never what it ALLOWS
 * ==========================================================================
 *
 * The website gates each console screen on the permission that screen's first
 * request needs (`client/src/app/router.jsx`, `RoleRoute`), reading the
 * permissions the server resolved from the account's roles at sign-in. This is
 * that same check for the phone: the same permission strings, the same
 * "holds every one named" rule as the web's `hasPermission`.
 *
 * A COURTESY, NOT A LOCK. `/api/v1/admin` re-authorises every request —
 * `ADMIN_PANEL_ACCESS` on the router and the specific permission on the route.
 * Nothing here can grant anything; it only spares somebody a screen that would
 * answer 403.
 *
 * There is no role check anywhere in this file, as there is none on the
 * server: the word ADMIN decides nothing, the permission list does.
 */

/** `client/src/constants/roles.js` `PERMISSIONS` — the ones the console's screens are gated on. */
export const PERMISSIONS = {
  ADMIN_PANEL_ACCESS: 'admin:panel:access',
  USER_READ_ANY: 'user:read:any',
  USER_MANAGE: 'user:manage',
  ROLE_MANAGE: 'role:manage',
  SELLER_READ_ANY: 'seller:read:any',
  SELLER_APPROVE: 'seller:approve',
  SELLER_SUSPEND: 'seller:suspend',
  PRODUCT_APPROVE: 'product:approve',
  PRODUCT_READ_ANY: 'product:read:any',
  /** Taking ONE listing down and putting it back — not the seller's account. */
  PRODUCT_SUSPEND: 'product:suspend',
  CATEGORY_MANAGE: 'category:manage',
  /** The Home banners — the storefront's own promotional artwork. */
  CONTENT_MANAGE: 'content:manage',
  INVENTORY_MANAGE: 'inventory:manage',
  ORDER_READ_ANY: 'order:read:any',
  PAYMENT_READ_ANY: 'payment:read:any',
  PAYMENT_REFUND: 'payment:refund',
  PAYMENT_COD_COLLECT: 'payment:cod:collect',
  B2B_READ_ANY: 'b2b:read:any',
  DISPUTE_MANAGE: 'dispute:manage',
  SPONSORSHIP_MODERATE: 'sponsorship:moderate',
  AFFILIATE_READ_ANY: 'affiliate:read:any',
  /** Phase 3. Review business buyer applications (PAN, GST, documents). */
  B2B_BUYER_VERIFY: 'b2b:buyer:verify',
  AUDIT_LOG_READ: 'audit:log:read',
  PLATFORM_SETTINGS_READ: 'platform:settings:read',
  PLATFORM_SETTINGS_MANAGE: 'platform:settings:manage',
  /** SaaS S2. Turn platform features on and off (Feature controls). */
  PLATFORM_FEATURES_MANAGE: 'platform:features:manage',
  /** SaaS S5. Every store, suspend, address requests. */
  STORE_READ_ANY: 'store:read:any',
  STORE_MODERATE: 'store:moderate',
  STORE_SLUG_APPROVE: 'store:slug:approve',
  SETTLEMENT_READ_ANY: 'settlement:read:any',
  PAYOUT_READ_ANY: 'payout:read:any',
  RECONCILIATION_MANAGE: 'reconciliation:manage',
  NOTIFICATION_READ_ANY: 'notification:read:any',
  NOTIFICATION_MANAGE: 'notification:manage',
  NOTIFICATION_TEMPLATE_MANAGE: 'notification:template:manage',
} as const;

/**
 * Does this account hold EVERY permission named?
 *
 * The web's `hasPermission(...wanted)`: every one, not any one. A signed-out
 * visitor, or a session that carries no permission list, holds none.
 */
export function can(
  user: Pick<SessionUser, 'permissions'> | null | undefined,
  ...permissions: string[]
): boolean {
  const held = user?.permissions ?? [];
  return permissions.every((permission) => held.includes(permission));
}

/** The same, for the signed-in account. */
export function useCan(permission: string): boolean {
  const { user } = useAuth();
  return can(user, permission);
}

/* ========================================================================== *
 * The console's screens — `components/layout/adminSections.js`
 * ========================================================================== */

export type AdminGroupKey = 'overview' | 'marketplace' | 'commerce' | 'money' | 'operations' | 'platform' | 'system';

/** The headings, in the order the website's console navigation shows them. */
export const ADMIN_GROUPS: { key: AdminGroupKey; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'marketplace', label: 'Marketplace' },
  { key: 'commerce', label: 'Commerce' },
  { key: 'money', label: 'Money' },
  { key: 'operations', label: 'Operations' },
  { key: 'platform', label: 'Platform' },
  { key: 'system', label: 'System' },
];

export interface AdminSection {
  /** The expo-router path, which is also the website's path. */
  to: string;
  label: string;
  group: AdminGroupKey;
  /** What the screen's first request requires, and so what offers the link. */
  permission: string;
  /**
   * A platform feature switch that must be on for the link to show (SaaS S5),
   * as on the website. The server refuses the screen's requests while it is off.
   */
  feature?: string;
}

/** Is this section offered: its permission, and its feature switch if it has one? */
export function sectionShown(
  user: Parameters<typeof can>[0],
  section: AdminSection,
  features: Record<string, boolean> | undefined,
): boolean {
  return can(user, section.permission) && (!section.feature || features?.[section.feature] === true);
}

/**
 * Every console screen with the permission its endpoints require.
 *
 * One list for the hub and for anything else that links into the console, so a
 * link is offered by exactly the gate the screen itself applies.
 */
export const ADMIN_SECTIONS: AdminSection[] = [
  { to: '/admin', label: 'Overview', group: 'overview', permission: PERMISSIONS.ADMIN_PANEL_ACCESS },
  { to: '/admin/users', label: 'Users', group: 'marketplace', permission: PERMISSIONS.USER_READ_ANY },
  { to: '/admin/sellers', label: 'Sellers', group: 'marketplace', permission: PERMISSIONS.SELLER_APPROVE },
  { to: '/admin/products', label: 'Products', group: 'marketplace', permission: PERMISSIONS.PRODUCT_APPROVE },
  { to: '/admin/listings', label: 'Listings', group: 'marketplace', permission: PERMISSIONS.PRODUCT_READ_ANY },
  { to: '/admin/categories', label: 'Categories', group: 'marketplace', permission: PERMISSIONS.CATEGORY_MANAGE },
  { to: '/admin/banners', label: 'Banners', group: 'marketplace', permission: PERMISSIONS.CONTENT_MANAGE },
  { to: '/admin/inventory', label: 'Inventory', group: 'marketplace', permission: PERMISSIONS.INVENTORY_MANAGE },
  { to: '/admin/orders', label: 'Orders', group: 'marketplace', permission: PERMISSIONS.ORDER_READ_ANY },
  // Retail replacement requests: read on ORDER_READ_ANY; changing one needs DISPUTE_MANAGE too.
  { to: '/admin/replacements', label: 'Replacements', group: 'marketplace', permission: PERMISSIONS.ORDER_READ_ANY },
  { to: '/admin/b2b', label: 'B2B', group: 'commerce', permission: PERMISSIONS.B2B_READ_ANY },
  { to: '/admin/disputes', label: 'Disputes', group: 'commerce', permission: PERMISSIONS.DISPUTE_MANAGE },
  { to: '/admin/ads', label: 'Ads', group: 'commerce', permission: PERMISSIONS.SPONSORSHIP_MODERATE },
  { to: '/admin/sponsored-spaces', label: 'Ad spaces', group: 'commerce', permission: PERMISSIONS.SPONSORSHIP_MODERATE },
  { to: '/admin/ad-auctions', label: 'Auctions', group: 'commerce', permission: PERMISSIONS.SPONSORSHIP_MODERATE },
  { to: '/admin/ad-content', label: 'Ad creative', group: 'commerce', permission: PERMISSIONS.SPONSORSHIP_MODERATE },
  { to: '/admin/business-buyers', label: 'Business buyers', group: 'commerce', permission: PERMISSIONS.B2B_BUYER_VERIFY },
  { to: '/admin/affiliates', label: 'Affiliates', group: 'commerce', permission: PERMISSIONS.AFFILIATE_READ_ANY },
  { to: '/admin/payments', label: 'Payments', group: 'money', permission: PERMISSIONS.PAYMENT_READ_ANY },
  { to: '/admin/settlements', label: 'Settlement', group: 'money', permission: PERMISSIONS.SETTLEMENT_READ_ANY },
  { to: '/admin/payouts', label: 'Payouts', group: 'money', permission: PERMISSIONS.PAYOUT_READ_ANY },
  { to: '/admin/reconciliation', label: 'Reconciliation', group: 'money', permission: PERMISSIONS.RECONCILIATION_MANAGE },
  { to: '/admin/notification-delivery', label: 'Delivery', group: 'operations', permission: PERMISSIONS.NOTIFICATION_READ_ANY },
  { to: '/admin/notification-templates', label: 'Templates', group: 'operations', permission: PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE },
  { to: '/admin/audit', label: 'Audit', group: 'operations', permission: PERMISSIONS.AUDIT_LOG_READ },
  // SaaS S2. Read on PLATFORM_SETTINGS_READ; changing a switch needs PLATFORM_FEATURES_MANAGE.
  // SaaS S5. Only while the platform's `stores` switch is on.
  { to: '/admin/stores', label: 'Stores', group: 'platform', permission: PERMISSIONS.STORE_READ_ANY, feature: 'stores' },
  { to: '/admin/features', label: 'Feature controls', group: 'platform', permission: PERMISSIONS.PLATFORM_SETTINGS_READ },
  { to: '/admin/settings', label: 'Settings', group: 'system', permission: PERMISSIONS.PLATFORM_SETTINGS_READ },
];

/** The permission a console route is offered under, or null for a path that is not a console screen. */
export function permissionFor(route: string): string | null {
  return ADMIN_SECTIONS.find((section) => section.to === route)?.permission ?? null;
}
