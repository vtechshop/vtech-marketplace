/**
 * ==========================================================================
 *  SERVER DTO TYPES  (Phase P3)
 * ==========================================================================
 *
 * TypeScript mirrors of what the backend actually returns, transcribed from
 * `productService.toContractShape()` and the model `toXJSON()` projections
 * rather than guessed from screens.
 *
 * THESE ARE DESCRIPTIONS, NOT RULES.
 *
 * Nothing here re-implements a server decision. Where the server sends a
 * capability flag — `canCancel`, `canConfirmDelivery`, `sellable` — the type
 * carries it and the UI obeys it. The app never computes such a flag itself:
 * duplicating the order state machine in a client is how a Cancel button
 * appears on an order that cannot be cancelled, and how two clients start
 * disagreeing about the same order (Phase P3).
 *
 * ---------------------------------------------------------------------------
 * MONEY IS ALWAYS AN INTEGER NUMBER OF PAISE
 * ---------------------------------------------------------------------------
 * Every amount below is minor units, exactly as the server stores it. The app
 * formats for display and never does arithmetic on it — see `lib/money.ts`.
 */

export type Channel = 'B2C' | 'B2B';

export interface Paginated<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

/* ========================================================================== *
 * Catalogue
 * ========================================================================== */

export interface ProductMedia {
  url: string;
  publicId: string | null;
  kind: string;
  alt: string | null;
  position: number;
  visibility: 'PUBLIC' | 'PRIVATE';
}

export interface B2CPricing {
  mrp: number | null;
  retailPrice: number | null;
  offerPrice: number | null;
  taxRateBasisPoints: number;
  minimumOrderQuantity: number;
  unit: string | null;
  deliveryAvailable: boolean;
  deliveryChargeMinor: number;
  freeDeliveryThresholdMinor: number | null;
  estimatedDeliveryDays: number | null;
  packSize: number;
  /** After-sale terms — `product.service.js` `b2cShape`. */
  returnAvailable: boolean;
  replacementAvailable: boolean;
  refundAvailable: boolean;
  returnWindowDays: number;
}

export interface B2BPricing {
  wholesalePrice: number | null;
  moq: number | null;
  taxRateBasisPoints: number;
  unit: string | null;
  tierPrices?: { minQuantity: number; maxQuantity: number | null; unitPrice: number }[];
}

/**
 * The public product boundary.
 *
 * `b2b` is null for a retail shopper and `b2c` is null for a wholesale one —
 * the server scopes by channel, so wholesale pricing is not merely hidden by
 * the UI, it is absent from the response.
 */
export interface ProductDTO {
  id: string;
  seller: string | null;
  name: string | null;
  slug: string | null;
  brand: string | null;
  sku: string | null;
  category: string | null;
  subcategory: string | null;
  description: string | null;
  shortDescription: string | null;
  features: string[];
  specifications: { key: string; value: string; group: string | null }[];
  /** Null when the product carries none. */
  warranty: { months: number; provider: string | null; coverage: string | null } | null;
  media: ProductMedia[];
  channels: Channel[];
  b2c: B2CPricing | null;
  b2b: B2BPricing | null;
  status: string | null;
  publishedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  /**
   * Whether it can be had right now — added beside each storefront product by
   * `storefrontAvailability.service.js`. A BAND, not a count: how many are left
   * is the seller's business. Null or absent when the server did not say.
   */
  availability?: { inStock: boolean; availabilityBand: string | null } | null;
}

/** `search.service.js` `categoryTree`. `productCount` includes the category's descendants. */
export interface CategoryNode {
  id: string;
  name: string;
  slug: string;
  path?: string;
  depth?: number;
  productCount?: number | null;
}

/** `search.service.js` `getFacets` — what the current results can be narrowed by. */
export interface SearchFacets {
  brands: { name: string; count: number }[];
  categories: { id: string; name: string; slug: string; count: number }[];
  priceRange: { min: number | null; max: number | null };
  total: number;
}

/**
 * A sponsored placement.
 *
 * Travels in `meta.sponsored`, never inside the organic `data` array. The
 * `placementToken` is minted and signed by the SERVER; the app returns it
 * verbatim when reporting an impression or click and can neither read nor
 * forge it (Phase P11).
 */
