/**
 * ==========================================================================
 *  MONEY  (display only)
 * ==========================================================================
 *
 * Every amount that crosses the API is an INTEGER NUMBER OF PAISE, exactly as
 * the server stores it. This module formats those integers for a human and
 * does nothing else.
 *
 * THERE IS NO ARITHMETIC HERE, DELIBERATELY.
 *
 * The app never computes a subtotal, a tax, a discount or a grand total. It
 * displays what the server sent. Two reasons, and the second is the one that
 * bites:
 *
 *   1. Floating point. `0.1 + 0.2 !== 0.3`, and a rounding rule implemented
 *      twice is a rounding rule implemented differently.
 *   2. Authority. A total computed on the client is a total the client can be
 *      wrong about — and a checkout screen that shows ₹499 while the server
 *      charges ₹599 is a support ticket at best. The server prices the cart
 *      (`/customer/orders/checkout-summary`) and the app renders the answer.
 */

/**
 * Paise → a readable rupee string.
 *
 * `Intl.NumberFormat` is available in Hermes with the `intl` variant that
 * Expo ships, and it handles the Indian grouping convention (₹1,23,456 rather
 * than ₹123,456) which a hand-rolled formatter reliably gets wrong.
 */
export function formatMoney(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || Number.isNaN(paise)) return '—';

  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(paise / 100);
  } catch {
    // A runtime without full ICU. Correct, just less pretty.
    return `₹${(paise / 100).toFixed(2)}`;
  }
}

/** Compact form for a dense list row, where the decimals add nothing. */
export function formatMoneyShort(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || Number.isNaN(paise)) return '—';
  const rupees = Math.round(paise / 100);
  return `₹${rupees.toLocaleString('en-IN')}`;
}

/**
 * The effective retail price, as the STOREFRONT defines it.
 *
 * Not a calculation — a field selection. The server's storefront query orders
 * and filters by `offerPrice ?? retailPrice`, and this picks the same field so
 * the price on a card matches the price the list was sorted by.
 */
export function effectivePrice(b2c: {
  offerPrice: number | null;
  retailPrice: number | null;
} | null): number | null {
  if (!b2c) return null;
  return b2c.offerPrice ?? b2c.retailPrice;
}

/**
 * Is there a genuine reduction to show?
 *
 * A product listed at its MRP is not on offer, and a "discount" badge on one
 * is the kind of small dishonesty that erodes a storefront.
 */
export function hasDiscount(b2c: { offerPrice: number | null; mrp: number | null } | null): boolean {
  if (!b2c?.offerPrice || !b2c?.mrp) return false;
  return b2c.offerPrice < b2c.mrp;
}

/** Whole-percent discount, for a badge. Display only. */
export function discountPercent(b2c: {
  offerPrice: number | null;
  mrp: number | null;
} | null): number | null {
  if (!hasDiscount(b2c) || !b2c?.mrp || !b2c?.offerPrice) return null;
  return Math.round(((b2c.mrp - b2c.offerPrice) / b2c.mrp) * 100);
}
