/**
 * The same product, seen from the other side of the marketplace.
 *
 * A product is ONE record with a `channels` list — `['B2C']`, `['B2B']` or
 * both — and both views are that same record at the same id. So the retail
 * page and the wholesale page for a dual-channel product are
 * `/products/:id` and `/b2b/products/:id` with the SAME id: crossing between
 * them is navigation, needs no lookup, and cannot land on a different product.
 *
 * `channels` is part of the frozen product contract and is returned by both
 * `GET /catalog/products/:id` and `GET /customer/b2b/products/:id`, so whether
 * the counterpart exists is read from the product already on the page — no
 * extra request, no new endpoint, and nothing hardcoded.
 *
 * Visibility still belongs to the server: it decides what each channel may
 * show, and answers 404 for a listing that is not offered there. These helpers
 * only decide whether to OFFER the link.
 */

const CHANNEL = Object.freeze({ retail: 'B2C', wholesale: 'B2B' });

/** Is this product also listed for wholesale? */
export const hasWholesaleListing = (product) => Boolean(product?.channels?.includes(CHANNEL.wholesale));

/** Is this product also sold on the retail storefront? */
export const hasRetailListing = (product) => Boolean(product?.channels?.includes(CHANNEL.retail));

/** The same product's wholesale page. */
export const wholesalePath = (product) => `/b2b/products/${product.id}`;

/** The same product's retail page. */
export const retailPath = (product) => `/products/${product.id}`;
