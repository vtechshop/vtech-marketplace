import mongoose from 'mongoose';

/**
 * Append-only audit trail (§36, §59).
 *
 * Every consequential action — a price change, a quote revision, a payout, an
 * admin moderation decision — lands here with who did it, to what, and the
 * before/after values. §68.45 requires it, and disputes (§48) are unarguable
 * without it.
 *
 * Append-only is enforced, not merely intended: the pre-hooks below reject any
 * update or delete. If a record is wrong, you append a correcting entry.
 *
 * NOT in Phase 0: wiring into feature endpoints. Phase 0 delivers the model and
 * the recording service; each module calls it as it is built.
 */

const { Schema } = mongoose;

/** Action vocabulary. Extend as modules land — never reuse a name loosely. */
export const AUDIT_ACTIONS = Object.freeze({
  // Session
  LOGIN: 'LOGIN',
  LOGOUT: 'LOGOUT',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  /**
   * Distinct from PASSWORD_CHANGED, which is an authenticated person rotating
   * their own password while holding the old one. These two are the
   * UNAUTHENTICATED path, and an investigation into a hijacked account needs to
   * tell them apart: "the password changed" and "somebody who could read this
   * inbox changed the password" are different events with different suspects.
   */
  PASSWORD_RESET_REQUESTED: 'PASSWORD_RESET_REQUESTED',
  PASSWORD_RESET_COMPLETED: 'PASSWORD_RESET_COMPLETED',

  // Customer account (Person 1)
  ADDRESS_CREATED: 'ADDRESS_CREATED',
  ADDRESS_UPDATED: 'ADDRESS_UPDATED',
  ADDRESS_DELETED: 'ADDRESS_DELETED',
  ADDRESS_DEFAULT_CHANGED: 'ADDRESS_DEFAULT_CHANGED',
  CART_ITEM_ADDED: 'CART_ITEM_ADDED',
  CART_ITEM_UPDATED: 'CART_ITEM_UPDATED',
  CART_ITEM_REMOVED: 'CART_ITEM_REMOVED',
  CART_CLEARED: 'CART_CLEARED',
  WISHLIST_ITEM_ADDED: 'WISHLIST_ITEM_ADDED',
  WISHLIST_ITEM_REMOVED: 'WISHLIST_ITEM_REMOVED',

  // Seller
  SELLER_REGISTERED: 'SELLER_REGISTERED',
  SELLER_UPDATED: 'SELLER_UPDATED',
  SELLER_VERIFICATION_SUBMITTED: 'SELLER_VERIFICATION_SUBMITTED',
  SELLER_APPROVED: 'SELLER_APPROVED',
  SELLER_REJECTED: 'SELLER_REJECTED',
  SELLER_CHANGES_REQUESTED: 'SELLER_CHANGES_REQUESTED',
  SELLER_SUSPENDED: 'SELLER_SUSPENDED',
  SELLER_CHANNEL_CHANGED: 'SELLER_CHANNEL_CHANGED',
  SELLER_BILLING_UPDATED: 'SELLER_BILLING_UPDATED',
  SELLER_BILLING_LOGO_CHANGED: 'SELLER_BILLING_LOGO_CHANGED',
  SELLER_BILLING_SIGNATURE_CHANGED: 'SELLER_BILLING_SIGNATURE_CHANGED',

  // Catalog
  PRODUCT_CREATED: 'PRODUCT_CREATED',
  PRODUCT_UPDATED: 'PRODUCT_UPDATED',
  PRODUCT_PRICE_UPDATED: 'PRODUCT_PRICE_UPDATED',
  PRODUCT_MOQ_UPDATED: 'PRODUCT_MOQ_UPDATED',
  PRODUCT_CHANNEL_CHANGED: 'PRODUCT_CHANNEL_CHANGED',
  PRODUCT_SUBMITTED: 'PRODUCT_SUBMITTED',
  PRODUCT_APPROVED: 'PRODUCT_APPROVED',
  PRODUCT_REJECTED: 'PRODUCT_REJECTED',
  PRODUCT_PUBLISHED: 'PRODUCT_PUBLISHED',
  PRODUCT_ARCHIVED: 'PRODUCT_ARCHIVED',
  // An administrator took ONE live listing down, and put it back. The seller's
  // account is not touched by either (that is SELLER_SUSPENDED).
  PRODUCT_SUSPENDED: 'PRODUCT_SUSPENDED',
  PRODUCT_REINSTATED: 'PRODUCT_REINSTATED',
  // A seller's request for a new category, and the administrator's answer.
  CATEGORY_REQUESTED: 'CATEGORY_REQUESTED',
  CATEGORY_APPROVED: 'CATEGORY_APPROVED',
  CATEGORY_REJECTED: 'CATEGORY_REJECTED',
  // Seller product AI review — advisory; none of these changes a product.
  PRODUCT_AI_REVIEW_QUEUED: 'PRODUCT_AI_REVIEW_QUEUED',
  PRODUCT_AI_REVIEW_COMPLETED: 'PRODUCT_AI_REVIEW_COMPLETED',
  PRODUCT_AI_REVIEW_FAILED: 'PRODUCT_AI_REVIEW_FAILED',
  // Phase 3.5: the server approved and published a product whose AI review
  // passed every gate. Written once, inside the approving transaction.
  PRODUCT_AI_AUTO_APPROVED: 'PRODUCT_AI_AUTO_APPROVED',
  // The admin switch for AI auto-approval was turned on or off.
  AI_AUTO_APPROVE_SETTING_CHANGED: 'AI_AUTO_APPROVE_SETTING_CHANGED',

  // Inventory
  STOCK_UPDATED: 'STOCK_UPDATED',
  STOCK_RESERVED: 'STOCK_RESERVED',
  STOCK_RELEASED: 'STOCK_RELEASED',

  // B2B
  RFQ_VIEWED: 'RFQ_VIEWED',
  RFQ_RESPONDED: 'RFQ_RESPONDED',
  QUOTE_CREATED: 'QUOTE_CREATED',
  QUOTE_UPDATED: 'QUOTE_UPDATED',
  QUOTE_SUBMITTED: 'QUOTE_SUBMITTED',
  QUOTE_REVISED: 'QUOTE_REVISED',
  QUOTE_WITHDRAWN: 'QUOTE_WITHDRAWN',
  NEGOTIATION_OFFER: 'NEGOTIATION_OFFER',
  NEGOTIATION_COUNTERED: 'NEGOTIATION_COUNTERED',
  // Added in Phase F. The QUOTE_* names above were already here from §67 and
  // are reused as-is; only the genuinely missing events are new.
  NEGOTIATION_FINALISED: 'NEGOTIATION_FINALISED',
  RFQ_CREATED: 'RFQ_CREATED',
  RFQ_SUBMITTED: 'RFQ_SUBMITTED',
  RFQ_WITHDRAWN: 'RFQ_WITHDRAWN',
  RFQ_REJECTED: 'RFQ_REJECTED',
  RFQ_CLARIFICATION_REQUESTED: 'RFQ_CLARIFICATION_REQUESTED',
  RFQ_CLARIFICATION_ANSWERED: 'RFQ_CLARIFICATION_ANSWERED',
  QUOTE_ACCEPTED: 'QUOTE_ACCEPTED',
  QUOTE_REJECTED: 'QUOTE_REJECTED',
  QUOTE_CONVERTED_TO_ORDER: 'QUOTE_CONVERTED_TO_ORDER',
  PO_CREATED: 'PO_CREATED',
  PO_ACCEPTED: 'PO_ACCEPTED',
  PO_REJECTED: 'PO_REJECTED',

  // Chat
  CONVERSATION_CREATED: 'CONVERSATION_CREATED',
  MESSAGE_SENT: 'MESSAGE_SENT',
  MESSAGE_READ: 'MESSAGE_READ',
  ATTACHMENT_UPLOADED: 'ATTACHMENT_UPLOADED',
  MESSAGE_REPORTED: 'MESSAGE_REPORTED',
  CONVERSATION_RESTRICTED: 'CONVERSATION_RESTRICTED',

  // Commerce
  ORDER_CREATED: 'ORDER_CREATED',
  ORDER_STATUS_CHANGED: 'ORDER_STATUS_CHANGED',
  PAYMENT_INITIATED: 'PAYMENT_INITIATED',
  PAYMENT_VERIFIED: 'PAYMENT_VERIFIED',
  PAYMENT_FAILED: 'PAYMENT_FAILED',
  REFUND_ISSUED: 'REFUND_ISSUED',
  /** The gateway refused a refund, or one it had accepted then failed. No money moved. */
  REFUND_FAILED: 'REFUND_FAILED',
  SHIPMENT_CREATED: 'SHIPMENT_CREATED',
  DISPUTE_OPENED: 'DISPUTE_OPENED',
  // Added in Phase G. ORDER_STATUS_CHANGED already covers every fulfilment
  // move, so no per-transition action was invented for those.
  SHIPMENT_DISPATCHED: 'SHIPMENT_DISPATCHED',
  DELIVERY_CONFIRMED: 'DELIVERY_CONFIRMED',
  REFUND_REQUESTED: 'REFUND_REQUESTED',
  DISPUTE_RESPONDED: 'DISPUTE_RESPONDED',
  DISPUTE_RESOLVED: 'DISPUTE_RESOLVED',
  // Retail replacement requests. The reason code and statuses only — never the
  // customer's description or a party's note.
  REPLACEMENT_REQUESTED: 'REPLACEMENT_REQUESTED',
  REPLACEMENT_STATUS_CHANGED: 'REPLACEMENT_STATUS_CHANGED',
  PAYOUT_ISSUED: 'PAYOUT_ISSUED',

  // Affiliate (Phase H). ORDER_STATUS_CHANGED already covers order moves, so
  // no per-transition action was invented for those.
  AFFILIATE_REGISTERED: 'AFFILIATE_REGISTERED',
  AFFILIATE_ACTIVATED: 'AFFILIATE_ACTIVATED',
  AFFILIATE_SUSPENDED: 'AFFILIATE_SUSPENDED',
  AFFILIATE_CLOSED: 'AFFILIATE_CLOSED',
  /** An application refused. Its own action: a rejection is not a suspension. */
  AFFILIATE_REJECTED: 'AFFILIATE_REJECTED',

  // Business buyer verification (Phase 3). Masked numbers only in metadata.
  BUYER_APPLICATION_CREATED: 'BUYER_APPLICATION_CREATED',
  BUYER_APPLICATION_UPDATED: 'BUYER_APPLICATION_UPDATED',
  BUYER_DOCUMENT_UPLOADED: 'BUYER_DOCUMENT_UPLOADED',
  BUYER_DOCUMENT_DELETED: 'BUYER_DOCUMENT_DELETED',
  BUYER_APPLICATION_SUBMITTED: 'BUYER_APPLICATION_SUBMITTED',
  BUYER_APPROVED: 'BUYER_APPROVED',
  BUYER_CHANGES_REQUESTED: 'BUYER_CHANGES_REQUESTED',
  BUYER_REJECTED: 'BUYER_REJECTED',
  BUYER_REVOKED: 'BUYER_REVOKED',
  BUYER_REAPPLY_BLOCKED: 'BUYER_REAPPLY_BLOCKED',
  /** The retention job removed a stored file. The record and its audit trail stay. */
  BUYER_DOCUMENT_PURGED: 'BUYER_DOCUMENT_PURGED',
  REFERRAL_ATTRIBUTED: 'REFERRAL_ATTRIBUTED',
  ORDER_ATTRIBUTED: 'ORDER_ATTRIBUTED',
  COMMISSION_CREATED: 'COMMISSION_CREATED',
  COMMISSION_APPROVED: 'COMMISSION_APPROVED',
  COMMISSION_PAYABLE: 'COMMISSION_PAYABLE',
  COMMISSION_REVERSED: 'COMMISSION_REVERSED',

  // Sponsored ads (Phase I)
  CAMPAIGN_CREATED: 'CAMPAIGN_CREATED',
  CAMPAIGN_SUBMITTED: 'CAMPAIGN_SUBMITTED',
  CAMPAIGN_APPROVED: 'CAMPAIGN_APPROVED',
  CAMPAIGN_REJECTED: 'CAMPAIGN_REJECTED',
  CAMPAIGN_PAUSED: 'CAMPAIGN_PAUSED',
  CAMPAIGN_RESUMED: 'CAMPAIGN_RESUMED',
  CAMPAIGN_ENDED: 'CAMPAIGN_ENDED',
  CAMPAIGN_BUDGET_EXHAUSTED: 'CAMPAIGN_BUDGET_EXHAUSTED',
  CAMPAIGN_CHARGED: 'CAMPAIGN_CHARGED',

  // Fixed-placement sponsored spaces — the advertising inventory itself.
  // Creating and retiring a space decides what the platform can sell, so it is
  // audited even though no money moves at this step.
  SPONSORED_SPACE_CREATED: 'SPONSORED_SPACE_CREATED',
  SPONSORED_SPACE_UPDATED: 'SPONSORED_SPACE_UPDATED',
  SPONSORED_SPACE_STATUS_CHANGED: 'SPONSORED_SPACE_STATUS_CHANGED',

  // The Home banners — what the marketplace itself shows every shopper first.
  STOREFRONT_BANNER_CREATED: 'STOREFRONT_BANNER_CREATED',
  STOREFRONT_BANNER_UPDATED: 'STOREFRONT_BANNER_UPDATED',
  STOREFRONT_BANNER_IMAGE_CHANGED: 'STOREFRONT_BANNER_IMAGE_CHANGED',
  STOREFRONT_BANNER_STATUS_CHANGED: 'STOREFRONT_BANNER_STATUS_CHANGED',
  STOREFRONT_BANNERS_REORDERED: 'STOREFRONT_BANNERS_REORDERED',
  STOREFRONT_BANNER_DELETED: 'STOREFRONT_BANNER_DELETED',
  SPACE_BID_PLACED: 'SPACE_BID_PLACED',
  SPACE_AUCTION_CLOSED: 'SPACE_AUCTION_CLOSED',
  SPACE_AUCTION_AWARDED: 'SPACE_AUCTION_AWARDED',
  SPACE_AUCTION_CANCELLED: 'SPACE_AUCTION_CANCELLED',
  SPACE_BOOKING_CREATED: 'SPACE_BOOKING_CREATED',
  SPACE_BOOKING_CANCELLED: 'SPACE_BOOKING_CANCELLED',
  SPACE_PAYMENT_INITIATED: 'SPACE_PAYMENT_INITIATED',
  SPACE_PAYMENT_SETTLED: 'SPACE_PAYMENT_SETTLED',
  SPACE_PAYMENT_REFUNDED: 'SPACE_PAYMENT_REFUNDED',
  SPACE_PAYMENT_REFUND_FAILED: 'SPACE_PAYMENT_REFUND_FAILED',
  /* Annual vendor platform fee (VTECH revenue, never split). */
  PLATFORM_FEE_PAYMENT_INITIATED: 'PLATFORM_FEE_PAYMENT_INITIATED',
  PLATFORM_FEE_PAID: 'PLATFORM_FEE_PAID',
  PLATFORM_FEE_DUPLICATE_CAPTURE: 'PLATFORM_FEE_DUPLICATE_CAPTURE',
  PLATFORM_FEE_REFUNDED: 'PLATFORM_FEE_REFUNDED',
  PLATFORM_FEE_REFUND_FAILED: 'PLATFORM_FEE_REFUND_FAILED',
  PLATFORM_FEE_WAIVED: 'PLATFORM_FEE_WAIVED',
  PLATFORM_FEE_EXTENDED: 'PLATFORM_FEE_EXTENDED',
  PLATFORM_FEE_FIRST_DUE_SET: 'PLATFORM_FEE_FIRST_DUE_SET',
  PLATFORM_FEE_SETTINGS_UPDATED: 'PLATFORM_FEE_SETTINGS_UPDATED',
  SPACE_CONTENT_UPDATED: 'SPACE_CONTENT_UPDATED',
  SPACE_CONTENT_SUBMITTED: 'SPACE_CONTENT_SUBMITTED',
  SPACE_CONTENT_APPROVED: 'SPACE_CONTENT_APPROVED',
  SPACE_CONTENT_REJECTED: 'SPACE_CONTENT_REJECTED',

  // Super Admin control plane (Phase J)
  USER_SUSPENDED: 'USER_SUSPENDED',
  USER_REACTIVATED: 'USER_REACTIVATED',
  USER_ROLES_CHANGED: 'USER_ROLES_CHANGED',
  PLATFORM_SETTINGS_CHANGED: 'PLATFORM_SETTINGS_CHANGED',
  MAINTENANCE_MODE_CHANGED: 'MAINTENANCE_MODE_CHANGED',
  /** SaaS S2. One row per platform feature switch actually flipped. */
  FEATURE_SWITCH_CHANGED: 'FEATURE_SWITCH_CHANGED',

  // SaaS S3. A seller's store.
  STORE_CREATED: 'STORE_CREATED',
  STORE_UPDATED: 'STORE_UPDATED',
  STORE_SLUG_CHANGED: 'STORE_SLUG_CHANGED',
  STORE_MEDIA_CHANGED: 'STORE_MEDIA_CHANGED',
  // SaaS S4a. The seller opens or closes their store to shoppers.
  STORE_PUBLISHED: 'STORE_PUBLISHED',
  STORE_PAUSED: 'STORE_PAUSED',
  // SaaS S5. Administrators suspend stores and decide address requests.
  STORE_SUSPENDED: 'STORE_SUSPENDED',
  STORE_UNSUSPENDED: 'STORE_UNSUSPENDED',
  STORE_SLUG_REQUESTED: 'STORE_SLUG_REQUESTED',
  STORE_SLUG_REQUEST_WITHDRAWN: 'STORE_SLUG_REQUEST_WITHDRAWN',
  STORE_SLUG_DECIDED: 'STORE_SLUG_DECIDED',
  /** SaaS S6a. The store page's design: draft saved, published, restored, discarded. */
  STORE_DESIGN_UPDATED: 'STORE_DESIGN_UPDATED',
  STORE_DESIGN_PUBLISHED: 'STORE_DESIGN_PUBLISHED',
  STORE_DESIGN_RESTORED: 'STORE_DESIGN_RESTORED',
  STORE_DESIGN_DISCARDED: 'STORE_DESIGN_DISCARDED',
  // SaaS S6d: an administrator took the published design down
  STORE_DESIGN_REMOVED: 'STORE_DESIGN_REMOVED',
  // SaaS S6b: home page sections, their pictures, and hand-picked collections
  STORE_SECTION_IMAGE_UPLOADED: 'STORE_SECTION_IMAGE_UPLOADED',
  STORE_COLLECTION_CREATED: 'STORE_COLLECTION_CREATED',
  STORE_COLLECTION_UPDATED: 'STORE_COLLECTION_UPDATED',
  STORE_COLLECTION_DELETED: 'STORE_COLLECTION_DELETED',

  // Settlement and payout (Phase K)
  SETTLEMENT_RECORDED: 'SETTLEMENT_RECORDED',
  SETTLEMENT_REVERSED: 'SETTLEMENT_REVERSED',
  SETTLEMENT_RELEASED: 'SETTLEMENT_RELEASED',
  PAYOUT_REQUESTED: 'PAYOUT_REQUESTED',
  PAYOUT_PROCESSING: 'PAYOUT_PROCESSING',
  PAYOUT_SUCCEEDED: 'PAYOUT_SUCCEEDED',
  PAYOUT_FAILED: 'PAYOUT_FAILED',
  PAYOUT_RETRIED: 'PAYOUT_RETRIED',
  PAYOUT_CANCELLED: 'PAYOUT_CANCELLED',
  PAYOUT_UNKNOWN: 'PAYOUT_UNKNOWN',
  PAYOUT_RECONCILED: 'PAYOUT_RECONCILED',
  PAYOUT_DESTINATION_CHANGED: 'PAYOUT_DESTINATION_CHANGED',
  // Cashfree Easy Split vendor onboarding
  EASY_SPLIT_VENDOR_SUBMITTED: 'EASY_SPLIT_VENDOR_SUBMITTED',
  EASY_SPLIT_VENDOR_STATUS_CHANGED: 'EASY_SPLIT_VENDOR_STATUS_CHANGED',

  // Notifications (Phase L)
  NOTIFICATION_TEMPLATE_CHANGED: 'NOTIFICATION_TEMPLATE_CHANGED',
  NOTIFICATION_PREFERENCE_CHANGED: 'NOTIFICATION_PREFERENCE_CHANGED',
  NOTIFICATION_RETRIED: 'NOTIFICATION_RETRIED',
  NOTIFICATION_CANCELLED: 'NOTIFICATION_CANCELLED',

  // Platform
  PERMISSION_CHANGED: 'PERMISSION_CHANGED',
  ADMIN_ACTION: 'ADMIN_ACTION',
  MODERATION_DECISION: 'MODERATION_DECISION',

  // Administrative READS of personal data (Security Fix 5). Written by
  // middleware/auditAccess.js before the data leaves the server.
  ADMIN_PERSONAL_DATA_VIEWED: 'ADMIN_PERSONAL_DATA_VIEWED',
  /** A private file was opened or a short-lived link to one was handed out. */
  ADMIN_PRIVATE_DOCUMENT_ACCESSED: 'ADMIN_PRIVATE_DOCUMENT_ACCESSED',
});

