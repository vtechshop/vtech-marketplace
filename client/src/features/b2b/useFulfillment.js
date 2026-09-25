import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { b2bKeys } from '@/features/b2b/useB2B';

/**
 * B2B fulfilment hooks — orders, shipments and disputes.
 *
 * ONE FILE, TWO AUDIENCES
 * -----------------------
 * Buyer hooks call `/customer/b2b`, supplier hooks call `/vendor/b2b`, and both
 * reach the same core services. Keeping them together means a change to the
 * order shape lands in one place, so the two sides cannot drift into rendering
 * different ideas of the same consignment.
 *
 * NOTHING HERE DECIDES WHAT IS ALLOWED
 * ------------------------------------
 * The order detail response carries `canCancel`, `canConfirmDelivery`,
 * `canRequestRefund`, `canDispute` and, for the supplier, `canProcess` /
 * `canReadyToShip` / `canShip`. Those come from the SERVER's own guard lists.
 * The UI renders buttons from them so it never offers an action the API would
 * refuse — but the server re-checks every one on the action itself. These flags
 * are an affordance, not the check.
 *
 * MUTATIONS DO NOT RETRY
 * ----------------------
 * `retry: false` throughout. React Query's automatic retry is right for reads
 * and wrong for dispatching a pallet or cancelling an order: a retried request
 * the server did receive would be a second act were the server not idempotent,
 * and leaning on that is the wrong way round.
 */

export const fulfillmentKeys = {
  orders: (scope, params) => ['b2b', 'fulfillment', scope, 'orders', params],
  order: (scope, id) => ['b2b', 'fulfillment', scope, 'order', id],
  disputes: (scope, params) => ['b2b', 'fulfillment', scope, 'disputes', params],
  dispute: (scope, id) => ['b2b', 'fulfillment', scope, 'dispute', id],
};

const routes = (scope) => (scope === 'vendor' ? ENDPOINTS.vendor.b2b : ENDPOINTS.customer.b2b);

function usePaginated(queryKey, url, params, enabled) {
  return useQuery({
    queryKey,
    queryFn: async () => {
      const response = await apiClient.get(url, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled,
  });
}

/** Invalidate everything B2B — orders, quotations and disputes all move together. */
function useB2BMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['b2b'] });
      queryClient.invalidateQueries({ queryKey: b2bKeys.all });
    },
  });
}

/* ========================================================================== *
 * Orders
 * ========================================================================== */

export function useB2BOrders(scope = 'customer', params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    fulfillmentKeys.orders(scope, params),
    routes(scope).orders,
    params,
    isAuthenticated,
  );
}

/**
 * One order with its consignments and the actions currently open.
 *
 * Polled while the order is still moving: a buyer watching for a dispatch, or a
 * supplier who has just handed a pallet over, both want the page to catch up
 * without a refresh. Polling stops once the order reaches a state nothing else
 * will change on its own.
 */
export function useB2BOrder(scope, orderId, { poll = false } = {}) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: fulfillmentKeys.order(scope, orderId),
    queryFn: () => api.get(routes(scope).orderById(orderId)),
    enabled: isAuthenticated && Boolean(orderId),
    refetchInterval: (query) => {
      if (!poll) return false;
      const status = query.state.data?.order?.status;
      const settled = ['DELIVERED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'DISPUTED'];
      return settled.includes(status) ? false : 15_000;
    },
  });
}

/* --- Supplier actions ----------------------------------------------------- */

export const useStartProcessing = () =>
  useB2BMutation(({ orderId, note }) => api.post(ENDPOINTS.vendor.b2b.process(orderId), { note }));

export const useMarkReadyToShip = () =>
  useB2BMutation(({ orderId, note }) =>
    api.post(ENDPOINTS.vendor.b2b.readyToShip(orderId), { note }),
  );

/**
 * Create a consignment.
 *
 * `idempotencyKey` is required by the API and is generated ONCE per dialog by
 * the caller, not here: generating it inside the mutation would give every
 * retry a new key and defeat the entire point.
 */
export const useCreateShipment = () =>
  useB2BMutation(({ orderId, ...payload }) =>
    api.post(ENDPOINTS.vendor.b2b.shipments(orderId), payload),
  );

export const useMarkShipped = () =>
  useB2BMutation(({ orderId, shipmentId, ...payload }) =>
    api.post(ENDPOINTS.vendor.b2b.ship(orderId, shipmentId), payload),
  );

export const useAddTrackingEvent = () =>
  useB2BMutation(({ orderId, shipmentId, ...payload }) =>
    api.post(ENDPOINTS.vendor.b2b.trackingEvents(orderId, shipmentId), payload),
  );

/* --- Shared actions, either audience -------------------------------------- */

export const useCancelB2BOrder = (scope = 'customer') =>
  useB2BMutation(({ orderId, reason }) => api.post(routes(scope).cancelOrder(orderId), { reason }));

/**
 * Cash on delivery: the seller records that the courier collected the cash.
 * The server checks the order is theirs, is COD, has been dispatched and is
 * still unpaid — the button showing is a hint, not the permission.
 */
export const useCollectCash = () =>
  useB2BMutation(({ orderId }) => api.post(ENDPOINTS.vendor.b2b.collectCash(orderId), {}));

export const useConfirmDelivery = (scope = 'customer') =>
  useB2BMutation(({ orderId, note }) => api.post(routes(scope).confirmDelivery(orderId), { note }));

/** Records a request. Moves no money — an administrator settles it. */
export const useRequestRefund = () =>
  useB2BMutation(({ orderId, reason, amount }) =>
    api.post(ENDPOINTS.customer.b2b.requestRefund(orderId), { reason, amount }),
  );

/* ========================================================================== *
 * Disputes
 * ========================================================================== */

export function useDisputes(scope = 'customer', params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    fulfillmentKeys.disputes(scope, params),
    routes(scope).disputes,
    params,
    isAuthenticated,
  );
}

export function useDispute(scope, disputeId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: fulfillmentKeys.dispute(scope, disputeId),
    queryFn: () => api.get(routes(scope).disputeById(disputeId)),
    enabled: isAuthenticated && Boolean(disputeId),
  });
}

export const useOpenDispute = () =>
  useB2BMutation((payload) => api.post(ENDPOINTS.customer.b2b.disputes, payload));

export const useRespondToDispute = (scope = 'customer') =>
  useB2BMutation(({ disputeId, ...payload }) =>
    api.post(routes(scope).disputeResponses(disputeId), payload),
  );

export const useWithdrawDispute = () =>
  useB2BMutation(({ disputeId, reason }) =>
    api.post(ENDPOINTS.customer.b2b.withdrawDispute(disputeId), { reason }),
  );
