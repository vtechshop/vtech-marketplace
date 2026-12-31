import { PERMISSIONS } from '@/constants/roles';

/**
 * The console's screens, each with the permission its endpoints require.
 *
 * Shared by the console navigation and the console home, so a link on either
 * is offered by exactly the same gate.
 *
 * GROUPS ARE PRESENTATION ONLY
 * ----------------------------
 * `group` files each screen under a heading in the console navigation, so
 * twenty links read as six areas. It gates nothing and changes no
 * destination; a group whose links are all hidden simply does not appear.
 *
 * `feature` (optional) names a platform feature switch that must be on for
 * the link to show (`usePlatformFeatures`). The server refuses the screen's
 * endpoints while it is off, whatever is shown.
 */

/** The headings, in the order the navigation shows them. */
export const ADMIN_GROUPS = [
  { key: 'overview', label: 'Overview' },
  { key: 'marketplace', label: 'Marketplace' },
  { key: 'commerce', label: 'Commerce' },
  { key: 'money', label: 'Money' },
  { key: 'operations', label: 'Operations' },
  // SaaS S2. Platform-wide controls; more screens join it in later slices.
  { key: 'platform', label: 'Platform' },
  { key: 'system', label: 'System' },
];
export const ADMIN_SECTIONS = [
  { to: '/admin/dashboard', label: 'Overview', group: 'overview', permission: PERMISSIONS.ADMIN_PANEL_ACCESS },
  { to: '/admin/users', label: 'Users', group: 'marketplace', permission: PERMISSIONS.USER_READ_ANY },
  { to: '/admin/sellers', label: 'Sellers', group: 'marketplace', permission: PERMISSIONS.SELLER_APPROVE },
  { to: '/admin/products', label: 'Products', group: 'marketplace', permission: PERMISSIONS.PRODUCT_APPROVE },
  // Every listing across sellers; one can be suspended or reinstated there.
  { to: '/admin/listings', label: 'Listings', group: 'marketplace', permission: PERMISSIONS.PRODUCT_READ_ANY },
  // The tree sellers file products in. Its own permission, as on the server.
  { to: '/admin/categories', label: 'Categories', group: 'marketplace', permission: PERMISSIONS.CATEGORY_MANAGE },
  // The artwork at the top of the retail Home, on the website and the app.
  { to: '/admin/banners', label: 'Banners', group: 'marketplace', permission: PERMISSIONS.CONTENT_MANAGE },
  { to: '/admin/inventory', label: 'Inventory', group: 'marketplace', permission: PERMISSIONS.INVENTORY_MANAGE },
  { to: '/admin/orders', label: 'Orders', group: 'marketplace', permission: PERMISSIONS.ORDER_READ_ANY },
  // Retail 7-day replacement requests: read on ORDER_READ_ANY, override on DISPUTE_MANAGE.
  {
    to: '/admin/replacements',
    label: 'Replacements',
    group: 'marketplace',
    permission: PERMISSIONS.ORDER_READ_ANY,
  },
  { to: '/admin/b2b', label: 'B2B', group: 'commerce', permission: PERMISSIONS.B2B_READ_ANY },
  { to: '/admin/disputes', label: 'Disputes', group: 'commerce', permission: PERMISSIONS.DISPUTE_MANAGE },
  { to: '/admin/ads', label: 'Ads', group: 'commerce', permission: PERMISSIONS.SPONSORSHIP_MODERATE },
  // The fixed-placement monthly auction system, beside campaign moderation
  // and on the same permission the server checks for all three.
  {
    to: '/admin/sponsored-spaces',
    label: 'Ad spaces',
    group: 'commerce',
    permission: PERMISSIONS.SPONSORSHIP_MODERATE,
  },
  {
    to: '/admin/ad-auctions',
    label: 'Auctions',
    group: 'commerce',
    permission: PERMISSIONS.SPONSORSHIP_MODERATE,
  },
  {
    to: '/admin/ad-content',
    label: 'Ad creative',
    group: 'commerce',
    permission: PERMISSIONS.SPONSORSHIP_MODERATE,
  },
  // Phase 3. Business buyer verification — PAN, GST and documents.
  {
    to: '/admin/business-buyers',
    label: 'Business buyers',
    group: 'commerce',
    permission: PERMISSIONS.B2B_BUYER_VERIFY,
  },
  {
    to: '/admin/affiliates',
    label: 'Affiliates',
    group: 'commerce',
    permission: PERMISSIONS.AFFILIATE_READ_ANY,
  },
  // Reading payments is one permission; refunding one is another, checked on the page and the server.
  { to: '/admin/payments', label: 'Payments', group: 'money', permission: PERMISSIONS.PAYMENT_READ_ANY },
  { to: '/admin/settlements', label: 'Settlement', group: 'money', permission: PERMISSIONS.SETTLEMENT_READ_ANY },
  { to: '/admin/payouts', label: 'Payouts', group: 'money', permission: PERMISSIONS.PAYOUT_READ_ANY },
  {
    to: '/admin/reconciliation',
    label: 'Reconciliation',
    group: 'money',
    permission: PERMISSIONS.RECONCILIATION_MANAGE,
  },
  {
    to: '/admin/notification-delivery',
    label: 'Delivery',
    group: 'operations',
    permission: PERMISSIONS.NOTIFICATION_READ_ANY,
  },
  {
    to: '/admin/notification-templates',
    label: 'Templates',
    group: 'operations',
    permission: PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE,
  },
  { to: '/admin/audit', label: 'Audit', group: 'operations', permission: PERMISSIONS.AUDIT_LOG_READ },
  // SaaS S5. Sellers' stores. Only while the platform's `stores` switch is on (`feature`).
  {
    to: '/admin/stores',
    label: 'Stores',
    group: 'platform',
    permission: PERMISSIONS.STORE_READ_ANY,
    feature: 'stores',
  },
  // SaaS S2. Read on PLATFORM_SETTINGS_READ; changing a switch needs PLATFORM_FEATURES_MANAGE.
  {
    to: '/admin/features',
    label: 'Feature controls',
    group: 'platform',
    permission: PERMISSIONS.PLATFORM_SETTINGS_READ,
  },
  // The annual vendor platform fee: settings, seller status, history, revenue.
  {
    to: '/admin/platform-fee',
    label: 'Platform fee',
    group: 'platform',
    permission: PERMISSIONS.PLATFORM_SETTINGS_READ,
  },
  { to: '/admin/settings', label: 'Settings', group: 'system', permission: PERMISSIONS.PLATFORM_SETTINGS_READ },
];

