import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/useAuth';
import { cartKeys } from '@/features/cart/useCart';
import * as wishlistApi from './wishlist.api';

/**
 * Wishlist data hooks.
 *
 * `moveToCart` touches two caches, so it invalidates the wishlist and writes
 * the returned cart directly. Getting that wrong is how a moved item appears in
 * both places at once until the next reload.
 */

export const wishlistKeys = {
  all: ['wishlist'],
  status: (productId) => ['wishlist', 'status', productId],
};

export function useWishlist() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: wishlistKeys.all,
    queryFn: wishlistApi.getWishlist,
    enabled: isAuthenticated,
  });
}

/** Is this product saved? Used by the heart on a product page. */
export function useWishlistStatus(productId) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: wishlistKeys.status(productId),
    queryFn: () => wishlistApi.getWishlistStatus(productId),
    enabled: isAuthenticated && Boolean(productId),
  });
}

function useWishlistMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all });
    },
  });
}

export const useAddToWishlist = () => useWishlistMutation(wishlistApi.addToWishlist);
export const useRemoveFromWishlist = () => useWishlistMutation(wishlistApi.removeFromWishlist);

export function useMoveToCart() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: wishlistApi.moveToCart,
    onSuccess: (cart) => {
      // The item left the wishlist and arrived in the cart — both must move.
      queryClient.setQueryData(cartKeys.all, cart);
      queryClient.invalidateQueries({ queryKey: wishlistKeys.all });
    },
  });
}
