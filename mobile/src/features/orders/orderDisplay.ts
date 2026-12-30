import { humanise } from '../../ui';
import type { OrderDTO, OrderItem, ProductWarranty } from '../../api/types';

/**
 * ==========================================================================
 *  HOW AN ORDER IS SAID
 * ==========================================================================
 *
 * The words, tones and tracking steps the website uses for an order, so the
 * phone and the browser say the same thing about the same one:
 *
 *   status tone and label   `client/src/features/orders/orderStatus.js`
 *   tracking steps          `client/src/features/orders/trackingSteps.js`
 *   payment method names    `client/src/pages/Orders.jsx`
 *   warranty and stock      `client/src/features/catalog/warranty.js`, `availability.js`
 *
 * NOTHING HERE DECIDES ANYTHING. These read a status the server sent and pick a
 * colour or a label for it. What an order may DO — be cancelled, be confirmed
 * as delivered, be paid for — is never worked out from a status in this file:
 * that arrives as `canCancel` / `canConfirmDelivery` from the server.
 */

/**
 * What the shared order card and order view need from an order — and no more.
 *
 * A shopper's order (`OrderDTO`) satisfies it, and so does a wholesale order or
 * a seller's view of one, which are the same projection with a few fields the
 * other lacks. Asking for the whole of `OrderDTO` would make those callers
 * invent fields their response does not carry.
 */
export type OrderLineView = Pick<
  OrderItem,
  'id' | 'productId' | 'name' | 'sku' | 'image' | 'unit' | 'quantity' | 'unitPrice' | 'lineTotal'
> &
  Partial<Pick<OrderItem, 'brand' | 'lineSubtotal' | 'taxAmount' | 'warranty' | 'mrp' | 'taxRateBasisPoints'>>;

export type OrderView = Pick<
  OrderDTO,
  | 'id'
  | 'orderNumber'
  | 'status'
  | 'paymentStatus'
  | 'channel'
  | 'payment'
  | 'totals'
  | 'placedAt'
  | 'shippingAddress'
  | 'timeline'
> &
  Partial<
    Pick<
      OrderDTO,
      | 'itemCount'
      | 'totalQuantity'
      | 'cancelledAt'
      | 'cancellationReason'
      | 'customerNote'
      | 'stockReserved'
      | 'refundedAmount'
      | 'checkout'
    >
  > & {
    items: OrderLineView[];
    b2b?: { quotationNumber: string | null } | null;
  };

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'brand';

const DANGER = ['CANCELLED', 'REFUNDED', 'DISPUTED'];
const SUCCESS = ['COMPLETED', 'DELIVERED', 'BUYER_CONFIRMED'];
const PENDING = ['PENDING', 'PAYMENT_PENDING', 'REFUND_REQUESTED', 'RETURNED'];

/** The badge colour for an order status. Anything in progress is the brand's. */
export function orderStatusTone(status: string): StatusTone {
  if (DANGER.includes(status)) return 'danger';
  if (SUCCESS.includes(status)) return 'success';
  if (PENDING.includes(status)) return 'warning';
  return 'brand';
}

/** PAYMENT_PENDING → "Payment Pending". */
export const orderStatusLabel = (status: string | null | undefined) => humanise(status);

/** The buyer-facing name of each payment method the server records. */
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  COD: 'Cash on delivery',
  UPI: 'UPI',
  CARD: 'Card',
  NETBANKING: 'Net banking',
  WALLET: 'Wallet',
};

/** Null when the order has no method yet, or one this app has no name for. */
export const paymentMethodLabel = (method: string | null | undefined): string | null =>
  (method && PAYMENT_METHOD_LABELS[method]) || null;

/** 12 Oct 2026 — the day, said the way the storefront says it. */
export function formatDay(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** 12 Oct 2026, 04:15 pm. Empty when the order recorded no time. */
export function formatDayTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return `${formatDay(value)}, ${date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`;
}

