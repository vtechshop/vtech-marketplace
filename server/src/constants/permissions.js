import { ROLES } from './roles.js';

/**
 * Permission catalogue + role -> permission matrix.
 *
 * Routes are guarded by PERMISSION, never by a hardcoded role name:
 *
 *     router.post('/', authenticate, authorize(PERMISSIONS.CATALOG_MANAGE), handler)
 *
 * Why this indirection matters: when a new role appears (say WHOLESALER) or a
 * capability moves between roles, you edit the matrix below and nothing else.
 * With role checks scattered across controllers, the same change is a
 * repo-wide grep that is easy to get half-right.
 *
 * These are DECLARATIONS of capability, not implementations. The endpoints
 * they will guard are built module by module later.
 */

export const PERMISSIONS = Object.freeze({
  // Own account
  PROFILE_READ: 'profile:read',
  PROFILE_UPDATE: 'profile:update',

  // Address book (§ customer addresses). Self-service: every authenticated
  // account may keep its own delivery addresses, scoped by ownership.
  ADDRESS_READ: 'address:read',
  ADDRESS_MANAGE: 'address:manage',

  // Shopping session (§ cart, wishlist). Self-service, ownership-scoped.
  CART_MANAGE: 'cart:manage',
  WISHLIST_MANAGE: 'wishlist:manage',

  // Media
  MEDIA_UPLOAD: 'media:upload',

  // Catalog
  CATALOG_READ: 'catalog:read',
  CATALOG_MANAGE: 'catalog:manage',
  /**
   * Add ONE new category, and nothing else.
   *
   * DELIBERATELY NOT `CATEGORY_MANAGE`. That permission curates the tree —
   * rename, re-parent, deactivate — and moving a category rewrites every
   * descendant's materialised path. Handing that to every seller would let
   * any one of them restructure the whole catalogue.
   *
   * This one is create-only, and the route behind it accepts a NAME and
   * nothing else: no parent, no position, no tax rate. A seller filing a
   * product under a category that does not exist yet should not have to wait
   * for an administrator, but that is the entire need and this is the
   * entire capability.
   *
   * Named `category:create` rather than `category:suggest` because nothing
   * is suggested: there is no review queue and the category is live the
   * moment it is made. A permission name should not imply a workflow the
   * system does not have.
   */
  CATEGORY_CREATE: 'category:create',

  // Orders
  ORDER_READ_OWN: 'order:read:own',
  ORDER_MANAGE: 'order:manage',

  // Seller account (§3, §51, §52, §56)
  SELLER_PROFILE_MANAGE: 'seller:profile:manage',
  SELLER_VERIFICATION_SUBMIT: 'seller:verification:submit',
  SELLER_CHANNEL_MANAGE: 'seller:channel:manage',
  SELLER_TEAM_MANAGE: 'seller:team:manage',
  SELLER_DOCUMENT_MANAGE: 'seller:document:manage',

  // Inventory (§43)
  INVENTORY_READ: 'inventory:read',
  INVENTORY_MANAGE: 'inventory:manage',

  // B2B buyer side
  /**
   * SEEING the wholesale marketplace, as distinct from doing business in it.
   *
   * Held by every authenticated account (BASE_PERMISSIONS). The wholesale
   * catalogue is a shop window: a retail customer weighing up a bulk purchase,
   * a seller checking how rivals price a line, an affiliate deciding what to
   * promote all have a reason to look, and none of them can act on what they
   * see without `B2B_QUOTE_REQUEST` below.
   *
   * It is deliberately NOT public. Wholesale tier pricing and payment terms
   * are commercial information, and an anonymous scraper is not an audience.
   */
  B2B_CATALOG_READ: 'b2b:catalog:read',
  B2B_QUOTE_REQUEST: 'b2b:quote:request',
  B2B_ORDER_PLACE: 'b2b:order:place',
  /**
   * Phase 3. Read your OWN wholesale history — RFQs, quotations, conversations,
   * orders, shipments, disputes — and act on orders you already have.
   *
   * Held by CUSTOMER as well as B2B_BUYER, because a business buyer moved to
   * verification (migration 031) or revoked keeps the CUSTOMER role and must
   * still see what they bought and track it. Ownership is enforced by every
   * query (`buyer: userId`), so for somebody who never bought wholesale it
   * reads empty lists. Starting anything NEW stays on B2B_QUOTE_REQUEST,
   * B2B_ORDER_PLACE and CHAT_SEND.
   */
  B2B_HISTORY_READ_OWN: 'b2b:history:read:own',

  // B2B seller side (§37-§42)
  B2B_QUOTE_MANAGE: 'b2b:quote:manage',
  B2B_RFQ_READ: 'b2b:rfq:read',
  B2B_RFQ_RESPOND: 'b2b:rfq:respond',
  B2B_NEGOTIATION_MANAGE: 'b2b:negotiation:manage',
  B2B_PO_MANAGE: 'b2b:po:manage',
  B2B_ORDER_MANAGE: 'b2b:order:manage',
  B2B_DISPUTE_RESPOND: 'b2b:dispute:respond',

  // B2B chat (§20-§36)
  CHAT_READ: 'chat:read',
  CHAT_SEND: 'chat:send',
  CHAT_ATTACHMENT_UPLOAD: 'chat:attachment:upload',
  CHAT_MODERATE: 'chat:moderate',

  // Money (§44, §45) - sellers READ their own money, never mutate it
  PAYMENT_READ_OWN: 'payment:read:own',
  // A buyer may start and cancel their OWN payment attempt. Nothing here lets
  // anyone declare a payment successful - only a verified provider response
  // does that, server-side (§68 payment rules, Phase E).
  PAYMENT_INITIATE: 'payment:initiate',
  // Issuing money back is an administrative act, never a seller or buyer one.
  PAYMENT_REFUND: 'payment:refund',
  PAYOUT_READ_OWN: 'payout:read:own',
  COMMISSION_READ_OWN: 'commission:read:own',
  SETTLEMENT_READ_OWN: 'settlement:read:own',
  COMMISSION_MANAGE: 'commission:manage',
  PAYOUT_MANAGE: 'payout:manage',

  // Fulfilment (§46, §47)
  SHIPMENT_MANAGE: 'shipment:manage',
  RETURN_MANAGE: 'return:manage',

  // Engagement (§49, §53, §55)
  LEAD_MANAGE: 'lead:manage',
  ANALYTICS_READ_OWN: 'analytics:read:own',

  // Affiliate (Phase H)
  AFFILIATE_DASHBOARD_READ: 'affiliate:dashboard:read',
  /** Managing one's OWN affiliate account: referral link, profile settings. */
  AFFILIATE_PROFILE_MANAGE: 'affiliate:profile:manage',
  /** Approving, suspending and closing affiliate accounts. Administrative. */
  AFFILIATE_MANAGE: 'affiliate:manage',

  // Sponsored ads (bought by vendors, moderated by admins)
  SPONSORSHIP_MANAGE: 'sponsorship:manage',
  SPONSORSHIP_MODERATE: 'sponsorship:moderate',

  // Administration
  ADMIN_PANEL_ACCESS: 'admin:panel:access',
  USER_READ_ANY: 'user:read:any',
  USER_MANAGE: 'user:manage',
  ROLE_MANAGE: 'role:manage',
  PLATFORM_SETTINGS_MANAGE: 'platform:settings:manage',

  // Admin moderation of sellers and catalog (§4, §57)
  SELLER_APPROVE: 'seller:approve',
  SELLER_SUSPEND: 'seller:suspend',
  PRODUCT_APPROVE: 'product:approve',
  PRODUCT_SUSPEND: 'product:suspend',
  AUDIT_LOG_READ: 'audit:log:read',

  /* ---------------------------------------------------------------------- *
   * Phase J — the Super Admin control plane.
   *
   * READ and WRITE are separate capabilities throughout, and that separation
   * is the point. A support agent who needs to look at an order to answer a
   * question is not someone who should be able to refund it; an analyst
   * reading the campaign queue is not a moderator. The existing write
   * permissions (SELLER_APPROVE, PRODUCT_APPROVE, PAYMENT_REFUND,
   * AFFILIATE_MANAGE, SPONSORSHIP_MODERATE, INVENTORY_MANAGE, ORDER_MANAGE)
   * are REUSED unchanged — only the missing reads and the two genuinely new
   * capabilities are added here.
   *
   * ADMIN resolves to every permission dynamically, so adding a key here
   * grants it to administrators without touching the matrix. That is also why
   * each one must be guarded on its own route rather than on
   * ADMIN_PANEL_ACCESS alone: the gate is what makes least privilege possible
   * the day a narrower admin role is introduced.
   * ---------------------------------------------------------------------- */

  /** Read any seller, including unapproved ones and their review history. */
  SELLER_READ_ANY: 'seller:read:any',
  /** Read any product regardless of status — drafts, rejected, suspended. */
  PRODUCT_READ_ANY: 'product:read:any',
  /**
   * Curate the category tree. Split out from PLATFORM_SETTINGS_MANAGE, which
   * previously guarded it: moving a category rewrites every descendant's
   * materialised path, and that is a catalogue operation, not a settings one.
   */
  CATEGORY_MANAGE: 'category:manage',
  /**
   * Curate the storefront's own content — the Home banners. Not
   * SPONSORSHIP_MODERATE (paid seller advertising) and not
   * PLATFORM_SETTINGS_MANAGE (how the platform behaves): what the marketplace
   * itself promotes is a decision of its own.
   */
  CONTENT_MANAGE: 'content:manage',
  /** Read any order, across every seller and both channels. */
  ORDER_READ_ANY: 'order:read:any',
  /** Read any payment and its event history. NOT the ability to refund. */
  PAYMENT_READ_ANY: 'payment:read:any',
  /** Read any RFQ, quotation or conversation metadata. */
  B2B_READ_ANY: 'b2b:read:any',
  /**
   * Decide a dispute. The single most consequential admin capability in the
   * platform: resolving in the buyer's favour moves money and stock.
   */
  DISPUTE_MANAGE: 'dispute:manage',
  /** Read any affiliate, their referrals and their commissions. */
  AFFILIATE_READ_ANY: 'affiliate:read:any',
  /** Read platform settings without being able to change them. */
  PLATFORM_SETTINGS_READ: 'platform:settings:read',
  /**
   * SaaS S2. Turn platform features on and off (`constants/featureSwitches.js`).
   * Its own permission rather than PLATFORM_SETTINGS_MANAGE: switching Sponsor
   * Ads off hides every paid placement at once, a decision of its own.
   */
  PLATFORM_FEATURES_MANAGE: 'platform:features:manage',

  /* SaaS S3. A seller's own store: read it, and change its draft settings. */
  STORE_READ_OWN: 'store:read:own',
  STORE_MANAGE: 'store:manage',
  /** SaaS S4a. Open the store to shoppers, or pause it. */
  STORE_PUBLISH: 'store:publish',
  /* SaaS S5. Administrators: see every store, suspend or unsuspend one, and
   * decide requests to change a live store's address. */
  STORE_READ_ANY: 'store:read:any',
  STORE_MODERATE: 'store:moderate',
  STORE_SLUG_APPROVE: 'store:slug:approve',

  /* ---------------------------------------------------------------------- *
   * Phase K — settlement and payout.
   *
   * The most consequential permissions in the platform: these move money OUT
   * of the business to a bank account. So they are split three ways rather
   * than two, because reading, requesting and executing are three different
   * jobs held by three different kinds of person:
   *
   *   *_READ_ANY      an analyst or support agent looking at a balance
   *   PAYOUT_REQUEST_OWN  a seller asking for their own money
   *   PAYOUT_MANAGE   an operator actually sending it
   *
   * Notice there is NO permission anywhere in this file that permits setting a
   * balance. None exists because no endpoint exists — a balance is the sum of
   * immutable ledger entries and the only way to change it is to record another
   * one. See docs/SETTLEMENT.md.
   * ---------------------------------------------------------------------- */

  /** A seller or affiliate asking for their OWN payable money. */
  PAYOUT_REQUEST_OWN: 'payout:request:own',
  /** Read any seller's or affiliate's settlement ledger and balance. */
  SETTLEMENT_READ_ANY: 'settlement:read:any',
  /** Read any payout, its provider references and its failure history. */
  PAYOUT_READ_ANY: 'payout:read:any',
  /**
   * Investigate and resolve reconciliation exceptions — payouts whose provider
   * state is unknown or disagrees with ours. Separate from PAYOUT_MANAGE
   * because deciding that an UNKNOWN payout really failed is a judgement call
   * with a double-payment on the other side of it.
   */
  RECONCILIATION_MANAGE: 'reconciliation:manage',

  /* ---------------------------------------------------------------------- *
   * Phase L — notifications.
   *
   * Reading your OWN notifications needs no permission at all: it is part of
   * having an account, like reading your own profile, and gating it would mean
   * a customer with an unusual role combination silently losing their inbox.
   * Ownership is enforced by the query, not by a grant.
   *
   * What IS gated is the operational surface — seeing everybody's deliveries,
   * retrying a failed one, and editing the templates that go out under the
   * platform's name.
   * ---------------------------------------------------------------------- */

  /** Read any user's notifications and delivery records. Support and debugging. */
  NOTIFICATION_READ_ANY: 'notification:read:any',
  /**
   * Retry a failed delivery, and cancel a pending one. Separate from reading,
   * because a retry sends a real email to a real person.
   */
  NOTIFICATION_MANAGE: 'notification:manage',
  /**
   * Publish notification templates.
   *
   * Its own permission, and the most consequential of the three: a template is
   * the text that goes out under the platform's sender identity to everybody
   * who triggers that event. It is separate from NOTIFICATION_MANAGE so that
   * "can retry a stuck email" and "can rewrite what every customer is told" are
   * not the same grant.
   */
  NOTIFICATION_TEMPLATE_MANAGE: 'notification:template:manage',
  /**
   * Record that the cash for a cash-on-delivery order was collected.
   *
   * The one way a COD payment becomes PAID. Held by sellers, who deliver
   * retail orders themselves and may record it only for their OWN orders (the
   * service scopes the order to the seller), and by administrators for any
   * order. Never by a buyer: nobody may declare their own cash received.
   */
  PAYMENT_COD_COLLECT: 'payment:cod:collect',

  /**
   * Phase 3. Review business buyer applications: open the documents, approve,
   * ask for changes, reject, revoke, block a re-application. Its own grant —
   * the reviewer sees PAN, GSTIN and identity documents.
   */
  B2B_BUYER_VERIFY: 'b2b:buyer:verify',
});