export const AUDIT_ACTION_VALUES = Object.freeze(Object.values(AUDIT_ACTIONS));

/**
 * What kind of personal data an administrative read exposed (Security Fix 5).
 *
 * A category, never the value: the audit row says "this admin saw this
 * seller's contact details and KYC documents", not what they were.
 */
export const DATA_CATEGORIES = Object.freeze({
  ACCOUNT_PROFILE: 'ACCOUNT_PROFILE',
  CONTACT_DETAILS: 'CONTACT_DETAILS',
  POSTAL_ADDRESS: 'POSTAL_ADDRESS',
  TAX_IDENTITY: 'TAX_IDENTITY',
  KYC_DOCUMENT: 'KYC_DOCUMENT',
  SIGNATURE_IMAGE: 'SIGNATURE_IMAGE',
  BANK_DETAILS: 'BANK_DETAILS',
  EARNINGS: 'EARNINGS',
  INVOICE_DOCUMENT: 'INVOICE_DOCUMENT',
  DISPUTE_RECORD: 'DISPUTE_RECORD',
  NOTIFICATION_CONTENT: 'NOTIFICATION_CONTENT',
  NOTIFICATION_DESTINATION: 'NOTIFICATION_DESTINATION',
  NOTIFICATION_SETTINGS: 'NOTIFICATION_SETTINGS',
});

