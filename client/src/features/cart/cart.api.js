import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Cart API wrappers.
 *
 * Every call returns the WHOLE recomputed cart, so the client never merges a
 * partial response into local state. It also never sends a price: the request
 * carries a product id and a quantity, and the server decides the rest
 * (master spec rule 11).
 */

export function getCart() {
  return api.get(ENDPOINTS.customer.cart.base).then((data) => data.cart);
}

export function addItem({ productId, quantity = 1 }) {
  return api.post(ENDPOINTS.customer.cart.items, { productId, quantity }).then((data) => data.cart);
}

export function updateItem({ itemId, quantity }) {
  return api
    .patch(ENDPOINTS.customer.cart.itemById(itemId), { quantity })
    .then((data) => data.cart);
}

export function removeItem(itemId) {
  return api.delete(ENDPOINTS.customer.cart.itemById(itemId)).then((data) => data.cart);
}

export function clearCart() {
  return api.delete(ENDPOINTS.customer.cart.base).then((data) => data.cart);
}
