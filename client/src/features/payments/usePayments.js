import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { orderKeys } from '@/features/orders/useOrders';

/**
 * Payment hooks.
 *
 * THE BACKEND IS THE SOURCE OF TRUTH, WITHOUT EXCEPTION
 * ----------------------------------------------------
 * Nothing here decides that a payment succeeded. The UI can show "we are
 * waiting", "the server says paid" or "the server says it failed", and that is
 * the whole vocabulary. Every screen state below is derived from a status the
 * server sent, which is why a refresh, a back button or a reopened tab all land
 * in the right place: the answer was never held in the browser.
 *
 * WHY THE IDEMPOTENCY KEY IS GENERATED HERE
 * -----------------------------------------
 * One key per checkout attempt, held for the life of the page. Resending it —
 * on a double click, a flaky connection, a retry after a timeout — resolves to
 * the SAME payment on the server rather than opening a second one. Generating it
 * inside the mutation would defeat the point: every retry would carry a new key
 * and every retry would be a new payment.
 */

export const paymentKeys = {
  all: ['payments'],
  detail: (paymentId) => ['payments', 'detail', paymentId],
  list: (params) => ['payments', 'list', params],
};

/** A key for one checkout attempt. `crypto.randomUUID` is available everywhere we ship. */
export function newIdempotencyKey() {
  return `pay-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)}`;
}

/**
 * Poll a payment while it is still in flight.
 *
 * `refetchInterval` returns false once the payment reaches a settled state, so
 * a finished payment stops costing requests. A gateway can confirm by webhook
 * before the browser ever comes back, so polling is not redundant with the
 * verify call — it is what makes the flow work when the customer closes the
 * gateway tab.
 */
export function usePayment(paymentId, { poll = false } = {}) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: paymentKeys.detail(paymentId),
    queryFn: () => api.get(ENDPOINTS.customer.payments.byId(paymentId)),
    enabled: isAuthenticated && Boolean(paymentId),
    staleTime: 0,
    refetchInterval: (query) => {
      if (!poll) return false;
      const status = query.state.data?.payment?.status;
      return status === 'INITIATED' || status === 'PENDING' ? 3000 : false;
    },
  });
}

export function usePayments(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: paymentKeys.list(params),
    queryFn: () => api.get(ENDPOINTS.customer.payments.base),
    enabled: isAuthenticated,
  });
}

/**
 * Open an attempt.
 *
 * `retry: false` is deliberate. React Query's automatic retry is right for
 * reads and wrong for anything that starts a payment: a retried initiate that
 * the server did receive would be a second attempt were it not for the
 * idempotency key, and relying on that key to clean up after a retry we chose
 * to send is the wrong way round.
 */
export function useInitiatePayment() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ orderId, method = 'UPI', idempotencyKey }) =>
      api.post(ENDPOINTS.customer.payments.base, { orderId, method, idempotencyKey }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orderKeys.all }),
  });
}

/**
 * Hand the gateway's response back for server-side verification.
 *
 * The payload is passed through untouched and unexamined. The browser has no
 * opinion about whether it represents success — that is the server's call, made
 * against the provider.
 */
export function useVerifyPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ paymentId, providerPayload }) =>
      api.post(ENDPOINTS.customer.payments.verify(paymentId), { providerPayload }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: paymentKeys.detail(variables.paymentId) });
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
    },
  });
}

export function useCancelPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ paymentId, reason }) =>
      api.post(ENDPOINTS.customer.payments.cancel(paymentId), { reason }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: paymentKeys.detail(variables.paymentId) });
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
    },
  });
}