export const DATA_CATEGORY_VALUES = Object.freeze(Object.values(DATA_CATEGORIES));

export const ACCESS_SCOPE = Object.freeze({ RECORD: 'RECORD', LIST: 'LIST', DOCUMENT: 'DOCUMENT' });

/**
 * The access record. Ids, counts and names only — every field is typed so no
 * caller can put an email, a phone number or a signed URL in it.
 */
const accessSchema = new Schema(
  {
    scope: { type: String, enum: Object.values(ACCESS_SCOPE), required: true },
    categories: [{ type: String, enum: DATA_CATEGORY_VALUES }],
    /** The permission the route demanded, e.g. `user:read:any`. */
    permission: { type: String, maxlength: 80, default: null },
    /** The route PATTERN (`/api/v1/admin/users/:userId`), never the URL with its query. */
    route: { type: String, maxlength: 200, default: null },
    method: { type: String, maxlength: 10, default: null },
    /** Whose data it was, when one person or business is concerned. */
    subjectUser: { type: Schema.Types.ObjectId, default: null },
    subjectSeller: { type: Schema.Types.ObjectId, default: null },
    /** Private documents opened (SellerDocument / Invoice ids). */
    documentIds: [{ type: Schema.Types.ObjectId }],
    /** Rows returned by a list. */
    resultCount: { type: Number, default: null },
    /** NAMES of the filters a list was narrowed by — never their values. */
    filters: [{ type: String, maxlength: 40 }],
  },
  { _id: false, strict: 'throw' },
);

