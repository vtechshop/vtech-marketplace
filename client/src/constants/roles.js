/**
 * Mirror of `server/src/constants/roles.js` and the parts of
 * `server/src/constants/permissions.js` the UI needs.
 *
 * These values drive what is RENDERED. They are never the security boundary —
 * the server re-checks every permission on every request, because anything
 * shipped to a browser can be edited by whoever is holding it.
 *
 * When you change the backend role or permission list, change this file in the
 * same commit.
 */

export const ROLES = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  B2B_BUYER: 'B2B_BUYER',
  VENDOR: 'VENDOR',
  AFFILIATE: 'AFFILIATE',
  ADMIN: 'ADMIN',
});

/**
 * Roles a visitor may choose during signup. ADMIN is granted, never claimed.
 *
 * VENDOR is absent deliberately, and the server's list says the same: selling
 * is a SellerProfile and an administrator's approval, not a dropdown option.
 * The way in is "Sell" -> Become a seller, which creates the profile and grants
 * the role together. Offering it here produced accounts that held the role with
 * no profile behind it — a seller workspace that answered 403 on every page.
 */
export const SELF_ASSIGNABLE_ROLES = Object.freeze([
  ROLES.CUSTOMER,
  ROLES.B2B_BUYER,
]);

/**
 * What the signup form OFFERS as an account type.
 *
 * VENDOR appears here and deliberately NOT in `SELF_ASSIGNABLE_ROLES`, because
 * the two answer different questions. `SELF_ASSIGNABLE_ROLES` mirrors the server
 * enum that `POST /auth/register` validates against: sending VENDOR there is a
 * 422, and it must stay that way. An account holding the role with no
 * SellerProfile behind it is the defect `scripts/repair-legacy-vendor-roles.js`
 * exists to clean up.
 *
 * Choosing "Vendor" on the form therefore does not CLAIM the role. It registers
 * an ordinary customer account and then calls `POST /vendor/register` - the one
 * path that creates the profile and grants the role together, and the same two
 * steps `seed-demo.js` and the server test helpers already take. The account
 * keeps its buying permissions, which is the half the old flow lost.
 *
 * AFFILIATE IS THE SAME STORY, AND FOR THE SAME REASON.
 *
 * It used to sit in `SELF_ASSIGNABLE_ROLES`, so the form claimed it directly
 * and produced an account holding the affiliate permissions with no
 * AffiliateProfile behind them - and, worse, with no PENDING status for an
 * administrator to review. The programme's admission control WAS that status.
 *
 * Affiliate is offered here, and ONLY here (the Create Account page is the one
 * place to apply). Choosing it sends `POST /auth/register` with an
 * `affiliateApplication`: a customer account and a PENDING application, made
 * together, with NO affiliate role — that comes with an administrator's
 * approval. Whether applications are being accepted is a Super Admin switch
 * read at run time (`GET /auth/registration-options`); while it is off the
 * option stays visible and says registration is unavailable.
 *
 * See `pages/Register.jsx`.
 */
export const REGISTRATION_ACCOUNT_TYPES = Object.freeze([
  ...SELF_ASSIGNABLE_ROLES,
  ROLES.VENDOR,
  ROLES.AFFILIATE,
]);

export const ROLE_LABELS = Object.freeze({
  [ROLES.CUSTOMER]: 'Customer',
  [ROLES.B2B_BUYER]: 'Business buyer',
  [ROLES.VENDOR]: 'Vendor',
  [ROLES.AFFILIATE]: 'Affiliate',
  [ROLES.ADMIN]: 'Administrator',
});

export const ROLE_DESCRIPTIONS = Object.freeze({
  [ROLES.CUSTOMER]: 'Shop and track your orders.',
  [ROLES.B2B_BUYER]: 'Buy at wholesale terms and request quotes.',
  [ROLES.VENDOR]: 'Sell to both retail and business buyers.',
  [ROLES.AFFILIATE]: 'Promote listings and earn commission.',
  [ROLES.ADMIN]: 'Operate and moderate the platform.',
});