/**
 * One outline glyph per console screen (keyed by route), plus a few the
 * console home uses. Drawn as a single path on a 24px grid, like every other
 * icon in the app — there is no icon library.
 */
export const ADMIN_ICON_PATHS = {
  console: 'M4 5h16v10H4zM8 19h8M12 15v4',
  '/admin/dashboard': 'M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z',
  '/admin/users': 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M21 20a6 6 0 0 0-3.5-5.5',
  '/admin/sellers': 'M4 9h16l-1-4H5zM5 9v10h14V9M9 19v-5h6v5',
  '/admin/products': 'M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5 12 12l8-4.5M12 12v9',
  '/admin/categories': 'M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v4H4zM17 13v6M14 16h6',
  '/admin/banners': 'M3 6h18v12H3zM3 15l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  '/admin/payments': 'M3 6h18v12H3zM3 10h18M7 15h4',
  '/admin/platform-fee': 'M4 5h16v14H4zM4 9h16M8 13h3M8 16h6',
  '/admin/inventory': 'M3 9h18M3 15h18M8 4v16M16 4v16',
  '/admin/orders': 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  '/admin/replacements': 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
  '/admin/b2b': 'M4 20V9l8-5 8 5v11M9 20v-6h6v6M4 20h16',
  '/admin/disputes': 'M12 3 3 20h18zM12 10v4M12 17h.01',
  '/admin/ads': 'M4 10v4h3l6 4V6L7 10zM17 9a4 4 0 0 1 0 6',
  '/admin/affiliates': 'M3 11l4-4 5 3 5-3 4 4-9 8zM12 10v9',
  '/admin/business-buyers': 'M4 20V8l8-4 8 4v12M9 20v-6h6v6M4 20h16',
  '/admin/sponsored-spaces': 'M3 4h18v6H3zM3 14h8v6H3zM15 14h6v6h-6z',
  '/admin/ad-auctions': 'M14 4l6 6M11 7l6 6M4 20l8-8M9 5l10 10',
  '/admin/ad-content': 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9h.01',
  '/admin/settlements': 'M4 7h16v12H4zM4 11h16M8 15h3',
  '/admin/payouts': 'M12 3v12M7 10l5 5 5-5M5 21h14',
  '/admin/reconciliation': 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v4h-4M6 21v-4h4',
  '/admin/notification-delivery': 'M4 6h16v12H4zM4 7l8 6 8-6',
  '/admin/notification-templates': 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5',
  '/admin/audit': 'M9 4h6M9 4a2 2 0 0 0-2 2H5v15h14V6h-2a2 2 0 0 0-2-2M9 12l2 2 4-4',
  '/admin/stores': 'M4 9h16l-1-4H5zM5 9v10h14V9M10 19v-4h4v4',
  '/admin/features': 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  '/admin/settings': 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 12h2M18 12h2M12 4v2M12 18v2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M6.3 17.7l1.4-1.4M16.3 7.7l1.4-1.4',
  check: 'm5 12 4.5 4.5L19 7',
  chevron: 'm9 6 6 6-6 6',
  alert: 'M12 3 3 20h18zM12 10v4M12 17h.01',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  wallet: 'M4 7h16v12H4zM4 7l2-3h11l1 3M16 13h2',
  percent: 'M5 19 19 5M7 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  handshake: 'M3 11l4-4 5 3 5-3 4 4-9 8zM12 10v9',
};