const auditLogSchema = new Schema(
  {
    /** Who acted. Null only for system-generated events. */
    actor: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    actorRoles: [{ type: String }],
    /** Set when the action was taken in a seller's context — scopes queries. */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null, index: true },

    action: { type: String, enum: AUDIT_ACTION_VALUES, required: true, index: true },

    /** What was acted on: the model name and its id. */
    resourceType: { type: String, required: true, trim: true },
    resourceId: { type: Schema.Types.ObjectId, default: null },

    /**
     * Field-level change record. Store only the fields that changed — a full
     * document snapshot in every entry makes the collection unusable and can
     * capture data that should not be duplicated.
     */
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },

    metadata: {
      ip: { type: String, default: null },
      userAgent: { type: String, default: null },
      requestId: { type: String, default: null },
    },

    message: { type: String, trim: true, maxlength: 1000 },

    /** Set on ADMIN_PERSONAL_DATA_VIEWED / ADMIN_PRIVATE_DOCUMENT_ACCESSED only. */
    access: { type: accessSchema, default: undefined },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    // Nothing may add fields that were never declared.
    strict: 'throw',
  },
);

// The three queries this collection actually serves.
auditLogSchema.index({ seller: 1, createdAt: -1 });
auditLogSchema.index({ resourceType: 1, resourceId: 1, createdAt: -1 });
auditLogSchema.index({ actor: 1, createdAt: -1 });