/**
 * `adServing.service.js` — `{ product, isSponsored, placement }`.
 *
 * `placement` is the SIGNED token, as an object. The app hands it back verbatim
 * when it reports an impression or a click and can neither read meaning into it
 * nor forge one: the server recomputes the signature over every field.
 */
export interface PlacementToken {
  campaignId: string;
  productId: string;
  placementId: string;
  expiresAt: number;
  slot: string | number | null;
  signature: string;
}

export interface SponsoredPlacement {
  product: ProductDTO;
  isSponsored: boolean;
  placement: PlacementToken;
}

/* ========================================================================== *
 * Cart and orders
 * ========================================================================== */

/**
 * One cart line — `cart.service.js` `getCart`.
 *
 * `id` IS THE LINE'S OWN ID, and it is what PATCH and DELETE
 * `/customer/cart/items/:itemId` take. `productId` is not interchangeable with
 * it: sending one where the other is expected answers "Cart item not found".
 *
 * The product is nested, and is `null` when it has been withdrawn since it was
 * added — in which case there is no price either.
 */
export interface CartLine {
  id: string;
  productId: string;
  quantity: number;
  minimumQuantity?: number;
  /** The server's verdict, and the only three there are. */
  status: 'AVAILABLE' | 'UNAVAILABLE' | 'BELOW_MINIMUM';
  /** Why it cannot be bought, in the server's words. Null when it can. */
  reason: string | null;
  product: {
    id: string;
    name: string;
    brand: string | null;
    sku: string | null;
    slug: string | null;
    image: string | null;
    mrp: number | null;
    unit: string | null;
    /** The product's own warranty, read live. Null or absent when it states none. */
    warranty?: ProductWarranty | null;
  } | null;
  unitPrice: number | null;
  lineTotal: number | null;
  /**
   * The server's stock band for the line — `storefrontAvailability.service.js`.
   * A band, not a count. Null or absent when the server did not say.
   */
  availability?: { inStock: boolean; availabilityBand: string | null } | null;
  /** Seller 1, 2, … in cart order (available lines only) — a number, never the seller. */
  sellerGroup?: number | null;
}

export interface CartDTO {
  id: string;
  lines: CartLine[];
  /** There is no `totals` on a cart: tax and delivery are priced at checkout. */
  summary: {
    itemCount: number;
    totalQuantity: number;
    subtotal: number;
    unavailableCount: number;
    /** How many sellers the available lines come from. Absent from an older server. */
    sellerCount?: number;
  };
  limits: { maxLines: number; maxQuantityPerLine: number };
}

/** A product's warranty as the catalogue, the cart and an order line carry it. */
export interface ProductWarranty {
  months: number;
  provider: string | null;
  coverage?: string | null;
}

/** What an order — or a priced checkout — comes to. `order.service.js`, `Order.toCustomerJSON`. */
export interface OrderTotals {
  subtotal: number;
  taxTotal: number;
  deliveryTotal: number;
  discountTotal: number;
  grandTotal: number;
}

export interface OrderItem {
  id: string;
  productId: string;
  name: string;
  sku: string | null;
  brand: string | null;
  image: string | null;
  unit: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  taxAmount: number;
  lineTotal: number;
  /** The warranty recorded when this was bought. Null when the product stated none. */
  warranty?: ProductWarranty | null;
  mrp?: number | null;
  /** The tax rate charged on the line, in basis points (1800 is 18%). */
  taxRateBasisPoints?: number;
}

/** The address as the order recorded it when it was placed. */
export interface OrderAddress {
  recipientName?: string | null;
  recipientPhone?: string | null;
  line1?: string | null;
  line2?: string | null;
  landmark?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  pincode?: string | null;
}