export const PERMISSIONS = Object.freeze({
  PROFILE_READ: 'profile:read',
  PROFILE_UPDATE: 'profile:update',
  MEDIA_UPLOAD: 'media:upload',
  CATALOG_READ: 'catalog:read',
  CATALOG_MANAGE: 'catalog:manage',
  ORDER_READ_OWN: 'order:read:own',
  ORDER_MANAGE: 'order:manage',
  INVENTORY_READ: 'inventory:read',
  INVENTORY_MANAGE: 'inventory:manage',
  // Seeing the wholesale marketplace. Held by every authenticated account;
  // acting on what is there still needs B2B_QUOTE_REQUEST below.
  B2B_CATALOG_READ: 'b2b:catalog:read',
  B2B_QUOTE_REQUEST: 'b2b:quote:request',
  B2B_ORDER_PLACE: 'b2b:order:place',
  // Phase 3. Your own wholesale history (held by customers too, so a buyer
  // under review or revoked keeps it). Starting anything new needs the above.
  B2B_HISTORY_READ_OWN: 'b2b:history:read:own',
  // Phase 3. Review business buyer applications (admin).
  B2B_BUYER_VERIFY: 'b2b:buyer:verify',
  B2B_RFQ_READ: 'b2b:rfq:read',
  B2B_RFQ_RESPOND: 'b2b:rfq:respond',
  B2B_NEGOTIATION_MANAGE: 'b2b:negotiation:manage',
  CHAT_READ: 'chat:read',
  CHAT_SEND: 'chat:send',
  B2B_QUOTE_MANAGE: 'b2b:quote:manage',
  AFFILIATE_DASHBOARD_READ: 'affiliate:dashboard:read',
  AFFILIATE_PROFILE_MANAGE: 'affiliate:profile:manage',
  AFFILIATE_MANAGE: 'affiliate:manage',
  COMMISSION_READ_OWN: 'commission:read:own',
  SPONSORSHIP_MANAGE: 'sponsorship:manage',
  SPONSORSHIP_MODERATE: 'sponsorship:moderate',
  SELLER_PROFILE_MANAGE: 'seller:profile:manage',
  SELLER_VERIFICATION_SUBMIT: 'seller:verification:submit',
  SELLER_CHANNEL_MANAGE: 'seller:channel:manage',
  SELLER_DOCUMENT_MANAGE: 'seller:document:manage',
  SELLER_APPROVE: 'seller:approve',
  SELLER_SUSPEND: 'seller:suspend',
  ADMIN_PANEL_ACCESS: 'admin:panel:access',
  USER_READ_ANY: 'user:read:any',
  USER_MANAGE: 'user:manage',
  ROLE_MANAGE: 'role:manage',
  PLATFORM_SETTINGS_MANAGE: 'platform:settings:manage',
  /** Record a cash-on-delivery order's cash as collected. Sellers (own orders) and admins. */
  PAYMENT_COD_COLLECT: 'payment:cod:collect',
  /** Retail returns and replacement requests on the seller's own orders. */
  RETURN_MANAGE: 'return:manage',

  /* Phase J — the Super Admin console.
   *
   * READ and WRITE are separate here exactly as they are on the server, and
   * the strings are copied from `server/src/constants/permissions.js` verbatim.
   * A client gate that names a permission the API does not check is a gate that
   * hides a button while leaving the endpoint open, which is worse than no gate
   * at all — it makes the hole invisible in the UI. */
  SELLER_READ_ANY: 'seller:read:any',
  PRODUCT_READ_ANY: 'product:read:any',
  PRODUCT_APPROVE: 'product:approve',
  // Taking ONE listing down and putting it back — not the seller's account.
  PRODUCT_SUSPEND: 'product:suspend',
  CATEGORY_MANAGE: 'category:manage',
  // The Home banners — the storefront's own promotional artwork.
  CONTENT_MANAGE: 'content:manage',
  ORDER_READ_ANY: 'order:read:any',
  PAYMENT_READ_ANY: 'payment:read:any',
  PAYMENT_REFUND: 'payment:refund',
  B2B_READ_ANY: 'b2b:read:any',
  DISPUTE_MANAGE: 'dispute:manage',
  AFFILIATE_READ_ANY: 'affiliate:read:any',
  COMMISSION_MANAGE: 'commission:manage',
  AUDIT_LOG_READ: 'audit:log:read',

  /* Phase K — settlement and payout. Copied verbatim from the server matrix;
   * a client gate naming a permission the API does not check would hide a
   * button while leaving the endpoint open. */
  SETTLEMENT_READ_OWN: 'settlement:read:own',
  SETTLEMENT_READ_ANY: 'settlement:read:any',
  PAYOUT_READ_OWN: 'payout:read:own',
  PAYOUT_READ_ANY: 'payout:read:any',
  PAYOUT_REQUEST_OWN: 'payout:request:own',
  PAYOUT_MANAGE: 'payout:manage',
  RECONCILIATION_MANAGE: 'reconciliation:manage',

  /* Phase L — notifications. Reading your OWN needs no permission; these guard
   * the operational surface over everybody else's. */
  NOTIFICATION_READ_ANY: 'notification:read:any',
  NOTIFICATION_MANAGE: 'notification:manage',
  NOTIFICATION_TEMPLATE_MANAGE: 'notification:template:manage',
  PLATFORM_SETTINGS_READ: 'platform:settings:read',
  /** SaaS S2. Turn platform features on and off (Admin -> Platform -> Feature controls). */
  PLATFORM_FEATURES_MANAGE: 'platform:features:manage',
  /** SaaS S3. A seller's own store settings (behind the `stores` feature switch). */
  STORE_READ_OWN: 'store:read:own',
  STORE_MANAGE: 'store:manage',
  /** SaaS S4a. Open the store to shoppers, or pause it. */
  STORE_PUBLISH: 'store:publish',
  // SaaS S5. Administrators: every store, suspend, address requests.
  STORE_READ_ANY: 'store:read:any',
  STORE_MODERATE: 'store:moderate',
  STORE_SLUG_APPROVE: 'store:slug:approve',
});

/** Where each role lands after signing in. */
export const ROLE_HOME_ROUTE = Object.freeze({
  [ROLES.CUSTOMER]: '/dashboard',
  [ROLES.B2B_BUYER]: '/dashboard',
  [ROLES.VENDOR]: '/dashboard',
  [ROLES.AFFILIATE]: '/dashboard',
  [ROLES.ADMIN]: '/dashboard',
});
