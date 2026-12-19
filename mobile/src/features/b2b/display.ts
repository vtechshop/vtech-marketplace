import type { SessionUser } from '../../auth/session';
import type {
  FlatCategory,
  RfqProgress,
  ThreadEvent,
  TierPrice,
  WholesaleProduct,
  WholesaleTerms,
} from './types';

/**
 * ==========================================================================
 *  WORDS FOR WHOLESALE
 * ==========================================================================
 *
 * The website's wording for procurement, in one place, so the list, the request
 * page and the order page say the same thing in the same words as each other —
 * and as the website. Each block names the web module it mirrors; when one
 * changes there, it changes here.
 *
 * The SERVER decides where a request stands (`progress`: a label, a message and
 * who it is waiting on). Nothing here decides anything; it turns what was sent
 * into text.
 */

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info';

const TONES: readonly string[] = ['neutral', 'brand', 'success', 'warning', 'danger', 'info'];

/** A tone the server named, as one the badge has. Unknown reads as neutral. */
export const asTone = (tone: string | null | undefined): Tone =>
  TONES.includes(tone ?? '') ? (tone as Tone) : 'neutral';

/* ========================================================================== *
 * Who may do what — `constants/roles.js` PERMISSIONS
 * ========================================================================== */

export const B2B_PERMISSIONS = {
  quoteRequest: 'b2b:quote:request',
  orderPlace: 'b2b:order:place',
  /** Phase 3. Your own wholesale history — held by customers too (an applicant keeps their past). */
  historyRead: 'b2b:history:read:own',
} as const;

/**
 * Does this account hold a permission?
 *
 * WHAT TO SHOW, never what is allowed: every route behind these checks the
 * permission itself. `permissions` is the server's own list for the account; a
 * session restored from before the server sent it falls back to the role that
 * carries the wholesale permissions.
 */
export function hasPermission(user: SessionUser | null, permission: string): boolean {
  if (!user) return false;
  if (user.permissions) return user.permissions.includes(permission);
  return user.roles.includes('B2B_BUYER') || user.roles.includes('ADMIN');
}

/* ========================================================================== *
 * Statuses — `features/b2b/status.js`, `features/orders/orderStatus.js`,
 * `features/payments/paymentStatus.js`
 * ========================================================================== */

const QUOTE_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Received',
  VIEWED: 'Opened',
  NEGOTIATING: 'Negotiating',
  REVISED: 'Revised',
  ACCEPTED: 'Accepted',
  REJECTED: 'Declined',
  EXPIRED: 'Expired',
  WITHDRAWN: 'Withdrawn',
};

const QUOTE_TONES: Record<string, Tone> = {
  DRAFT: 'neutral',
  SUBMITTED: 'brand',
  VIEWED: 'brand',
  NEGOTIATING: 'warning',
  REVISED: 'warning',
  ACCEPTED: 'success',
  REJECTED: 'danger',
  EXPIRED: 'neutral',
  WITHDRAWN: 'neutral',
};