/** 1800 basis points → "18%". A display of the server's rate, never a calculation with it. */
export function formatRate(basisPoints: number | null | undefined): string {
  if (!basisPoints) return '0%';
  const percent = basisPoints / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/* ========================================================================== *
 * Warranty and stock — what a line says about itself
 * ========================================================================== */

const WARRANTY_PROVIDER_LABELS: Record<string, string> = {
  MANUFACTURER: 'Manufacturer',
  SELLER: 'Seller',
};

/** "1 year warranty · Manufacturer", or null when the product states none. */
export function warrantyText(warranty: ProductWarranty | null | undefined): string | null {
  const months = warranty?.months;
  if (!months) return null;

  const years = months / 12;
  const period =
    months % 12 === 0
      ? `${years} year${years === 1 ? '' : 's'}`
      : `${months} month${months === 1 ? '' : 's'}`;
  const provider = warranty?.provider ? WARRANTY_PROVIDER_LABELS[warranty.provider] : null;

  return [`${period} warranty`, provider].filter(Boolean).join(' · ');
}

export type StockState = 'OUT_OF_STOCK' | 'LOW' | 'IN_STOCK';

/**
 * The server's stock band, as one of three words. Null when it did not say —
 * in which case nothing is claimed either way.
 */
export function stockState(
  availability: { inStock: boolean; availabilityBand: string | null } | null | undefined,
): StockState | null {
  if (!availability) return null;
  if (availability.inStock === false) return 'OUT_OF_STOCK';
  if (availability.availabilityBand === 'LOW') return 'LOW';
  return 'IN_STOCK';
}

export const STOCK_LABELS: Record<StockState, string> = {
  OUT_OF_STOCK: 'Out of stock',
  LOW: 'Only a few left',
  IN_STOCK: 'In stock',
};

/* ========================================================================== *
 * Tracking
 * ========================================================================== */

/**
 * The road a delivered order travels, in order. The optional stops are shown
 * only when the order's own history recorded them.
 */
const TRACK: { status: string; optional?: boolean }[] = [
  { status: 'PENDING' },
  { status: 'PAYMENT_PENDING' },
  { status: 'PAYMENT_VERIFIED', optional: true },
  { status: 'CONFIRMED' },
  { status: 'PROCESSING' },
  { status: 'PACKED' },
  { status: 'READY_TO_SHIP' },
  { status: 'SHIPPED' },
  { status: 'IN_TRANSIT' },
  { status: 'DELIVERED' },
  { status: 'BUYER_CONFIRMED', optional: true },
  { status: 'COMPLETED', optional: true },
];

const trackIndex = (status: string) => TRACK.findIndex((step) => step.status === status);

export interface TrackingStep {
  status: string;
  state: 'complete' | 'current' | 'upcoming';
  /** Left the road: cancelled, refunded, returned or disputed. */
  offTrack?: boolean;
  at: string | null;
  note: string | null;
}

/**
 * The steps to draw for an order, read from its status and its recorded
 * history — a port of the website's `trackingSteps`, line for line.
 *
 * It changes nothing and asks for nothing. An order that left the road
 * (cancelled, say) shows the stops it reached and then where it ended; the
 * stops it never got to are not drawn as "upcoming", because they are not.
 */
export function trackingSteps(order: Pick<OrderDTO, 'status' | 'timeline'>): TrackingStep[] {
  const timeline = order.timeline ?? [];
  const recorded = new Map<string, (typeof timeline)[number]>();
  for (const event of timeline) {
    if (event?.status) recorded.set(event.status, event);
  }

  const current = trackIndex(order.status);
  const offTrack = current === -1;

  let reached = current;
  if (offTrack) {
    reached = -1;
    for (const event of timeline) reached = Math.max(reached, trackIndex(event?.status));
  }

  const steps: TrackingStep[] = [];
  TRACK.forEach((step, index) => {
    const event = recorded.get(step.status) ?? null;
    if (step.optional && !event && step.status !== order.status) return;

    let state: TrackingStep['state'];
    if (index < reached) state = 'complete';
    else if (index === reached) state = offTrack ? 'complete' : 'current';
    else state = 'upcoming';

    if (offTrack && state === 'upcoming') return;

    steps.push({ status: step.status, state, at: event?.at ?? null, note: event?.note ?? null });
  });

  if (offTrack) {
    const event = recorded.get(order.status) ?? null;
    steps.push({
      status: order.status,
      state: 'current',
      offTrack: true,
      at: event?.at ?? null,
      note: event?.note ?? null,
    });
  }

  return steps;
}
