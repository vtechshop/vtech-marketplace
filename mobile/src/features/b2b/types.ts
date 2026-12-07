import type { OrderAddress, OrderTotals, ProductMedia, Channel } from '../../api/types';

/**
 * ==========================================================================
 *  WHOLESALE DTO TYPES
 * ==========================================================================
 *
 * What `/customer/b2b/*` actually returns, transcribed from the projections that
 * build each response — `product.service.js` `b2bShape`, `RFQ.js` `baseJSON`,
 * `rfqThread.service.js`, `Quotation.js`, `QuotationVersion.js` `toJSONShape`,
 * `Order.toCustomerJSON`, `Shipment.js`, `Dispute.js`, `Conversation.js` and
 * `Message.js` — rather than guessed from a screen.
 *
 * They live here, beside the hooks that read them, and not in `api/types.ts`:
 * the shared file's B2B types describe a subset (no tiers beyond price, no
 * `progress.label`, no shipments), and widening them there would change what
 * other areas of the app compile against.
 *
 * DESCRIPTIONS, NOT RULES. Where the server sends a decision — `progress`,
 * `isTerminal`, `isLive`, `canCancel` — the type carries it and the screen obeys
 * it. Money is always an integer number of paise.
 */

/* ========================================================================== *
 * Wholesale catalogue
 * ========================================================================== */

export interface TierPrice {
  minQuantity: number;
  maxQuantity: number | null;
  unitPrice: number;
}

/** `product.service.js` `b2bShape` — the supplier's PUBLISHED wholesale position. */
export interface WholesaleTerms {
  wholesalePrice: number | null;
  moq: number | null;
  maxOrderQuantity: number | null;
  moqUnit: string | null;
  tierPrices: TierPrice[];
  taxRateBasisPoints: number;
  leadTimeDays: number | null;
  readyStock: boolean;
  madeToOrder: boolean;
  productionCapacity: string | null;
  wholesalePackaging: string | null;
  packSize: string | null;
  unitsPerCarton: number | null;
  sampleAvailable: boolean;
  samplePriceMinor: number | null;
  deliveryLocations: string[];
  deliveryTimeDays: number | null;
  shippingTerms: string | null;
  minimumShippingQuantity: number | null;
  advancePaymentRequired: boolean;
  advancePercentBasisPoints: number;
  paymentTerms: string | null;
  creditAvailable: boolean;
  creditTerms: string | null;
  rfqEnabled: boolean;
  contact: {
    personName: string | null;
    designation: string | null;
    salesManager: string | null;
    email: string | null;
    phone: string | null;
    whatsapp: string | null;
    procurementContact: string | null;
    businessHours: string | null;
  } | null;
  terms: {
    quality: string | null;
    delivery: string | null;
    payment: string | null;
    packaging: string | null;
    cancellation: string | null;
    notes: string | null;
  } | null;
}

/**
 * A wholesale listing — the frozen product DTO, scoped to the B2B channel.
 * `b2c` is not here because the server withholds it: retail pricing is absent
 * from the response, not merely hidden.
 */
export interface WholesaleProduct {
  id: string;
  seller: string | null;
  name: string | null;
  slug: string | null;
  brand: string | null;
  sku: string | null;
  category: string | null;
  description: string | null;
  shortDescription: string | null;
  features: string[];
  specifications: { key: string; value: string; group: string | null }[];
  warranty: { months: number; provider: string | null; coverage: string | null } | null;
  media: ProductMedia[];
  channels: Channel[];
  b2b: WholesaleTerms | null;
}