/** PAYMENT_PENDING → "Payment Pending". The same rule the website uses for every status. */
export function statusLabel(status: string | null | undefined): string {
  return String(status ?? '')
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export const quoteLabel = (status: string) => QUOTE_LABELS[status] ?? statusLabel(status);
export const quoteTone = (status: string): Tone => QUOTE_TONES[status] ?? 'neutral';

/** A quotation that is still an offer — `Quotation.LIVE`. */
export const LIVE_QUOTATION: readonly string[] = ['SUBMITTED', 'VIEWED', 'NEGOTIATING', 'REVISED'];

const ORDER_DANGER = ['CANCELLED', 'REFUNDED', 'DISPUTED'];
const ORDER_SUCCESS = ['COMPLETED', 'DELIVERED', 'BUYER_CONFIRMED'];
const ORDER_PENDING = ['PENDING', 'PAYMENT_PENDING', 'REFUND_REQUESTED', 'RETURNED'];

/** An order's or a shipment's status, in the website's colours. */
export function orderTone(status: string): Tone {
  if (ORDER_DANGER.includes(status)) return 'danger';
  if (ORDER_SUCCESS.includes(status)) return 'success';
  if (ORDER_PENDING.includes(status)) return 'warning';
  return 'brand';
}

export function paymentTone(status: string): Tone {
  if (status === 'PAID') return 'success';
  if (status === 'FAILED') return 'danger';
  if (status === 'INITIATED' || status === 'PENDING') return 'warning';
  return 'neutral';
}

/** The wholesale order list's filter — `pages/b2b/B2BOrders.jsx`. */
export const ORDER_STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'PAYMENT_PENDING', label: 'Awaiting payment' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'READY_TO_SHIP', label: 'Ready to ship' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'REFUND_REQUESTED', label: 'Refund requested' },
  { value: 'DISPUTED', label: 'Disputed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/* ========================================================================== *
 * Disputes — `features/b2b/disputeDisplay.js`
 * ========================================================================== */

export const REASON_LABELS: Record<string, string> = {
  NOT_DELIVERED: 'Never arrived',
  DAMAGED: 'Arrived damaged',
  WRONG_ITEM: 'Wrong item sent',
  QUANTITY_SHORT: 'Short delivery',
  QUALITY: 'Quality problem',
  LATE: 'Delivered late',
  OTHER: 'Other',
};

export const DISPUTE_REASON_OPTIONS = Object.entries(REASON_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const DISPUTE_TONES: Record<string, Tone> = {
  OPEN: 'warning',
  SELLER_RESPONDED: 'brand',
  UNDER_REVIEW: 'brand',
  RESOLVED: 'success',
  REJECTED: 'danger',
  CLOSED: 'neutral',
};

export const disputeTone = (status: string): Tone => DISPUTE_TONES[status] ?? 'neutral';

/* ========================================================================== *
 * The negotiation — `features/b2b/rfq/rfqDisplay.js`
 * ========================================================================== */

/** The list filters. Values match the server's `view` parameter. */
export const VIEW_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'action', label: 'Action required' },
  { value: 'waiting', label: 'Waiting' },
  { value: 'negotiating', label: 'Negotiating' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'completed', label: 'Completed' },
];

export const isView = (value: string | null | undefined) =>
  VIEW_OPTIONS.some((option) => option.value === value);

/** "Your action required" / "Waiting for supplier" / "Completed" — always words. */
export function attentionLabel(progress: RfqProgress | null | undefined): string {
  if (!progress) return '';
  if (progress.attention === 'REQUIRED') return 'Your action required';
  if (progress.attention === 'WAITING') {
    return progress.waitingFor === 'BUYER' ? 'Waiting for buyer' : 'Waiting for supplier';
  }
  return 'Completed';
}

/** The supplier, by name where the server gave one. */
export const supplierLabel = (counterparty: { name: string | null } | null | undefined) =>
  counterparty?.name ? counterparty.name : 'Supplier';

/** Who did something, from the buyer's side. */
export function actorLabel(actor: ThreadEvent['actor']): string {
  if (actor === 'SYSTEM') return 'Marketplace';
  return actor === 'BUYER' ? 'You' : 'Supplier';
}

/** A timeline event's headline, as the buyer reads it. */
export function eventTitle(event: ThreadEvent): string {
  const mine = event.actor === 'BUYER';

  switch (event.kind) {
    case 'REQUESTED':
      return mine ? 'You requested a quotation' : 'Quotation requested';
    case 'QUESTION':
      return mine ? 'You asked a question' : 'Supplier asked a question';
    case 'ANSWER':
      return mine ? 'You answered' : 'Supplier answered';
    case 'QUOTE':
      return mine ? 'You sent a quotation' : 'Quotation received';
    case 'COUNTER':
      return mine ? 'You sent a counter-offer' : 'Supplier sent a counter-offer';
    case 'FINAL':
      return mine ? 'You sent your final offer' : 'Supplier sent a final offer';
    case 'COUNTER_ACCEPTED':
      return 'Supplier accepted your counter-offer';
    case 'ACCEPTED':
      return mine ? 'You accepted the quotation' : 'Buyer accepted the quotation';
    case 'REJECTED':
      return mine ? 'You rejected the quotation' : 'Buyer rejected the quotation';
    case 'QUOTE_WITHDRAWN':
      return 'Supplier withdrew the quotation';
    case 'QUOTE_EXPIRED':
      return 'Quotation expired';
    case 'DECLINED':
      return 'Supplier declined the request';
    case 'WITHDRAWN':
      return mine ? 'You withdrew the request' : 'Buyer withdrew the request';
    case 'EXPIRED':
      return 'Request expired';
    case 'ORDER_CREATED':
      return 'Order created';
    default:
      return 'Update';
  }
}

