import type { Channel, OrderDTO, ProductMedia } from '../../../api/types';

/**
 * The console's response shapes — each named after the server serializer it
 * mirrors. Only fields the server sends are here; nothing is derived or kept
 * on the phone.
 */

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

/** The paginated envelope, unwrapped: `data` is the array, `meta.pagination` the counts. */
export interface AdminPage<T> {
  items: T[];
  pagination: Pagination | null;
}

/* -------------------------------------------------------------------------- *
 * Dashboard — `adminDashboard.service.js` `getSummary`
 * -------------------------------------------------------------------------- */

type Counts<K extends string> = Partial<Record<K, number>>;

export interface AdminSummary {
  people: Counts<
    | 'users'
    | 'activeUsers'
    | 'suspendedUsers'
    | 'sellers'
    | 'approvedSellers'
    | 'sellersAwaitingReview'
    | 'sellersAwaitingDocuments'
    | 'suspendedSellers'
  >;
  catalogue: Counts<
    | 'products'
    | 'publishedProducts'
    | 'productsAwaitingReview'
    | 'suspendedProducts'
    | 'lowStockProducts'
    | 'outOfStockProducts'
  >;
  commerce: Counts<
    | 'orders'
    | 'b2cOrders'
    | 'b2bOrders'
    | 'awaitingPayment'
    | 'awaitingFulfilment'
    | 'inTransit'
    | 'cancelledOrders'
    | 'refundRequested'
    | 'paidOrders'
    | 'failedPayments'
    | 'refundedPayments'
  >;
  procurement: Counts<
    'openRfqs' | 'liveQuotations' | 'openDisputes' | 'disputesUnderReview' | 'resolvedDisputes'
  >;
  growth: Counts<
    | 'affiliates'
    | 'activeAffiliates'
    | 'affiliatesAwaitingReview'
    | 'pendingCommissions'
    | 'payableCommissions'
    | 'campaigns'
    | 'activeCampaigns'
    | 'campaignsAwaitingReview'
  >;
  /** Integer paise, from the settlement ledger. Absent if the ledger could not be read. */
  finance?: {
    seller: { held: number; payable: number; processing: number; paid: number };
    platform: { grossSettled: number; feesEarned: number; reversed: number };
    affiliate: { approved: number; payable: number; paid: number; reversed: number };
    payouts: { SELLER: { failed: number }; AFFILIATE: { failed: number } };
    reconciliationExceptions: number;
  } | null;
  actionRequired: {
    sellers: number;
    products: number;
    disputes: number;
    campaigns: number;
    affiliates: number;
    /** Phase 3. Business buyer applications awaiting a decision. */
    businessBuyers?: number;
    payouts?: number;
  };
  generatedAt: string;
}

/* -------------------------------------------------------------------------- *
 * Users — `adminUsers.service.js` `toAdminUserJSON`
 * -------------------------------------------------------------------------- */

