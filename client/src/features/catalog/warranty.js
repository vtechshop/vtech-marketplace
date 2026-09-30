/**
 * A product's warranty, in words.
 *
 * The data is the seller's (`{ months, provider, coverage }`) and nothing here
 * adds to it: no warranty in, no warranty out — the caller decides how to say
 * "none", and nothing is ever assumed for a product that does not state one.
 */

export const WARRANTY_PROVIDER_LABELS = Object.freeze({
  MANUFACTURER: 'Manufacturer',
  SELLER: 'Seller',
});

/** 12 → "1 year", 18 → "18 months". */
export function warrantyPeriod(months) {
  if (!months) return null;
  if (months % 12 === 0) {
    const years = months / 12;
    return `${years} year${years === 1 ? '' : 's'}`;
  }
  return `${months} month${months === 1 ? '' : 's'}`;
}

/** "1 year warranty", or null when the product states none. */
export function warrantyLabel(warranty) {
  const period = warrantyPeriod(warranty?.months);
  return period ? `${period} warranty` : null;
}

/** "Manufacturer", "Seller", or null. */
export function warrantyProvider(warranty) {
  return warranty?.months ? (WARRANTY_PROVIDER_LABELS[warranty.provider] ?? null) : null;
}