/** The kinds that carry a set of terms. */
export const TERMS_EVENTS: readonly string[] = ['QUOTE', 'COUNTER', 'FINAL', 'COUNTER_ACCEPTED'];

/** What a request is about: "CutMaster Grinder" or "CutMaster Grinder + 2 more". */
export function requestTitle(lines: { name: string | null }[] = []): string {
  if (lines.length === 0) return 'Request';
  const first = lines[0].name ?? 'Product';
  return lines.length > 1 ? `${first} + ${lines.length - 1} more` : first;
}

/** Total units across a set of lines. A count of things, not money. */
export const totalQuantity = (lines: { quantity: number }[] = []) =>
  lines.reduce((sum, line) => sum + (line.quantity ?? 0), 0);

/** The unit's name, pluralised the way the listing is: "piece", "pieces". */
export function unitWord(unit: string | null | undefined, count: number): string {
  const word = unit || 'unit';
  return count === 1 || word.endsWith('s') ? word : `${word}s`;
}

/* ========================================================================== *
 * Dates — as the website writes them
 * ========================================================================== */

/** "12 Oct 2026". */
export function shortDate(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "12 Oct 2026, 4:05 pm". */
export function dateTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** "just now", "5m ago", "3d ago", then the date — `notificationDisplay.js`. */
export function relativeTime(value: string | null | undefined): string {
  if (!value) return '';
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return '';

  const seconds = Math.floor((Date.now() - at) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d ago`;
  return shortDate(value);
}

/* ========================================================================== *
 * Money at the boundary — `lib/money.js`
 * ========================================================================== */

/**
 * Rupees as typed → integer paise. `null` when it is not an amount.
 *
 * The ONE conversion a wholesale form makes: a target price or a counter-offer
 * is typed in rupees and sent in paise. Done on the digits, never by
 * multiplying a float — "90.1" is 9010 paise, not 9009.999….
 */
export function toMinor(input: string | null | undefined): number | null {
  if (input === null || input === undefined || input === '') return null;

  const cleaned = String(input).trim().replace(/,/g, '').replace(/\s/g, '');
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (!match[2] && !match[3])) return null;

  const [, sign, whole = '', fraction = ''] = match;
  if (fraction.length > 2) return null;

  const value = Number(`${whole || '0'}${fraction.padEnd(2, '0')}`);
  if (!Number.isSafeInteger(value)) return null;

  return sign === '-' ? -value : value;
}

/** Integer paise → "92.00", for pre-filling a price box. */
export function fromMinor(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return '';
  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Basis points → "18%" or "12.5%". */
export function formatRate(basisPoints: number | null | undefined): string {
  if (basisPoints === null || basisPoints === undefined) return '—';
  const percent = basisPoints / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

/** Whole units, one or more. `null` when it is not that. */
export function parseQuantity(text: string): number | null {
  const trimmed = String(text).trim();
  return /^[1-9]\d{0,6}$/.test(trimmed) ? Number(trimmed) : null;
}

/** Rupees → paise; `null` when it is not a price above zero. */
export function parsePrice(text: string): number | null {
  const minor = toMinor(text);
  return minor != null && minor > 0 ? minor : null;
}

/* ========================================================================== *
 * Published wholesale terms — `features/b2b/wholesale.js`
 *
 * DISPLAY ONLY, all of it. What a buyer pays is negotiated on the quotation and
 * fixed by the server at order conversion; nothing charges from these numbers.
 * ========================================================================== */

/** The lowest unit price a listing publishes — "From ₹X". */
export function lowestWholesalePrice(b2b: WholesaleTerms | null | undefined): number | null {
  if (!b2b) return null;
  const prices = [b2b.wholesalePrice, ...(b2b.tierPrices ?? []).map((tier) => tier.unitPrice)].filter(
    (price): price is number => price != null,
  );
  return prices.length > 0 ? Math.min(...prices) : null;
}

/** The published unit price that applies to a quantity: its tier, or the base price. */
export function publishedPriceFor(
  b2b: WholesaleTerms | null | undefined,
  quantity: number,
): { unitPrice: number | null; tier: TierPrice | null } {
  if (!b2b) return { unitPrice: null, tier: null };
  const tier =
    (b2b.tierPrices ?? []).find(
      (band) => quantity >= band.minQuantity && (band.maxQuantity == null || quantity <= band.maxQuantity),
    ) ?? null;
  return { unitPrice: tier?.unitPrice ?? b2b.wholesalePrice ?? null, tier };
}

/** "5 – 9" or "20+", for a published price band. */
export function tierRange(tier: TierPrice): string {
  return tier.maxQuantity != null ? `${tier.minQuantity} – ${tier.maxQuantity}` : `${tier.minQuantity}+`;
}

/** "piece" and "pieces", from the listing's own unit — never invented. */
export function unitLabel(b2b: { moqUnit?: string | null } | null | undefined, count = 1): string {
  return unitWord(b2b?.moqUnit, count);
}

/** The first public picture of a listing, or none. */
export function listingImage(product: Pick<WholesaleProduct, 'media'>): string | null {
  return product.media?.find((media) => media.kind === 'IMAGE' && media.visibility !== 'PRIVATE')?.url ?? null;
}

/** Sold on the storefront as well — `features/catalog/crossMode.js`. */
export const hasRetailListing = (product: Pick<WholesaleProduct, 'channels'>) =>
  Boolean(product.channels?.includes('B2C'));

/** "2 years warranty" / "6 months warranty" — `features/catalog/warranty.js`. */
export function warrantyLabel(warranty: WholesaleProduct['warranty']): string | null {
  const months = warranty?.months;
  if (!months) return null;
  if (months % 12 === 0) {
    const years = months / 12;
    return `${years} year${years === 1 ? '' : 's'} warranty`;
  }
  return `${months} month${months === 1 ? '' : 's'} warranty`;
}

const WARRANTY_PROVIDERS: Record<string, string> = { MANUFACTURER: 'Manufacturer', SELLER: 'Seller' };

export const warrantyProvider = (warranty: WholesaleProduct['warranty']) =>
  warranty?.months && warranty.provider ? (WARRANTY_PROVIDERS[warranty.provider] ?? null) : null;

export interface CategoryGroup {
  id: string | null;
  name: string;
  children: { id: string; name: string; count: number }[];
}

/**
 * The categories a set of wholesale listings sits in, grouped under their
 * parent, with how many of those listings each holds.
 *
 * The wholesale catalogue filters on a listing's OWN category, so only
 * categories that hold a listing are offered. A parent is the group's heading —
 * never a filter that would return nothing.
 */
export function groupWholesaleCategories(
  products: Pick<WholesaleProduct, 'category'>[] | undefined,
  categories: FlatCategory[] | undefined,
): CategoryGroup[] {
  const byId = new Map((categories ?? []).map((category) => [category.id, category]));
  const counts = new Map<string, number>();
  for (const product of products ?? []) {
    if (product.category) counts.set(product.category, (counts.get(product.category) ?? 0) + 1);
  }

  // `ancestors` arrives as `{ id, name, slug }` entries, root first.
  const pathOf = (category: FlatCategory) =>
    [
      ...(category.ancestors ?? [])
        .map((ancestor) => (typeof ancestor === 'string' ? byId.get(ancestor)?.name : ancestor?.name))
        .filter(Boolean),
      category.name,
    ].join(' › ');

  const groups = new Map<string, CategoryGroup>();
  for (const [id, count] of counts) {
    const category = byId.get(id);
    if (!category) continue;
    const parent = category.parentId ? byId.get(category.parentId) : null;
    const key = parent?.id ?? '__top';
    if (!groups.has(key)) {
      groups.set(key, { id: parent?.id ?? null, name: parent ? pathOf(parent) : 'More categories', children: [] });
    }
    groups.get(key)!.children.push({ id, name: category.name, count });
  }

  for (const group of groups.values()) group.children.sort((a, b) => a.name.localeCompare(b.name));
  return [...groups.values()].sort((a, b) => {
    if (a.id === null) return 1;
    if (b.id === null) return -1;
    return a.name.localeCompare(b.name);
  });
}

/** http(s) only — a tracking link the supplier typed is not trusted to be one. */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return /^https?:\/\//i.test(value.trim()) ? value.trim() : null;
}