/** `Order.toCustomerJSON()` — which is also what a seller's view is built from. */
export interface OrderDTO {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  channel: Channel;
  /** Which method was chosen; for cash on delivery, when the cash was taken. */
  payment: { method: string | null; collectedAt: string | null };
  items: OrderItem[];
  itemCount: number;
  totalQuantity: number;
  totals: OrderTotals;
  /** When the order was placed. Every order view the app is sent carries this; `createdAt` is the administrator's. */
  placedAt: string;
  cancelledAt: string | null;
  cancellationReason: string | null;
  customerNote: string | null;
  shippingAddress: OrderAddress | null;
  /** The order's history. (`statusHistory` is the document's name for it, not the response's.) */
  timeline: { status: string; at: string; note?: string | null }[];
  stockReserved: boolean;
  fulfillment: {
    shipmentCount: number;
    shippedAt: string | null;
    deliveredAt: string | null;
  };
  disputeId: string | null;
  refundedAmount: number;
  /** ISO currency code the order was priced in. */
  currency?: string;
  /** When a refund was asked for, and why — `Order.toCustomerJSON()`. */
  refundRequestedAt?: string | null;
  refundReason?: string | null;
  /** Present on a wholesale order only. */
  b2b: {
    quotationId: string;
    quotationNumber: string | null;
    rfqId: string | null;
    deliveryTerms: string | null;
    deliveryDays: number | null;
    paymentTerms: string | null;
  } | null;
  /**
   * One order of a multi-seller checkout (one payment, an order per seller):
   * which checkout, and which seller's order this is. Null for an order placed
   * on its own; absent from an older server.
   */
  checkout?: OrderCheckoutRef | null;
}

export interface OrderCheckoutRef {
  id: string;
  number: string;
  /** Seller 1, 2, … in cart order — a number, never the seller's identity. */
  sellerIndex: number;
  sellerCount: number;
}

/** `checkoutService.viewForCustomer` — `GET /customer/checkouts/:checkoutId`. */
export interface CheckoutView {
  checkout: {
    id: string;
    checkoutNumber: string;
    orderIds: string[];
    sellerCount: number;
    totals: OrderTotals;
    currency: string;
    placedAt: string;
    /** What one online payment would take now: the orders still waiting. */
    amountDue: number;
    awaitingOrderIds: string[];
    /** COD when every order is cash on delivery. */
    paymentMethod: string | null;
  };
  orders: OrderDTO[];
  paymentRecovery?: PaymentRecovery;
  payment: PaymentDTO | null;
}

/**
 * The order detail envelope.
 *
 * The booleans come from the SERVER. The app renders a Cancel or Confirm
 * delivery button because the server said so, never because it worked out the
 * order's status itself.
 */
export interface OrderDetail {
  order: OrderDTO;
  canCancel: boolean;
  canConfirmDelivery: boolean;
  /** The server's decision on paying this order again. See `PaymentRecovery`. */
  paymentRecovery?: PaymentRecovery;
  /**
   * The 7-day replacement window and, per line, whether a replacement may be
   * asked for. `null` for a wholesale order; absent from an older server.
   */
  replacement?: OrderReplacement | null;
}

/** Why a replacement cannot be requested — `NOT_ALLOWED_REASONS` on the server. */
export type ReplacementNotAllowedReason =
  | 'NOT_RETAIL'
  | 'NOT_DELIVERED'
  | 'DISPUTE_OPEN'
  | 'ORDER_NOT_ELIGIBLE'
  | 'WINDOW_EXPIRED'
  | 'ALREADY_REQUESTED';

/** `replacement.service.js` `viewForCustomerOrder`. Every decision is the server's. */
export interface OrderReplacement {
  /** Last instant a request is accepted (23:59:59.999 IST on delivery day + 7), or null. */
  windowEndsAt: string | null;
  expired: boolean;
  eligibleNow: boolean;
  notAllowedReason: ReplacementNotAllowedReason | null;
  photoUpload: { available: boolean; maxPhotos: number };
  items: {
    itemId: string;
    canRequest: boolean;
    requestId: string | null;
    status: string | null;
    notAllowedReason: ReplacementNotAllowedReason | null;
  }[];
}

/**
 * May this order be paid again? `paymentRecovery.service.js`.
 *
 * Worked out by the server from the whole attempt history and the gateway's own
 * answer, and enforced when a payment is started.
 */
export type RetryBlockReason =
  | 'ORDER_NOT_PAYABLE'
  | 'ATTEMPT_IN_PROGRESS'
  | 'PAYMENT_CAPTURED'
  | 'PAYMENT_REFUNDED'
  | 'PAYMENT_UNRESOLVED'
  | 'GATEWAY_UNAVAILABLE'
  | 'RECONCILIATION_REQUIRED'
  | 'HISTORY_UNAVAILABLE';