export const PERMISSION_VALUES = Object.freeze(Object.values(PERMISSIONS));

/** Held by every authenticated user regardless of role. */
const BASE_PERMISSIONS = [
  PERMISSIONS.PROFILE_READ,
  PERMISSIONS.PROFILE_UPDATE,
  PERMISSIONS.CATALOG_READ,
  PERMISSIONS.ADDRESS_READ,
  PERMISSIONS.ADDRESS_MANAGE,
  PERMISSIONS.CART_MANAGE,
  PERMISSIONS.WISHLIST_MANAGE,
  /**
   * Browsing wholesale is a base right, not a role's privilege.
   *
   * Putting it here rather than naming roles one by one is what makes the
   * requirement hold for a role that does not exist yet: any future
   * authenticated audience inherits BASE_PERMISSIONS and can therefore open
   * the B2B area, with no second place to remember to update.
   */
  PERMISSIONS.B2B_CATALOG_READ,
];

export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.CUSTOMER]: Object.freeze([
    ...BASE_PERMISSIONS,
    PERMISSIONS.ORDER_READ_OWN,
    PERMISSIONS.PAYMENT_READ_OWN,
    PERMISSIONS.PAYMENT_INITIATE,
    PERMISSIONS.B2B_HISTORY_READ_OWN,
  ]),

  [ROLES.B2B_BUYER]: Object.freeze([
    ...BASE_PERMISSIONS,
    PERMISSIONS.ORDER_READ_OWN,
    PERMISSIONS.PAYMENT_READ_OWN,
    PERMISSIONS.PAYMENT_INITIATE,
    PERMISSIONS.B2B_HISTORY_READ_OWN,
    PERMISSIONS.B2B_QUOTE_REQUEST,
    PERMISSIONS.B2B_ORDER_PLACE,
    // A business buyer is the other half of every conversation (§21).
    PERMISSIONS.CHAT_READ,
    PERMISSIONS.CHAT_SEND,
    PERMISSIONS.CHAT_ATTACHMENT_UPLOAD,
  ]),

  /**
   * The single seller role. One account sells retail and wholesale (§1, §68.1-4)
   * - the B2C/B2B distinction is a CHANNEL on the account and the listing, never
   * a second role and never a second login.
   *
   * These are the permissions of the account OWNER. Team members (§52) receive a
   * subset via SellerTeamMember, resolved server-side on top of this set - a
   * team member can never exceed what the owner holds.
   */
  [ROLES.VENDOR]: Object.freeze([
    ...BASE_PERMISSIONS,
    PERMISSIONS.MEDIA_UPLOAD,

    // Account
    PERMISSIONS.SELLER_PROFILE_MANAGE,
    PERMISSIONS.SELLER_VERIFICATION_SUBMIT,
    PERMISSIONS.SELLER_CHANNEL_MANAGE,
    PERMISSIONS.SELLER_TEAM_MANAGE,
    PERMISSIONS.SELLER_DOCUMENT_MANAGE,

    // SaaS S3. Their own store (behind the `stores` feature switch).
    PERMISSIONS.STORE_READ_OWN,
    PERMISSIONS.STORE_MANAGE,
    PERMISSIONS.STORE_PUBLISH,

    // Catalog + inventory
    PERMISSIONS.CATALOG_MANAGE,
    // Create-only. CATEGORY_MANAGE is NOT granted — see its own note.
    PERMISSIONS.CATEGORY_CREATE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_MANAGE,

    // Retail
    PERMISSIONS.ORDER_MANAGE,
    PERMISSIONS.RETURN_MANAGE,
    PERMISSIONS.PAYMENT_COD_COLLECT,

    // Wholesale
    PERMISSIONS.B2B_RFQ_READ,
    PERMISSIONS.B2B_RFQ_RESPOND,
    PERMISSIONS.B2B_QUOTE_MANAGE,
    PERMISSIONS.B2B_NEGOTIATION_MANAGE,
    PERMISSIONS.B2B_PO_MANAGE,
    PERMISSIONS.B2B_ORDER_MANAGE,
    PERMISSIONS.B2B_DISPUTE_RESPOND,

    // Chat
    PERMISSIONS.CHAT_READ,
    PERMISSIONS.CHAT_SEND,
    PERMISSIONS.CHAT_ATTACHMENT_UPLOAD,

    // Fulfilment
    PERMISSIONS.SHIPMENT_MANAGE,

    /**
     * Shopping. Customer shopping is a capability of every account; it must
     * not depend on a CUSTOMER role entry (docs/RBAC.md "One account type").
     * A seller buys retail like anybody else and reads their OWN orders —
     * every customer order route is scoped to `user: req.auth.userId`, so this
     * shows a seller nothing of anybody else's. PAYMENT_READ_OWN is already in
     * the money block below. No B2B buyer permission is added: buying
     * wholesale still needs B2B_BUYER and its approved application.
     */
    PERMISSIONS.ORDER_READ_OWN,
    PERMISSIONS.PAYMENT_INITIATE,

    // Money - READ ONLY. A seller can never mutate commission, settlement or
    // payout figures (§45, §68.26-32); those are computed server-side.
    PERMISSIONS.PAYMENT_READ_OWN,
    PERMISSIONS.PAYOUT_READ_OWN,
    PERMISSIONS.COMMISSION_READ_OWN,
    PERMISSIONS.SETTLEMENT_READ_OWN,
    /**
     * Phase K. ASKING for a payout is a write, so it is its own permission —
     * but note what it still is not: the seller names no amount, no
     * destination and no status. The server computes what is payable, reads
     * the verified destination it already holds, and decides. See K38.
     */
    PERMISSIONS.PAYOUT_REQUEST_OWN,

    // Engagement
    PERMISSIONS.LEAD_MANAGE,
    PERMISSIONS.ANALYTICS_READ_OWN,

    PERMISSIONS.SPONSORSHIP_MANAGE,
  ]),

  /**
   * The affiliate bundle. Note what is NOT here: no seller permission, no
   * admin permission, and no SPONSORSHIP_MANAGE. An affiliate promotes
   * listings; they do not sell, moderate or buy advertising, and a bundle that
   * quietly granted any of those would be the privilege escalation the tests
   * check for.
   *
   * COMMISSION_READ_OWN is the same permission the VENDOR bundle holds. Both
   * read their own money and neither can mutate it — the figures are computed
   * server-side from orders that already happened.
   */
  [ROLES.AFFILIATE]: Object.freeze([
    ...BASE_PERMISSIONS,
    PERMISSIONS.AFFILIATE_DASHBOARD_READ,
    PERMISSIONS.AFFILIATE_PROFILE_MANAGE,
    PERMISSIONS.COMMISSION_READ_OWN,
    /**
     * Phase K. The same two permissions the vendor bundle holds for the same
     * reason: read your own money, ask for your own money, mutate nothing.
     * Seller and affiliate balances remain entirely separate collections of
     * entries — this grant gives an affiliate no visibility of any seller.
     */
    PERMISSIONS.PAYOUT_READ_OWN,
    PERMISSIONS.PAYOUT_REQUEST_OWN,

    /**
     * Shopping. Customer shopping is a capability of every account; it must
     * not depend on a CUSTOMER role entry (docs/RBAC.md "One account type").
     * These are the buyer's own-order permissions only — scoped to the
     * caller's own orders and payments — and confer no seller, admin or B2B
     * buyer capability. Self-referral is still refused by the affiliate and
     * commission services, independently of these grants.
     */
    PERMISSIONS.ORDER_READ_OWN,
    PERMISSIONS.PAYMENT_INITIATE,
    PERMISSIONS.PAYMENT_READ_OWN,
  ]),

  // ADMIN is resolved dynamically so a newly added permission is never
  // accidentally withheld from administrators.
  [ROLES.ADMIN]: Object.freeze([...PERMISSION_VALUES]),
});

/**
 * Flatten a user's roles into the de-duplicated set of permissions they hold.
 */
export function resolvePermissions(roles = []) {
  const granted = new Set();
  for (const role of roles) {
    for (const permission of ROLE_PERMISSIONS[role] ?? []) {
      granted.add(permission);
    }
  }
  return [...granted];
}

export function hasPermission(roles, permission) {
  return roles.some((role) => (ROLE_PERMISSIONS[role] ?? []).includes(permission));
}

export function hasAnyPermission(roles, permissions) {
  return permissions.some((permission) => hasPermission(roles, permission));
}