/** `Category.toPublicJSON()` — the FLAT list, with each category's parent and path. */
export interface FlatCategory {
  id: string;
  name: string;
  parentId: string | null;
  ancestors?: ({ id: string; name: string } | string)[];
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

/* ========================================================================== *
 * Requests for quotation
 * ========================================================================== */

export interface RfqLine {
  id: string;
  productId: string;
  quantity: number;
  targetUnitPrice: number | null;
  name: string | null;
  sku: string | null;
  image: string | null;
  moqAtRequest: number | null;
  moqUnit: string | null;
  notes: string | null;
}

/** `RFQ.js` `toBuyerJSON`. */
export interface Rfq {
  id: string;
  rfqNumber: string;
  status: string;
  lines: RfqLine[];
  requirements: string | null;
  notes: string | null;
  delivery: {
    city: string | null;
    state: string | null;
    pincode: string | null;
    country: string | null;
    expectedBy: string | null;
    incoterms: string | null;
  } | null;
  expiresAt: string | null;
  submittedAt: string | null;
  quotationCount: number;
  isTerminal: boolean;
  createdAt: string;
  updatedAt: string;
  sellerId?: string;
}

export type Attention = 'REQUIRED' | 'WAITING' | 'DONE';

/** Where a request stands and who has to move — `rfqThread.service.js` `describeStage`. */
export interface RfqProgress {
  key: string;
  label: string;
  attention: Attention;
  waitingFor: 'BUYER' | 'SUPPLIER' | null;
  message: string;
  tone: string;
}

export interface Counterparty {
  role: string;
  name: string | null;
}

/** One row of the buyer's request list — `rfqThread.service.js` `describeRow`. */
export interface RfqRow extends Rfq {
  progress: RfqProgress;
  latest: {
    quotationId: string;
    quotationNumber: string;
    authorType: string;
    kind: string;
    version: number;
    unitPrice: number | null;
    quantity: number;
    lineCount: number;
    grandTotal: number | null;
    validUntil: string | null;
  } | null;
  counterparty: Counterparty | null;
  unreadMessages: number;
  orderId: string | null;
  lastActivityAt: string | null;
}

/** The chips' counts — `rfqThread.service.js` `summarise`, keyed by view. */
export type RfqSummary = Partial<Record<string, number>>;

/* ========================================================================== *
 * Quotations
 * ========================================================================== */

/** `Quotation.js` `toBuyerJSON` — the header. What was quoted is on a version. */
export interface Quotation {
  id: string;
  quotationNumber: string;
  rfqId: string;
  status: string;
  versionCount: number;
  validUntil: string | null;
  grandTotal: number;
  isFinal: boolean;
  isTerminal: boolean;
  orderId: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
  sellerId?: string;
}

export interface VersionLine {
  id: string;
  productId: string;
  /** Present on the server's line when it answers a line of the request. */
  rfqLine?: string | null;
  name: string | null;
  sku: string | null;
  image: string | null;
  unit: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  taxRateBasisPoints: number;
  taxAmount: number;
  lineTotal: number;
  notes: string | null;
}

export interface VersionTerms {
  validUntil: string | null;
  deliveryTerms: string | null;
  deliveryDays: number | null;
  paymentTerms: string | null;
  advancePercentBasisPoints: number;
  packaging: string | null;
  warranty: string | null;
  notes: string | null;
}

/** One round of a negotiation — `QuotationVersion.js` `toJSONShape`. */
export interface QuotationVersion {
  id: string;
  quotationId: string;
  version: number;
  /** SELLER (a quote or revision) or BUYER (a counter-offer). */
  authorType: string;
  /** QUOTE, COUNTER or FINAL. */
  kind: string;
  lines: VersionLine[];
  totals: OrderTotals;
  terms: VersionTerms;
  message: string | null;
  createdAt: string;
}

/** One move in the negotiation — `rfqThread.service.js` `buildEvents`. */
export interface ThreadEvent {
  id: string;
  kind: string;
  actor: 'BUYER' | 'SUPPLIER' | 'SYSTEM';
  at: string;
  text?: string | null;
  /** On a QUESTION. */
  clarificationId?: string;
  answered?: boolean;
  /** On a set of terms. */
  version?: QuotationVersion;
  quotationId?: string;
  quotationNumber?: string;
  /** On ORDER_CREATED. */
  orderId?: string;
  orderNumber?: string;
}

export interface PublishedTerms {
  moq: number | null;
  moqUnit: string | null;
  leadTimeDays: number | null;
  tierPrices: TierPrice[];
}

/** The whole negotiation on one request — `rfqThread.service.js` `thread`. */
export interface RfqThread {
  progress: RfqProgress;
  primaryQuotationId: string | null;
  quotations: { quotation: Quotation; versions: QuotationVersion[] }[];
  events: ThreadEvent[];
  counterparty: Counterparty | null;
  order: { id: string; orderNumber: string } | null;
  publishedTerms: Record<string, PublishedTerms>;
}

export interface RfqDetail {
  rfq: Rfq;
  conversationId: string | null;
  thread: RfqThread;
}

export interface QuotationComparison {
  rfq: Rfq;
  entries: { quotation: Quotation; currentVersion: QuotationVersion | null }[];
}

/** What accepting answers with. `alreadyAccepted` is said, never hidden. */
export interface AcceptResult {
  quotation: Quotation;
  orderId: string;
  alreadyAccepted: boolean;
}

/* ========================================================================== *
 * Conversations
 * ========================================================================== */

/** `Conversation.js` `toJSONFor`. */
export interface Conversation {
  id: string;
  rfqId: string | null;
  quotationId: string | null;
  subject: string | null;
  status: string;
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  messageCount: number;
}

/** `Message.js` `toJSONFor`. An attachment is a name; its file is private. */
export interface Message {
  id: string;
  conversationId: string;
  senderType: string;
  mine: boolean;
  body: string | null;
  attachments: { id: string; filename: string | null }[];
  createdAt: string;
}

/* ========================================================================== *
 * Wholesale orders
 * ========================================================================== */

export interface B2BOrderItem {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  image: string | null;
  unit: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

/** `Order.toCustomerJSON()`, as a wholesale order carries it. */
export interface B2BOrder {
  id: string;
  orderNumber: string;
  channel: Channel;
  status: string;
  paymentStatus: string;
  payment: { method: string | null; collectedAt: string | null };
  placedAt: string;
  totals: OrderTotals;
  shippingAddress: OrderAddress | null;
  items: B2BOrderItem[];
  timeline: { status: string; at: string; note?: string | null }[];
  fulfillment: { shipmentCount: number; shippedAt: string | null; deliveredAt: string | null } | null;
  disputeId: string | null;
  refundedAmount: number;
  refundReason: string | null;
  b2b: {
    quotationId: string;
    quotationNumber: string | null;
    rfqId: string | null;
    deliveryTerms: string | null;
    deliveryDays: number | null;
    paymentTerms: string | null;
    packaging: string | null;
    warranty: string | null;
  } | null;
}

/** `Shipment.js` `toBuyerJSON`. Everything on it was typed by the supplier. */
export interface Shipment {
  id: string;
  shipmentNumber: string;
  status: string;
  carrier: string | null;
  trackingReference: string | null;
  trackingUrl: string | null;
  lines: { orderItemId: string; name: string; quantity: number }[];
  events: { id: string; status: string; at: string; location: string | null; note: string | null }[];
  dispatchedAt: string | null;
  deliveredAt: string | null;
}

/** `buyerOrders.controller.js` `getOrder`. All four flags are the server's. */
export interface B2BOrderDetail {
  order: B2BOrder;
  shipments: Shipment[];
  canCancel: boolean;
  canConfirmDelivery: boolean;
  canRequestRefund: boolean;
  canDispute: boolean;
  /** The server's decision on paying this order again. */
  paymentRecovery?: import('../../api/types').PaymentRecovery;
}

/* ========================================================================== *
 * Disputes
 * ========================================================================== */

/** `Dispute.js` `toBuyerJSON`. */
export interface Dispute {
  id: string;
  disputeNumber: string;
  orderId: string;
  reason: string;
  description: string;
  claimedAmount: number | null;
  status: string;
  evidence: { id: string; filename: string | null; addedByType: string; addedAt: string }[];
  responses: {
    id: string;
    authorType: string;
    body: string;
    proposedResolution: string | null;
    at: string;
  }[];
  resolution: {
    outcome: string;
    note: string | null;
    refundAmount: number | null;
    decidedAt: string | null;
  } | null;
  /** Whether it can still be answered or withdrawn — the server's answer. */
  isLive: boolean;
  openedAt: string;
}