export interface PaymentRecovery {
  retryEligible: boolean;
  retryBlockReason: RetryBlockReason | null;
  /** The order has an attempt whose gateway must confirm what became of it. */
  requiresGatewayConfirmation: boolean;
}

export interface AddressDTO {
  id: string;
  label: string | null;
  type: string;
  recipientName: string;
  recipientPhone: string;
  line1: string;
  line2?: string | null;
  landmark?: string | null;
  city: string;
  state: string;
  country: string;
  pincode: string;
  isDefault: boolean;
}

/* ========================================================================== *
 * Payment
 * ========================================================================== */

/** INITIATED and PENDING are in flight; the rest are settled. `constants/status.js`. */
export type PaymentStatus = 'INITIATED' | 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDED';

/**
 * What Razorpay Standard Checkout opens with — `razorpay.provider.js`
 * `checkoutParams`. Present only on a live attempt.
 *
 * PUBLIC VALUES, ALL FROM THE SERVER: the publishable key id, the order the
 * server opened, its amount in paise and currency, and the buyer's own prefill.
 * The app never builds, changes or guesses any of them.
 */
export interface RazorpayCheckoutDetails {
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
  name?: string;
  description?: string;
  prefill?: { name?: string; email?: string; contact?: string };
}

/**
 * What opening an attempt answers with — `payment.service.js` `initiate`.
 *
 * Note `paymentId`: this is the ONE place the id travels under that name. Every
 * later read of the same payment calls it `id` (see `PaymentDTO`).
 */
export interface PaymentAttempt {
  paymentId: string;
  provider: string;
  status: PaymentStatus;
  amount: number;
  currency: string;
  /** A hosted payment page, when the provider has one. Null when it does not. */
  redirectUrl: string | null;
  expiresAt: string | null;
  /** Null for a provider with no client checkout (the mock). */
  checkout?: RazorpayCheckoutDetails | null;
  reused: boolean;
}

/** A payment as the buyer may read it — `Payment.toCustomerJSON()`. */
export interface PaymentDTO {
  id: string;
  orderId: string;
  amount: number;
  currency: string;
  provider: string;
  method: string | null;
  status: PaymentStatus;
  redirectUrl: string | null;
  expiresAt: string | null;
  reference: string | null;
  failure: { code: string; message: string | null } | null;
  attempt: number;
  /** `paymentService.customerView`: live Razorpay attempts only, otherwise null. */
  checkout?: RazorpayCheckoutDetails | null;
}

/** `cashOnDelivery.service.js` `paymentOptions` — how THIS order may be paid. */
export interface PaymentOptions {
  orderId: string;
  amount: number;
  currency: string;
  methods: { method: string; available: boolean; reason: string | null }[];
}

/* ========================================================================== *
 * Notifications
 * ========================================================================== */

