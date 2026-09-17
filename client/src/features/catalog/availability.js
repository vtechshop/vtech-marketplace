/**
 * Stock, as the storefront is allowed to show it.
 *
 * The server sends a BAND beside each product — `{ inStock, tracked, lowStock,
 * availabilityBand }` — never a count. That is deliberate on the server's side
 * (a competitor should not be able to read a seller's stock off a public page),
 * so nothing here tries to recover a number: "Only a few left" is as precise as
 * the storefront gets.
 *
 * Untracked stock arrives without a band and with `inStock: true`. A product
 * the response says nothing about (`availability` missing) gets no label and
 * blocks nothing — silence is not evidence that it is sold out.
 *
 * None of this decides whether an order goes through. Checkout reserves stock
 * atomically on the server and refuses what it cannot hold; what is shown here
 * can be stale by the time somebody clicks.
 */

export const STOCK = {
  OUT_OF_STOCK: 'OUT_OF_STOCK',
  LOW: 'LOW',
  IN_STOCK: 'IN_STOCK',
};

export const STOCK_LABELS = {
  [STOCK.OUT_OF_STOCK]: 'Out of stock',
  [STOCK.LOW]: 'Only a few left',
  [STOCK.IN_STOCK]: 'In stock',
};

/** One of STOCK, or null when the server reported nothing. */
export function stockState(availability) {
  if (!availability) return null;
  if (availability.inStock === false) return STOCK.OUT_OF_STOCK;
  if (availability.availabilityBand === STOCK.LOW) return STOCK.LOW;
  return STOCK.IN_STOCK;
}

export const isOutOfStock = (availability) => stockState(availability) === STOCK.OUT_OF_STOCK;
