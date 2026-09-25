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

/**
 * The published unit price that applies to a quantity: the tier whose band
 * holds it, or the base wholesale price when no tier does. DISPLAY only, like
 * everything in this file — it is the supplier's published position, the
 * starting point of a quotation, and nothing is ever charged from it.
 *
 * @returns {{ unitPrice: number|null, tier: object|null }}
 */
export function publishedPriceFor(b2b, quantity) {
  if (!b2b) return { unitPrice: null, tier: null };
  const tier =
    (b2b.tierPrices ?? []).find(
      (band) => quantity >= band.minQuantity && (band.maxQuantity == null || quantity <= band.maxQuantity),
    ) ?? null;
  return { unitPrice: tier?.unitPrice ?? b2b.wholesalePrice ?? null, tier };
}

/** "5 – 9" or "20+", for a published price band. */
export function tierRange(tier) {
  return tier.maxQuantity != null ? `${tier.minQuantity} – ${tier.maxQuantity}` : `${tier.minQuantity}+`;
}

/** "piece" and "pieces", from the listing's own unit — never invented. */
export function unitLabel(b2b, count = 1) {
  const unit = b2b?.moqUnit || 'unit';
  return count === 1 || unit.endsWith('s') ? unit : `${unit}s`;
}

/**
 * The categories a set of wholesale listings sits in, grouped under their
 * parent category, with how many of those listings each holds.
 *
 * Built from two real sources: the listings themselves (which category each
 * one is in) and the flat category list (names and parents). The wholesale
 * catalogue filters on a listing's OWN category, so only categories that hold
 * a listing are offered as filters. A parent appears as the group's heading —
 * with its full path, so the nesting reads — never as a filter that would
 * return nothing.
 *
 * @param {object[]} products  wholesale ProductDTOs
 * @param {object[]} categories the flat list from `GET /catalog/categories`
 * @returns {{ id: string|null, name: string, children: {id: string, name: string, count: number}[] }[]}
 */
export function groupWholesaleCategories(products, categories) {
  const byId = new Map((categories ?? []).map((category) => [category.id, category]));
  const counts = new Map();
  for (const product of products ?? []) {
    if (product.category) counts.set(product.category, (counts.get(product.category) ?? 0) + 1);
  }

  // `ancestors` arrives as `{ id, name, slug }` entries, root first.
  const pathOf = (category) =>
    [
      ...(category.ancestors ?? [])
        .map((ancestor) => (typeof ancestor === 'string' ? byId.get(ancestor)?.name : ancestor?.name))
        .filter(Boolean),
      category.name,
    ].join(' › ');

  const groups = new Map();
  for (const [id, count] of counts) {
    const category = byId.get(id);
    if (!category) continue;
    const parent = category.parentId ? byId.get(category.parentId) : null;
    const key = parent?.id ?? '__top';
    if (!groups.has(key)) {
      groups.set(key, { id: parent?.id ?? null, name: parent ? pathOf(parent) : 'More categories', children: [] });
    }
    groups.get(key).children.push({ id, name: category.name, count });
  }

  for (const group of groups.values()) group.children.sort((a, b) => a.name.localeCompare(b.name));
  return [...groups.values()].sort((a, b) => {
    if (a.id === null) return 1;
    if (b.id === null) return -1;
    return a.name.localeCompare(b.name);
  });
}