export interface NotificationDTO {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

/* ========================================================================== *
 * B2B
 * ========================================================================== */

/**
 * A request for quotation — `RFQ.js` `baseJSON`, shared by the buyer's view and
 * the seller's.
 *
 * `status` is one of `RFQ_STATUS` (`constants/status.js`): DRAFT, NEW, VIEWED,
 * CLARIFICATION_REQUESTED, RESPONDING, QUOTED, NEGOTIATING, WITHDRAWN, WON,
 * LOST, EXPIRED, REJECTED. There is no OPEN, SUBMITTED or CLOSED. Whether a
 * request is over is `isTerminal`, which the server works out.
 */
export interface RFQDTO {
  id: string;
  rfqNumber: string;
  status: string;
  lines: {
    id: string;
    productId: string;
    name: string | null;
    sku: string | null;
    quantity: number;
    targetUnitPrice: number | null;
  }[];
  quotationCount: number;
  isTerminal: boolean;
  createdAt: string;
  expiresAt: string | null;
}

/**
 * A quotation — `Quotation.js` `baseJSON`.
 *
 * THE HEADER ONLY. What was actually quoted — the lines, the totals and the
 * terms — lives on a VERSION (`QuotationVersionDTO`), because a quotation is
 * revised and countered and each round is kept. The header carries the current
 * round's `grandTotal` and `validUntil`, and how many rounds there have been.
 */
export interface QuotationDTO {
  id: string;
  quotationNumber: string;
  rfqId: string;
  sellerId?: string;
  status: string;
  versionCount: number;
  validUntil: string | null;
  grandTotal: number;
  /** The supplier has said this is their last offer; it cannot be countered. */
  isFinal: boolean;
  isTerminal: boolean;
  /** The order it became, once accepted. */
  orderId: string | null;
  createdAt: string;
}

/** One round of a quotation — `QuotationVersion.js` `toJSONShape`. */
export interface QuotationVersionDTO {
  id: string;
  quotationId: string;
  version: number;
  /** Who made this round: SELLER (a quote or revision) or BUYER (a counter-offer). */
  authorType: string;
  lines: {
    id: string;
    productId: string;
    name: string | null;
    sku: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }[];
  totals: OrderTotals;
  terms: {
    validUntil: string | null;
    deliveryTerms: string | null;
    deliveryDays: number | null;
    paymentTerms: string | null;
  };
  message: string | null;
  createdAt: string;
}

/**
 * The negotiation on one request — `rfqThread.service.js` `thread`.
 *
 * Quotations are HERE, each with its rounds; an RFQ detail has no top-level
 * `quotations`. `progress.key` is where the negotiation has got to, in the
 * server's own terms (QUOTE_LAPSED when the offer has run out).
 */
export interface RfqThread {
  progress: { key: string };
  primaryQuotationId: string | null;
  quotations: { quotation: QuotationDTO; versions: QuotationVersionDTO[] }[];
  order: { id: string; orderNumber: string } | null;
}

/* ========================================================================== *
 * Vendor
 * ========================================================================== */

/**
 * One stock record in the seller's list — `Inventory.toSellerJSON()`, with
 * `product` replaced by a small object in `vendorInventory.controller.js`.
 *
 * `product` IS AN OBJECT (or null when the product could not be read), never a
 * string — rendering it as text is what crashed the inventory screen. The
 * figures are under `totals`, and whether stock is low or out is the server's
 * own answer.
 */
export interface InventoryDTO {
  id: string;
  productId: string;
  product: { id: string; name: string; sku: string | null; status: string | null; image: string | null } | null;
  trackInventory: boolean;
  lowStockThreshold: number;
  unit: string | null;
  totals: { onHand: number; reserved: number; available: number };
  isLowStock: boolean;
  isOutOfStock: boolean;
}

/** A consignment — `Shipment.js` `baseJSON`. Not dispatched until `dispatchedAt` is set. */
export interface ShipmentDTO {
  id: string;
  shipmentNumber: string;
  orderId: string;
  status: string;
  carrier: string | null;
  trackingReference: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
}

/**
 * The seller's balance — `SellerBalance.toSellerJSON()`.
 *
 * `available` is what can be asked for now (never negative); `payable` is the
 * raw figure and can be below zero when refunds exceed earnings, in which case
 * `recoverable` says by how much. The lifetime figures are nested.
 */
export interface SellerBalanceDTO {
  currency: string;
  held: number;
  payable: number;
  available: number;
  recoverable: number;
  processing: number;
  lifetime: { gross: number; fees: number; reversed: number; paid: number; net: number };
}

/* ========================================================================== *
 * Affiliate
 * ========================================================================== */

export interface AffiliateProfileDTO {
  id: string;
  displayName: string;
  referralCode: string;
  referralUrl: string | null;
  status: string;
  commissionRateBasisPoints?: number;
  clickCount: number;
  /** The affiliate's own totals, kept by the server — `AffiliateProfile.toOwnerJSON()`. */
  stats: {
    referrals: number;
    conversions: number;
    pendingAmount: number;
    approvedAmount: number;
    payableAmount: number;
    paidAmount: number;
    reversedAmount: number;
  };
}

/** `Commission.toAffiliateJSON()`. */
export interface CommissionDTO {
  id: string;
  /** What was earned before anything was taken back. */
  amount: number;
  reversedAmount: number;
  /** What it is worth now: `amount` less what was reversed. This is the figure to show. */
  netAmount: number;
  status: string;
  orderNumber?: string | null;
  createdAt: string;
  approvedAt?: string | null;
}
