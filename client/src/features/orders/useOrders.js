import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { cartKeys } from '@/features/cart/useCart';
import { catalogKeys } from '@/features/catalog/useCatalog';

/**
 * Checkout and order hooks.
 *
 * Nothing here computes money. The checkout summary arrives fully priced from
 * the server and is rendered as-is; placing an order sends an address id and a
 * note and nothing else. A client that could propose a total is a client that
 * will eventually be made to (master spec rule 11).
 */

export const orderKeys = {
  all: ['orders'],
  list: (params) => ['orders', 'list', params],
  detail: (orderId) => ['orders', 'detail', orderId],
  checkoutSummary: ['orders', 'checkout-summary'],
  paymentOptions: (orderId) => ['orders', 'payment-options', orderId],
};

/**
 * Priced by the server, recomputed on every open.
 *
 * `splitBySeller`: this client can pay for a multi-seller checkout (one
 * payment, an order per seller), so the server may offer one instead of
 * refusing a mixed cart — when the platform allows it (`multiSellerCheckout`
 * in the answer). Placement sends the same flag (`usePlaceOrder`).
 */
export function useCheckoutSummary() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: orderKeys.checkoutSummary,
    queryFn: () => api.get(ENDPOINTS.customer.orders.checkoutSummary, { params: { splitBySeller: true } }),
    enabled: isAuthenticated,
    // Prices and availability move; a stale summary would mislead at the worst
    // possible moment.
    staleTime: 0,
    // Nothing is kept once the checkout closes. The next open prices the cart as
    // it is then — and after an order there is no cart left to have priced.
    gcTime: 0,
    retry: false,
  });
}

export function useOrders(params = { page: 1, limit: 10 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: orderKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.customer.orders.base, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

export function useOrder(orderId) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: orderKeys.detail(orderId),
    queryFn: () => api.get(ENDPOINTS.customer.orders.byId(orderId)),
    enabled: isAuthenticated && Boolean(orderId),
  });
}

export function usePlaceOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    // `{ order }` for one seller; `{ order: null, checkout, orders }` for several.
    mutationFn: (payload) => api.post(ENDPOINTS.customer.orders.base, { ...payload, splitBySeller: true }),
    /**
     * A refusal means something the page was showing is no longer true —
     * usually stock that ran out after it loaded. Refetch the cart and the
     * catalogue so the item is labelled as it now stands. The error itself is
     * left untouched for the page to show: the server's reason is the answer.
     */
    onError: () => {
      queryClient.invalidateQueries({ queryKey: cartKeys.all });
      queryClient.invalidateQueries({ queryKey: catalogKeys.all });
    },
    onSuccess: () => {
      // The cart was emptied server-side in the same transaction, and the
      // order list now has one more entry.
      queryClient.setQueryData(cartKeys.all, undefined);
      queryClient.invalidateQueries({ queryKey: cartKeys.all });
      // Every order query EXCEPT the checkout summary. Its key also starts with
      // ['orders'], and the checkout page is still on screen when this runs, so
      // invalidating it refetched a summary of the cart the server had just
      // emptied — a request that can only answer 400 "Your cart is empty", 58ms
      // after the order was created. Checkout is complete; the summary is
      // dropped when the page closes (`gcTime: 0` in useCheckoutSummary).
      queryClient.invalidateQueries({
        queryKey: orderKeys.all,
        predicate: (query) => query.queryKey[1] !== orderKeys.checkoutSummary[1],
      });
    },
  });
}

/**
 * How this order can be paid, as the SERVER sees it.
 *
 * The payment page renders this list and nothing else — in particular it never
 * decides for itself that cash on delivery is allowed. `staleTime: 0`: the
 * answer depends on settings an administrator can change at any moment.
 */
export function usePaymentOptions(orderId, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: orderKeys.paymentOptions(orderId),
    queryFn: () => api.get(ENDPOINTS.customer.orders.paymentOptions(orderId)),
    enabled: isAuthenticated && Boolean(orderId) && enabled,
    staleTime: 0,
    retry: false,
  });
}

/**
 * Choose cash on delivery for an order. No body: the server reads the amount,
 * the stock and the eligibility from the order itself.
 */
export function useConfirmCashOnDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (orderId) => api.post(ENDPOINTS.customer.orders.cashOnDelivery(orderId), {}),
    onSuccess: (data, orderId) => {
      queryClient.setQueryData(orderKeys.detail(orderId), (previous) => ({ ...previous, order: data.order }));
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
    },
  });
}

export function useCancelOrder() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ orderId, reason }) =>
      api.post(ENDPOINTS.customer.orders.cancel(orderId), { reason }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orderKeys.all }),
    // Refused: the order is not what this page believed. Read it again.
    onError: () => queryClient.invalidateQueries({ queryKey: orderKeys.all }),
  });
}

/**
 * PHASE O — the retail buyer confirms they received their order.
 *
 * DELIVERED is the event settlement listens for. Until this existed, a retail
 * order could be paid and shipped and then sit in SHIPPED for ever: the seller
 * was never credited and any affiliate commission never became payable.
 */
export function useConfirmDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ orderId, note }) =>
      api.post(ENDPOINTS.customer.orders.confirmDelivery(orderId), { note }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orderKeys.all }),
  });
}

/**
 * Payment moved to `@/features/payments/usePayments` in Phase E.
 *
 * There was a `useInitiatePayment` here while payment was an unbuilt seam. It
 * is gone rather than kept as an alias: two hooks that both open a payment is
 * how a customer ends up with two attempts, and a deprecated one left in place
 * is a hook somebody will import next month.
 */
