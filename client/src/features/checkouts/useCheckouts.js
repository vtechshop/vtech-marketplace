import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { orderKeys } from '@/features/orders/useOrders';
import { paymentKeys } from '@/features/payments/usePayments';

/**
 * A multi-seller checkout: one basket placed at once, paid with ONE payment,
 * made of one order per seller.
 *
 * Every figure and every decision comes from the server, as for an order: what
 * is still due, whether it may be paid again, whether cash on delivery is
 * offered. The page renders it. Mobile has the same hooks
 * (mobile/src/features/commerce/useCommerce.ts).
 */

export const checkoutKeys = {
  all: ['checkouts'],
  detail: (checkoutId) => ['checkouts', 'detail', checkoutId],
  paymentOptions: (checkoutId) => ['checkouts', 'payment-options', checkoutId],
  payments: (checkoutId) => ['checkouts', 'payments', checkoutId],
};

/** `{ checkout, orders, paymentRecovery, payment }`. */
export function useCheckout(checkoutId, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: checkoutKeys.detail(checkoutId),
    queryFn: () => api.get(ENDPOINTS.customer.checkouts.byId(checkoutId)),
    enabled: isAuthenticated && Boolean(checkoutId) && enabled,
    staleTime: 0,
  });
}

/** How this checkout can be paid, as the server sees it. */
export function useCheckoutPaymentOptions(checkoutId, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: checkoutKeys.paymentOptions(checkoutId),
    queryFn: () => api.get(ENDPOINTS.customer.checkouts.paymentOptions(checkoutId)),
    enabled: isAuthenticated && Boolean(checkoutId) && enabled,
    staleTime: 0,
    retry: false,
  });
}

/** Every payment attempt of the checkout, newest first — each group payment once. */
export function useCheckoutPayments(checkoutId, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: checkoutKeys.payments(checkoutId),
    queryFn: async () => (await api.get(ENDPOINTS.customer.checkouts.payments(checkoutId)))?.payments ?? [],
    enabled: isAuthenticated && Boolean(checkoutId) && enabled,
    staleTime: 0,
    retry: false,
  });
}

/** Everything a change to a checkout's payment can make out of date. */
function invalidateAll(queryClient) {
  queryClient.invalidateQueries({ queryKey: checkoutKeys.all });
  queryClient.invalidateQueries({ queryKey: orderKeys.all });
  queryClient.invalidateQueries({ queryKey: paymentKeys.all });
}

/**
 * Open the ONE payment for every order still waiting. `retry: false`, and one
 * idempotency key per visit, for the same reasons as `useInitiatePayment`.
 * Answers `{ payment }` in the same shape as an order's initiation.
 */
export function useInitiateCheckoutPayment() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ checkoutId, method = 'UPI', idempotencyKey }) =>
      api.post(ENDPOINTS.customer.checkouts.payments(checkoutId), { method, idempotencyKey }),
    onSuccess: () => invalidateAll(queryClient),
    onError: () => invalidateAll(queryClient),
  });
}

/** Cash on delivery for every order still waiting — all of them, or none. */
export function useConfirmCheckoutCod() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (checkoutId) => api.post(ENDPOINTS.customer.checkouts.cashOnDelivery(checkoutId), {}),
    onSuccess: () => invalidateAll(queryClient),
    onError: () => invalidateAll(queryClient),
  });
}

/**
 * The checkout, read as ONE order for the payment page: its number, the amount
 * still due, and one status — so the page that pays an order pays a checkout
 * without a second copy of its rules. Derived only from what the server sent.
 *
 *   status          PAYMENT_PENDING while any order still waits to be paid;
 *                   CANCELLED when every order was cancelled; otherwise CONFIRMED
 *   paymentStatus   VERIFIED once nothing is due and an order was paid — for
 *                   cash on delivery, once every order's cash was collected
 *   payment.method  COD when every order is cash on delivery
 */
export function checkoutAsPayable(data) {
  if (!data?.checkout) return null;
  const { checkout, orders = [] } = data;
  const waiting = (checkout.awaitingOrderIds ?? []).length > 0;
  const allCancelled = orders.length > 0 && orders.every((order) => order.status === 'CANCELLED');
  const anyPaid = orders.some((order) => order.paymentStatus === 'VERIFIED');
  const allPaid = orders.length > 0 && orders.every((order) => order.paymentStatus === 'VERIFIED');
  const allCod = orders.length > 0 && orders.every((order) => order.payment?.method === 'COD');
  return {
    id: checkout.id,
    orderNumber: checkout.checkoutNumber,
    channel: 'B2C',
    status: waiting ? 'PAYMENT_PENDING' : allCancelled ? 'CANCELLED' : 'CONFIRMED',
    paymentStatus: allCod ? (allPaid ? 'VERIFIED' : 'PENDING') : !waiting && anyPaid ? 'VERIFIED' : 'PENDING',
    payment: { method: allCod ? 'COD' : null },
    totals: { grandTotal: waiting ? checkout.amountDue : checkout.totals.grandTotal },
    cancelledAt: null,
    cancellationReason: null,
    sellerCount: checkout.sellerCount,
    isCheckout: true,
  };
}
