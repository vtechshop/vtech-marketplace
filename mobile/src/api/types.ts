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
  media: ProductMedia[];
  channels: Channel[];
  b2c: B2CPricing | null;
  b2b: B2BPricing | null;
  status: string | null;
  publishedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CategoryNode {
  id: string;
  name: string;
  slug: string;
  path?: string;
  depth?: number;
  productCount?: number;
}

/**
 * A sponsored placement.
 *
 * Travels in `meta.sponsored`, never inside the organic `data` array. The
 * `placementToken` is minted and signed by the SERVER; the app returns it
 * verbatim when reporting an impression or click and can neither read nor
 * forge it (Phase P11).
 */
export interface SponsoredPlacement {
  placementToken: string;
  product: ProductDTO;
  slot: number;
}

/* ========================================================================== *
 * Cart and orders
 * ========================================================================== */

export interface CartLine {
  productId: string;
  name: string;
  sku: string | null;
  image: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  /** The server's verdict. AVAILABLE, OUT_OF_STOCK, PRICE_CHANGED, REMOVED… */
  status: string;
  availableQuantity?: number;
}

export interface CartTotals {
  subtotal: number;
  tax: number;
  delivery: number;
  grandTotal: number;
}

export interface CartDTO {
  lines: CartLine[];
  totals: CartTotals;
  summary: { itemCount: number; unavailableCount: number };
  limits: { maxLines: number; maxQuantityPerLine: number };
}

export interface OrderItem {
  product: string;
  name: string;
  sku: string | null;
  image: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  taxAmount: number;
  lineTotal: number;
}

export interface OrderDTO {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  channel: Channel;
  items: OrderItem[];
  totals: CartTotals;
  createdAt: string;
  statusHistory?: { status: string; at: string; note?: string | null }[];
  fulfillment?: { shippedAt?: string | null; deliveredAt?: string | null };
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
}

export interface AddressDTO {
  id: string;
  label: string | null;
  type: string;
  recipientName: string;
  recipientPhone: string;
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  country: string;
  pincode: string;
  isDefault: boolean;
}

/* ========================================================================== *
 * Payment
 * ========================================================================== */

export interface PaymentAttempt {
  paymentId: string;
  provider: string;
  status: string;
  amount: number;
  currency: string;
  redirectUrl?: string | null;
  /** Present only when the gateway needs the client to carry something back. */
  providerPayload?: Record<string, unknown>;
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

export interface RFQDTO {
  id: string;
  rfqNumber: string;
  status: string;
  lines: { product: string; name?: string; quantity: number }[];
  createdAt: string;
  expiresAt?: string | null;
}

export interface QuotationDTO {
  id: string;
  quotationNumber: string;
  status: string;
  rfq: string;
  seller: string;
  version: number;
  lines: { product: string; name?: string; quantity: number; unitPrice: number }[];
  totals: CartTotals;
  terms?: {
    deliveryDays?: number | null;
    paymentTerms?: string | null;
    validUntil?: string | null;
  };
  createdAt: string;
}

/* ========================================================================== *
 * Vendor
 * ========================================================================== */

export interface InventoryDTO {
  product: string;
  productName?: string;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold?: number | null;
}

export interface SellerBalanceDTO {
  held: number;
  payable: number;
  processing: number;
  lifetimeGross: number;
  lifetimePaid: number;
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
}

export interface CommissionDTO {
  id: string;
  amount: number;
  status: string;
  orderNumber?: string | null;
  createdAt: string;
  approvedAt?: string | null;
}
