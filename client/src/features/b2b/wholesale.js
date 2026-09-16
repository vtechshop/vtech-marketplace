/**
 * The lowest unit price a wholesale listing publishes — for DISPLAY only.
 *
 * "From ₹X" on a card or in the RFQ picker, nothing more. What a buyer actually
 * pays is negotiated on the quotation and resolved server-side at order
 * conversion; nothing charges from this number.
 *
 * Kept out of the component files so they export components only, which is what
 * lets fast refresh keep their state.
 */
export function lowestWholesalePrice(b2b) {
  if (!b2b) return null;
  const prices = [b2b.wholesalePrice, ...(b2b.tierPrices ?? []).map((tier) => tier.unitPrice)]
    .filter((price) => price != null);
  return prices.length > 0 ? Math.min(...prices) : null;
}
