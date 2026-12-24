import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * ==========================================================================
 *  SUPER ADMIN data hooks. Person 2.
 * ==========================================================================
 *
 * EVERY FIGURE ON EVERY SCREEN COMES FROM THE SERVER
 * --------------------------------------------------
 * There is no client-side aggregation anywhere in this file. The dashboard
 * calls one endpoint that counts in the database; the lists are paginated by
 * the API. Nothing fetches a collection to total it in the browser — that
 * pattern works on a demo and falls over on the first real week, and it also
 * means the console would show a different number from the one the API would
 * report.
 *
 * MUTATIONS INVALIDATE RATHER THAN PATCH
 * --------------------------------------
 * An admin action ripples: resolving a dispute changes the dispute, the order,
 * the payment and possibly stock. Writing the response into the cache would
 * leave the other four screens stale and confidently wrong. Each mutation
 * invalidates the areas it can touch and lets the server say what is true.
 */

export const adminKeys = {
  all: ['admin'],
  dashboard: () => ['admin', 'dashboard'],
  users: (params) => ['admin', 'users', params],
  user: (id) => ['admin', 'user', id],
  orders: (params) => ['admin', 'orders', params],
  order: (id) => ['admin', 'order', id],
  inventory: (params) => ['admin', 'inventory', params],
  payments: (params) => ['admin', 'payments', params],
  rfqs: (params) => ['admin', 'rfqs', params],
  quotations: (params) => ['admin', 'quotations', params],
  disputes: (params) => ['admin', 'disputes', params],
  dispute: (id) => ['admin', 'dispute', id],
  audit: (params) => ['admin', 'audit', params],
  settings: () => ['admin', 'settings'],
  features: () => ['admin', 'features'],
};

/** Unwraps the standard paginated envelope: `data` is the array, `meta` the counts. */
async function fetchPage(url, params) {
  const response = await apiClient.get(url, { params });
  return {
    items: response.data?.data ?? [],
    pagination: response.data?.meta?.pagination ?? null,
  };
}

/* -------------------------------------------------------------------------- *
 * Dashboard
 * -------------------------------------------------------------------------- */

export function useAdminDashboard() {
  return useQuery({
    queryKey: adminKeys.dashboard(),
    queryFn: async () => (await api.get(ENDPOINTS.admin.dashboard)).summary,
    // Queue counts go stale the moment somebody else acts on one. Half a minute
    // is short enough to be useful and long enough not to poll the database on
    // every window focus.
    staleTime: 30_000,
  });
}

/* -------------------------------------------------------------------------- *
 * Users
 * -------------------------------------------------------------------------- */

export function useAdminUsers(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.users(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.users, params),
  });
}

export function useAdminUser(userId) {
  return useQuery({
    queryKey: adminKeys.user(userId),
    queryFn: async () => (await api.get(ENDPOINTS.admin.userById(userId))).user,
    enabled: Boolean(userId),
  });
}

function useAdminMutation(mutationFn, keys = [adminKeys.all]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      for (const key of keys) queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

/**
 * Cash on delivery: an administrator records a COD order's cash as collected.
 * The server re-checks the permission, the method and the order's state.
 */
export const useAdminCollectCash = () =>
  useAdminMutation(({ orderId }) => api.post(ENDPOINTS.admin.collectCash(orderId), {}));

export const useSuspendUser = () =>
  useAdminMutation(({ userId, reason }) =>
    api.post(ENDPOINTS.admin.suspendUser(userId), { reason }),
  );

export const useReactivateUser = () =>
  useAdminMutation(({ userId, reason }) =>
    api.post(ENDPOINTS.admin.reactivateUser(userId), { reason }),
  );

/**
 * Set the COMPLETE role set on an account.
 *
 * A whole set, not a delta, mirroring the API. "Add vendor" leaves it ambiguous
 * what else the account keeps; naming the result makes the audit row read
 * unambiguously a year later.
 */
export const useSetUserRoles = () =>
  useAdminMutation(({ userId, roles }) => api.patch(ENDPOINTS.admin.userRoles(userId), { roles }));

/**
 * Settle a legacy account that holds both VENDOR and AFFILIATE.
 *
 * `keep: 'VENDOR'` closes the affiliate profile and removes the Affiliate role;
 * `keep: 'AFFILIATE'` suspends the seller profile and removes the Vendor role.
 * Earnings and records are kept — nothing is deleted. The server answers 409
 * when the account is not conflicting, or (keeping Affiliate) while the seller
 * still has open orders; its message is what the page shows.
 */
export const useResolveAccountType = () =>
  useAdminMutation(({ userId, keep, reason }) =>
    api.post(ENDPOINTS.admin.userAccountType(userId), { keep, reason }),
  );

export const useRevokeSessions = () =>
  useAdminMutation(({ userId, reason }) =>
    api.post(ENDPOINTS.admin.revokeSessions(userId), { reason }),
  );

/* -------------------------------------------------------------------------- *
 * Commerce
 * -------------------------------------------------------------------------- */

export function useAdminOrders(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.orders(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.orders, params),
  });
}

