import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import { commerceKeys } from '../commerce/useCommerce';
import type { CartDTO } from '../../api/types';

/**
 * ==========================================================================
 *  SAVED ITEMS
 * ==========================================================================
 *
 * The same saved list the website shows at `/wishlist`, read and written
 * through the same routes (`/customer/wishlist`). Something saved on a laptop
 * is here on the phone, and the other way round, because there is one list and
 * it lives on the server.
 *
 * THE PRICE IS TODAY'S. A saved item is not a snapshot: the server sends each
 * product's live price with the list, and `available: false` — with no product
 * at all — for one that has since been withdrawn.
 */

/** `wishlist.service.js` `listWishlist`. */
export interface SavedItem {
  id: string;
  productId: string;
  note: string | null;
  savedAt: string;
  /** False once the product is no longer on sale; `product` is then null. */
  available: boolean;
  product: {
    id: string;
    name: string;
    brand: string | null;
    sku: string | null;
    image: string | null;
    price: number | null;
    mrp: number | null;
    minimumQuantity: number;
  } | null;
}

export interface Wishlist {
  items: SavedItem[];
  total: number;
  limits: { maxItems: number };
}

export const wishlistKeys = {
  all: ['wishlist'] as const,
  list: () => [...wishlistKeys.all, 'list'] as const,
  status: (productId: string) => [...wishlistKeys.all, 'status', productId] as const,
};

export function useWishlist() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: wishlistKeys.list(),
    enabled: isAuthenticated,
    queryFn: ({ signal }) => api.get<Wishlist>(ENDPOINTS.customer.wishlist.base, { signal }),
    staleTime: 30_000,
  });
}

/** Whether THIS product is saved — for the toggle on its page. Asked only when signed in. */
export function useSavedStatus(productId: string | undefined) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: wishlistKeys.status(productId ?? ''),
    enabled: isAuthenticated && Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<{ saved: boolean }>(ENDPOINTS.customer.wishlist.status(productId!), { signal }),
    staleTime: 30_000,
    retry: false,
  });
}

export function useSaveItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (productId: string) =>
      api.post<Wishlist>(ENDPOINTS.customer.wishlist.base, { productId }),
    // Saving twice is harmless — the server answers "already in your wishlist"
    // — but nothing is gained by sending it again unasked.
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: wishlistKeys.all }),
  });
}

export function useRemoveSavedItem() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (productId: string) =>
      api.delete<Wishlist>(ENDPOINTS.customer.wishlist.item(productId)),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: wishlistKeys.all }),
  });
}

/**
 * Move a saved item into the cart.
 *
 * The quantity is the product's own minimum, which the list carries. The
 * server adds it to the cart and takes it off the saved list in one step, and
 * refuses — with its reason — if the product can no longer be bought.
 */
export function useMoveToCart() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { productId: string; quantity: number }) =>
      api.post<{ cart: CartDTO }>(ENDPOINTS.customer.wishlist.moveToCart(input.productId), {
        quantity: input.quantity,
      }),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all });
      queryClient.invalidateQueries({ queryKey: commerceKeys.cart });
    },
  });
}
