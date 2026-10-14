import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import type { CartDTO } from '../../api/types';
import { commerceKeys } from './useCommerce';

/**
 * The number on the cart tab.
 *
 * Shares `commerceKeys.cart` with `useCart()` deliberately: TanStack Query
 * dedupes by key, so the tab bar and the cart screen mounting together issue
 * ONE request, not two. Giving the badge its own key would double every cart
 * fetch in the app (Phase P20 — avoid duplicate requests).
 *
 * Returns 0 rather than throwing for a signed-out user; the tab bar is not a
 * place to surface an error.
 */
export function useCartBadge(): number {
  const { isAuthenticated } = useAuth();

  const { data } = useQuery({
    queryKey: commerceKeys.cart,
    enabled: isAuthenticated,
    queryFn: ({ signal }) => api.get<{ cart: CartDTO }>(ENDPOINTS.customer.cart.base, { signal }),
    staleTime: 0,
    retry: false,
  });

  return cartBadgeCount(data?.cart);
}

/**
 * The number on the cart — the website's `useCartCount`
 * (`features/cart/useCart.js`): the SERVER's `summary.totalQuantity`.
 *
 * UNITS, not lines: two of one product is 2. It is the server's own total and
 * nothing is added up here. No cart, or an empty one, is 0 — and the tab shows
 * no badge at all for 0.
 */
export function cartBadgeCount(cart: Pick<CartDTO, 'summary'> | null | undefined): number {
  return cart?.summary?.totalQuantity ?? 0;
}

export default useCartBadge;
