import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

export function getWishlist() {
  return api.get(ENDPOINTS.customer.wishlist.base);
}

export function addToWishlist({ productId, note }) {
  return api.post(ENDPOINTS.customer.wishlist.base, { productId, note });
}

export function removeFromWishlist(productId) {
  return api.delete(ENDPOINTS.customer.wishlist.byProductId(productId));
}

export function getWishlistStatus(productId) {
  return api.get(ENDPOINTS.customer.wishlist.status(productId)).then((data) => data.saved);
}

export function moveToCart({ productId, quantity = 1 }) {
  return api
    .post(ENDPOINTS.customer.wishlist.moveToCart(productId), { quantity })
    .then((data) => data.cart);
}