/* ------------------------------------------------------------------------ *
 * Append-only enforcement
 * ------------------------------------------------------------------------ */

/**
 * Mongoose 9 passes NO `next` callback to pre-hooks - not to async ones and not
 * to sync ones either. A hook signals refusal by THROWING and success by
 * returning. Calling next() here would throw 'next is not a function' and, in a
 * pre-save hook, would block every insert.
 */
function refuseMutation() {
  throw new Error('AuditLog is append-only: entries cannot be modified or removed');
}

for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne']) {
  auditLogSchema.pre(hook, refuseMutation);
}
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  auditLogSchema.pre(hook, refuseMutation);
}

// Document-level save of an already-persisted entry is also a mutation.
auditLogSchema.pre('save', function blockResave() {
  if (!this.isNew) {
    throw new Error('AuditLog is append-only: entries cannot be modified');
  }
});

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.

/* ========================================================================== *
 * PHASE N3 — indexes that remove a MEASURED blocking sort
 *
 * Every list surface in this codebase had an index of the shape
 * `{ owner, status, createdAt }`. That serves the FILTERED view perfectly and
 * cannot serve the UNFILTERED one at all: with no `status` in the query,
 * `createdAt` is no longer a continuation of the index key pattern, so MongoDB
 * falls back to reading the owner's whole history and sorting it in memory.
 *
 * The unfiltered view is the one that opens by default. So the fast path was
 * the one nobody takes, and the screen everyone lands on was doing a blocking
 * SORT — invisible while a collection is small, and a HARD FAILURE rather than
 * a slowdown once the sorted set passes MongoDB's 32MB in-memory ceiling.
 *
 * Measured, per index, with explain() against Atlas. See migration 017.
 * ========================================================================== */

/**
 * The audit trail, unfiltered — the first screen of any incident review, over
 * the fastest-growing collection in the platform.
 */
auditLogSchema.index({ createdAt: -1 }, { name: 'audit_recent' });

const AuditLog = mongoose.models.AuditLog ?? mongoose.model('AuditLog', auditLogSchema);

export default AuditLog;
