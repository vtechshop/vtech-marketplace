import { getAvailability, getAvailabilityMap } from './inventory.service.js';
import { CHANNELS } from '../constants/status.js';

/**
 * ==========================================================================
 *  STOCK STATE ON THE STOREFRONT
 * ==========================================================================
 *
 * WHAT WAS WRONG
 * --------------
 * A shopper could open a product with nothing in stock, see "Quantity 1" and a
 * live Add to cart button, and only learn the truth at checkout: "does not have
 * enough stock. Only 0 left." No storefront response carried availability at
 * all — while `inventory.service` had exactly the functions for it,
 * `getAvailability` and `getAvailabilityMap`, with no callers anywhere.
 *
 * WHAT THIS DOES
 * --------------
 * Attaches that existing answer to the products the storefront already
 * returns. It adds a sibling `availability` field beside each product; it does
 * not touch the product DTO, which is contract-tested to carry no stock
 * (`product.dto.test.js`, `product.contract.test.js`).
 *
 * A BAND, NEVER A NUMBER
 * ----------------------
 * `availability` is `{ inStock, tracked, lowStock, availabilityBand }` with the
 * band OUT_OF_STOCK / LOW / IN_STOCK — `Inventory.availabilityFor`'s
 * customer-facing view. The exact figure stays private on purpose: a
 * competitor should not be able to read a seller's stock position off a public
 * page. Nothing here reads a bucket directly or adds a number to that shape.
 *
 * NOT A GATE
 * ----------
 * This is information for the shopper. Whether an order can actually be placed
 * is still decided at reservation time, atomically, against live stock — the
 * storefront answer can be stale by the time somebody clicks, and checkout is
 * what stays correct when it is.
 */

/** A list of storefront products, each with its availability. One query. */
export async function withAvailability(products, { channel = CHANNELS.B2C } = {}) {
  if (!Array.isArray(products) || products.length === 0) return products ?? [];

  const map = await getAvailabilityMap(
    products.map((product) => product.id),
    { channel },
  );

  return products.map((product) => ({
    ...product,
    availability: map.get(String(product.id)) ?? null,
  }));
}

/** One storefront product with its availability. */
export async function withAvailabilityOne(product, { channel = CHANNELS.B2C } = {}) {
  if (!product) return product;
  return { ...product, availability: await getAvailability(product.id, { channel }) };
}

/** For a cart: the same map, keyed by product id, for a synchronous view builder. */
export async function availabilityById(productIds, { channel = CHANNELS.B2C } = {}) {
  if (!Array.isArray(productIds) || productIds.length === 0) return new Map();
  return getAvailabilityMap(productIds, { channel });
}

export default { withAvailability, withAvailabilityOne, availabilityById };