export function useAdminOrder(orderId) {
  return useQuery({
    queryKey: adminKeys.order(orderId),
    queryFn: async () => (await api.get(ENDPOINTS.admin.orderById(orderId))).order,
    enabled: Boolean(orderId),
  });
}

export function useAdminPayments(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.payments(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.payments, params),
  });
}

/**
 * Refund a payment.
 *
 * `retry: false`: a refund is money leaving the business, and one the server
 * did receive must never be sent again on a guess. The idempotency key is the
 * caller's — one per dialog — so a deliberate resend resolves to the same
 * refund rather than a second.
 */
export function useRefundPayment() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ paymentId, amount, reason, idempotencyKey }) =>
      api.post(ENDPOINTS.admin.refundPayment(paymentId), {
        idempotencyKey,
        ...(amount !== undefined && { amount }),
        ...(reason && { reason }),
      }),
    // Settled, not just succeeded: after a refusal the list may be stale too
    // (somebody else refunded it), and the row should say what is true now.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['admin', 'payments'] }),
  });
}

export function useAdminInventory(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.inventory(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.inventory, params),
  });
}

/**
 * A platform stock correction.
 *
 * `sellerId` is deliberately NOT a parameter. The server reads the owning
 * seller from the inventory record; sending one from here would be sending a
 * value the API is right to ignore, and would suggest to the next reader that
 * it could be aimed.
 */
export const useAdminAdjustStock = () =>
  useAdminMutation(({ productId, delta, setTo, channel, reason }) =>
    api.post(ENDPOINTS.admin.adjustInventory(productId), { delta, setTo, channel, reason }),
  );

/* -------------------------------------------------------------------------- *
 * B2B oversight — read only, matching the API
 * -------------------------------------------------------------------------- */

export function useAdminRfqs(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.rfqs(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.rfqs, params),
  });
}

export function useAdminQuotations(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.quotations(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.quotations, params),
  });
}

/* -------------------------------------------------------------------------- *
 * Disputes
 * -------------------------------------------------------------------------- */

export function useAdminDisputes(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.disputes(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.disputes, params),
  });
}

export function useAdminDispute(disputeId) {
  return useQuery({
    queryKey: adminKeys.dispute(disputeId),
    queryFn: async () => (await api.get(ENDPOINTS.admin.disputeById(disputeId))).dispute,
    enabled: Boolean(disputeId),
  });
}

export const useReviewDispute = () =>
  useAdminMutation(({ disputeId, note }) =>
    api.post(ENDPOINTS.admin.reviewDispute(disputeId), { note }),
  );

/**
 * Decide a dispute.
 *
 * Resolving in the buyer's favour MOVES MONEY, which is why every caller of
 * this hook puts a confirmation dialog in front of it that states the amount.
 * `refundAmount` is sent only for a PARTIAL outcome; the server computes the
 * full remaining refundable figure itself for BUYER_FAVOURED, because a client
 * that named the amount could name the wrong one.
 */
export const useResolveDispute = () =>
  useAdminMutation(({ disputeId, outcome, note, refundAmount, restock }) =>
    api.post(ENDPOINTS.admin.resolveDispute(disputeId), {
      outcome,
      note,
      restock: Boolean(restock),
      ...(outcome === 'PARTIAL' && { refundAmount }),
    }),
  );

/* -------------------------------------------------------------------------- *
 * Audit and settings
 * -------------------------------------------------------------------------- */

export function useAuditLog(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: adminKeys.audit(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.audit, params),
  });
}

export function useAdminSettings() {
  return useQuery({
    queryKey: adminKeys.settings(),
    queryFn: async () => (await api.get(ENDPOINTS.admin.settings)).settings,
  });
}

export const useUpdateSettings = () =>
  useAdminMutation((patch) => api.patch(ENDPOINTS.admin.settings, patch));

/**
 * SaaS S2. The platform feature switches, as the server resolved them. What a
 * switch does is enforced on the server; this only shows and changes it.
 */
export function useAdminFeatures() {
  return useQuery({
    queryKey: adminKeys.features(),
    queryFn: async () => (await api.get(ENDPOINTS.admin.features)).features,
  });
}

/** One switch per call: `{ key, enabled }`. Answers `{ changed, features }`. */
export const useSetFeature = () =>
  useAdminMutation(({ key, enabled }) => api.patch(ENDPOINTS.admin.featureByKey(key), { enabled }));