export interface AdminUser {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  email: string;
  phone: string | null;
  roles: string[];
  /** The ONE account type to show (`lib/accountType.ts`); derived from `roles` when absent. */
  accountType?: string;
  /** Holds both VENDOR and AFFILIATE: "Needs review". */
  roleConflict?: boolean;
  status: string;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/* -------------------------------------------------------------------------- *
 * Seller verification — `adminSellers.controller.js`
 * -------------------------------------------------------------------------- */

export interface VerificationQueueEntry {
  id: string;
  round: number;
  decision: string | null;
  submittedAt: string;
  documentCount: number;
  seller: {
    id: string;
    businessName: string;
    sellerType: string | null;
    status: string;
    gstNumber: string | null;
    registeredAt: string;
  } | null;
}

export interface VerificationDocument {
  id: string;
  type: string;
  label: string | null;
  status: string | null;
  originalFilename: string | null;
  format: string | null;
  bytes: number | null;
  uploadedAt: string;
  /** A short-lived signed link, minted for this one read. */
  url: string;
}

export interface VerificationDetail {
  submission: {
    id: string;
    round: number;
    decision: string | null;
    submittedAt: string;
    reviewedAt: string | null;
    reviewNote: string | null;
    changesRequested: string[];
    documentCount: number;
  };
  submittedSnapshot: {
    gstNumber?: string | null;
    businessRegistrationNumber?: string | null;
  } | null;
  seller: {
    id: string;
    businessName: string;
    sellerType: string | null;
    contactPerson: string | null;
    businessPhone: string | null;
    address: { city?: string | null; state?: string | null } | null;
    sellingChannels: string[];
    status: string;
  };
  documents: VerificationDocument[];
}

export type ReviewDecision = 'APPROVED' | 'REJECTED' | 'CHANGES_REQUIRED';

/* -------------------------------------------------------------------------- *
 * Product review — `product.service.js` `toContractShape`, with no channel
 * argument: a reviewer is sent BOTH configurations.
 * -------------------------------------------------------------------------- */

export interface ReviewProduct {
  id: string;
  name: string | null;
  sku: string | null;
  brand: string | null;
  description: string | null;
  media: ProductMedia[];
  channels: Channel[];
  inventoryMode: string | null;
  status: string | null;
  b2c: {
    mrp: number | null;
    retailPrice: number | null;
    offerPrice: number | null;
    taxRateBasisPoints: number | null;
    minimumOrderQuantity: number | null;
    returnAvailable: boolean;
    returnWindowDays: number | null;
  } | null;
  b2b: {
    wholesalePrice: number | null;
    moq: number | null;
    moqUnit: string | null;
    leadTimeDays: number | null;
    rfqEnabled: boolean;
    negotiationEnabled: boolean;
    chatEnabled: boolean;
    tierPrices: { minQuantity: number; maxQuantity: number | null; unitPrice: number }[];
    paymentTerms: string | null;
  } | null;
}

export interface ReviewSeller {
  id: string;
  businessName?: string;
  sellerType?: string | null;
  status?: string;
}

export interface PendingProduct extends ReviewProduct {
  seller: ReviewSeller | null;
}

/** Why, when and by whom a listing was taken down — its latest PRODUCT_SUSPENDED audit row. */
export interface ListingSuspension {
  reason: string | null;
  at: string | null;
  by: string | null;
}

/** Whether a suspended listing may go back on sale now, and if not, why — the server's own check. */
export interface ListingReinstatement {
  eligible: boolean;
  problems: { field: string; message: string }[];
}

/** One row of `GET /admin/products` — every listing, across sellers (Task 5). */
export interface AdminListing extends ReviewProduct {
  seller: ReviewSeller | null;
  /** Set only on a SUSPENDED listing. */
  suspension: ListingSuspension | null;
  reinstatement: ListingReinstatement | null;
}

export interface ProductReviewDetail {
  /** Null when the id names no product: the server answers 200 with nothing. */
  product: ReviewProduct | null;
  readiness?: { field: string; message: string }[];
  seller?: ReviewSeller | null;
  /**
   * When the listing was approved — the time of its latest PRODUCT_APPROVED
   * audit row, from the admin endpoint only. Null unless the listing is
   * approved now (approved or published). Only the time: never who or how.
   */
  approvedAt?: string | null;
  /** The listing's latest AI review, as the server reports it (`toAdminView`). Advice, never a decision. */
  aiReview?: AdminAiReview | null;
}

/* -------------------------------------------------------------------------- *
 * The AI review of a listing — `productAiReview.toAdminView()`, admin only
 * -------------------------------------------------------------------------- */

export interface AdminAiReviewImage {
  /** The image's position in the listing — never a storage id or URL. */
  position: number;
  outcome: string;
  wrongItem: boolean | null;
  textMismatch: boolean | null;
  lowQuality: boolean | null;
  contactDetails: boolean | null;
  confidence: number | null;
  note: string | null;
}

export interface AdminAiReview {
  id: string;
  status: string;
  recommendation: string | null;
  confidence: number | null;
  reasons: { code: string; message: string; field: string | null }[];
  flags: string[];
  textFlags?: string[];
  imageReview: {
    status: string;
    notCheckedCode: string | null;
    eligible: number | null;
    sent: number;
    checked: number;
    failed: number;
    images: AdminAiReviewImage[];
    confidence: number | null;
    flags: string[];
  } | null;
  trigger?: string;
  /** Whether the server approved it by itself, or why not. Null: not considered. */
  autoApproval: { outcome: string; blockers: string[]; evaluatedAt: string | null } | null;
  attempts?: number;
  lastErrorCode?: string | null;
  provider?: string;
  model: string | null;
  promptVersion?: string;
  requestedAt?: string | null;
  completedAt?: string | null;
}

/* -------------------------------------------------------------------------- *
 * Categories — `Category.toPublicJSON()`
 * -------------------------------------------------------------------------- */

export interface AdminCategory {
  id: string;
  name: string;
  slug: string;
  path: string | null;
  depth: number;
  description: string | null;
  parentId: string | null;
  ancestors: { id: string | null; name: string; slug: string }[];
  isActive: boolean;
  position: number | null;
  defaultTaxRateBasisPoints: number | null;
  /** PENDING: a seller's request, switched off until an administrator approves it. */
  approvalStatus?: 'PENDING' | 'APPROVED';
  /** Who asked for it, when a seller did. */
  requestedBy?: { businessName: string | null; at: string | null } | null;
}

/** `createCategorySchema` / `updateCategorySchema` — these fields and no others. */
export interface CategoryPayload {
  name?: string;
  parentId?: string | null;
  description?: string;
  position?: number;
  isActive?: boolean;
  defaultTaxRateBasisPoints?: number;
}

/* -------------------------------------------------------------------------- *
 * Orders — `Order.toAdminJSON()`
 * -------------------------------------------------------------------------- */

export interface AdminOrder extends Omit<OrderDTO, 'payment'> {
  payment: { method: string | null; collectedAt: string | null; cashHeldBy: string | null };
  userId: string;
  sellerIds: string[];
  sellerNote: string | null;
  createdAt: string;
}

/* -------------------------------------------------------------------------- *
 * Inventory — `Inventory.toSellerJSON()`
 * -------------------------------------------------------------------------- */

export interface AdminInventoryEntry {
  id: string;
  productId: string;
  /**
   * The website reads a product name and SKU here. The administrator's list
   * endpoint does not currently send them (only the seller's does), so this is
   * usually absent and the row falls back exactly as the website's does.
   */
  product?: { id: string; name: string; sku: string | null } | null;
  mode: string;
  trackInventory: boolean;
  lowStockThreshold: number;
  unit: string | null;
  totals: { onHand: number; reserved: number; available: number };
  isLowStock: boolean;
  isOutOfStock: boolean;
}

/** `adminStockAdjustmentSchema`: `delta` OR `setTo`, never both, and a reason always. */
export type StockAdjustment = { productId: string; reason: string } & (
  | { delta: number; setTo?: undefined }
  | { setTo: number; delta?: undefined }
);

/* -------------------------------------------------------------------------- *
 * B2B oversight — `RFQ.toSellerJSON()`, `Quotation.toSellerJSON()`
 * -------------------------------------------------------------------------- */

export interface AdminRfq {
  id: string;
  rfqNumber: string;
  status: string;
  lines: { id: string }[];
  createdAt: string;
}

export interface AdminQuotation {
  id: string;
  quotationNumber: string;
  status: string;
  /** Integer paise. A quotation carries its total, not its lines. */
  grandTotal: number | null;
  versionCount: number;
  createdAt: string;
}

/* -------------------------------------------------------------------------- *
 * Disputes — `Dispute.toAdminJSON()`
 * -------------------------------------------------------------------------- */

export type DisputeOutcome = 'BUYER_FAVOURED' | 'PARTIAL' | 'SELLER_FAVOURED';

export interface AdminDispute {
  id: string;
  disputeNumber: string;
  orderId: string;
  reason: string;
  description: string;
  claimedAmount: number | null;
  status: string;
  evidence: { id: string; filename: string; contentType: string | null; addedByType: string; addedAt: string }[];
  responses: { id: string; authorType: string; body: string; proposedResolution: string | null; at: string }[];
  resolution: { outcome: string; note: string | null; refundAmount: number | null; decidedAt: string } | null;
  /** The server's answer to "can this still be decided?". */
  isLive: boolean;
  openedAt: string;
  buyerId: string;
  sellerId: string;
}

export interface ResolveDisputeInput {
  disputeId: string;
  outcome: DisputeOutcome;
  note?: string;
  /** Integer paise. Sent for a PARTIAL outcome only; the server refuses it otherwise. */
  refundAmount?: number;
  restock: boolean;
}

/* -------------------------------------------------------------------------- *
 * Audit — `auditLog.service.js` `toAdminAuditJSON`
 * -------------------------------------------------------------------------- */

export interface AuditEntry {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  message: string | null;
  actor: { id: string; name: string; email: string } | null;
  at: string;
}

/* -------------------------------------------------------------------------- *
 * Settings — `PlatformSetting.toAdminJSON()` and `updateSettingsSchema`
 * -------------------------------------------------------------------------- */

/** SaaS S2. One platform feature switch (`GET /admin/features`). */
export interface FeatureSwitch {
  key: string;
  label: string;
  description: string;
  offMeans: string;
  enabled: boolean;
  defaultEnabled: boolean;
  /** False for a feature not built yet: shown OFF and cannot be switched on. */
  available: boolean;
}

export interface PlatformSettings {
  platformName: string;
  supportEmail: string | null;
  maintenance: { enabled: boolean; message: string | null; enabledAt: string | null };
  limits: {
    sellerRegistrationOpen: boolean;
    affiliateRegistrationOpen: boolean;
    maxSponsoredSlots: number;
  };
  settlement: {
    platformFeeBasisPoints: number;
    b2cFeeBasisPoints: number | null;
    b2bFeeBasisPoints: number | null;
    sellerHoldDays: number;
    minimumPayoutAmount: number;
    destinationChangeCoolingHours: number;
    sellerPayoutRequestsOpen: boolean;
    suspendedSellerPayoutsAllowed: boolean;
  };
  cod: { enabled: boolean; maxOrderAmount: number | null };
  /**
   * AI auto-approval: the administrators' switch (`enabled`, since
   * `enabledAt`) and whether this deployment allows it at all
   * (`allowedByDeployment`, the server's AI_AUTO_APPROVE_ALLOWED).
   */
  aiAutoApprove?: { enabled: boolean; enabledAt: string | null; allowedByDeployment: boolean };
  /** Phase 3. Business buyer verification. Null numbers: not decided (no cooldown / cap / auto-delete). */
  b2bVerification?: B2bVerificationSettings;
  updatedAt: string | null;
}

export interface B2bVerificationSettings {
  enforced: boolean;
  requiredDocumentTypes: string[];
  optionalDocumentTypes: string[];
  acceptMaskedAadhaar: boolean;
  reapplyCooldownDays: number | null;
  maxApplicationsPerAccount: number | null;
  documentRetentionDays: number | null;
}

/** The parts of `updateSettingsSchema` the website's settings page sends. */
export interface SettingsPatch {
  platformName?: string;
  supportEmail?: string | null;
  maintenance?: { enabled?: boolean; message?: string };
  limits?: { sellerRegistrationOpen?: boolean; affiliateRegistrationOpen?: boolean };
  cod?: { enabled?: boolean; maxOrderAmount?: number | null };
  /** Only the switch: `enabledAt` is the server's. */
  aiAutoApprove?: { enabled: boolean };
  /** Phase 3. Business buyer verification. */
  b2bVerification?: Partial<
    Pick<
      B2bVerificationSettings,
      'enforced' | 'acceptMaskedAadhaar' | 'reapplyCooldownDays' | 'maxApplicationsPerAccount' | 'documentRetentionDays'
    >
  >;
}
