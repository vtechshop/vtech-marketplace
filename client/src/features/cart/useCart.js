import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/useAuth';
import * as cartApi from './cart.api';

/**
 * Cart data hooks.
 *
 * Every mutation writes the server's returned cart straight into the cache with
 * `setQueryData` rather than invalidating and refetching. The response IS the
 * complete new cart — including a repriced subtotal and any line that has since
 * become unavailable — so a refetch would be a second round trip for data
 * already in hand.
 *
 * The query is disabled while signed out: a cart belongs to an account in this
 * phase, and firing it anonymously would 401 on every page load.
 */

export const cartKeys = { all: ['cart'] };

export function useCart() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: cartKeys.all,
    queryFn: cartApi.getCart,
    enabled: isAuthenticated,
  });
}

function useCartMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSuccess: (cart) => queryClient.setQueryData(cartKeys.all, cart),
  });
}

export const useAddToCart = () => useCartMutation(cartApi.addItem);
export const useUpdateCartItem = () => useCartMutation(cartApi.updateItem);
export const useRemoveCartItem = () => useCartMutation(cartApi.removeItem);
export const useClearCart = () => useCartMutation(cartApi.clearCart);

/** Badge count for the header. Zero while signed out. */
export function useCartCount() {
  const { data } = useCart();
  return data?.summary?.totalQuantity ?? 0;
}
