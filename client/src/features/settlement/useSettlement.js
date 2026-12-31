import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * ==========================================================================
 *  SETTLEMENT AND PAYOUT hooks — seller, affiliate and admin.
 * ==========================================================================
 *
 * NOT ONE FIGURE ON ANY SCREEN IS COMPUTED HERE.
 *
 * No `reduce` over a ledger, no fee arithmetic, no "payable minus processing".
 * Every number rendered by these pages arrives from the server already
 * computed, because a browser that recomputes money will eventually disagree
 * with the server that pays it — and the seller will believe the browser.
 *
 * `lib/money.js` formats; it never calculates.
 *
 * -------------------------------------------------------------------------
 * WHY MUTATIONS INVALIDATE EVERYTHING FINANCIAL
 * -------------------------------------------------------------------------
 * A payout changes the balance, the statement, the payout list and the admin
 * overview at once. Patching the cache from a mutation response would leave the
 * other three confidently stale, and "confidently stale" about money is worse
 * than a spinner. So each mutation drops the whole financial branch and lets
 * the server say what is true.
 *
 * -------------------------------------------------------------------------
 * NO RETRIES ON A PAYOUT REQUEST
 * -------------------------------------------------------------------------
 * `retry: 0` on every payout mutation. React Query's default is to retry a
 * failed mutation, and an automatic retry of "send me my money" is exactly the
 * request that must not be repeated without a human deciding to.
 *
 * The server is idempotent on the key anyway — that is the real guarantee — but
 * a client that quietly re-fires a payout is a client whose logs disagree with
 * the truth about what was asked.
 */

export const settlementKeys = {
  all: ['settlement'],
  balance: () => ['settlement', 'balance'],
  statement: (params) => ['settlement', 'statement', params],
  gateway: (params) => ['settlement', 'gateway', params],
  payouts: (params) => ['settlement', 'payouts', params],
  payout: (id) => ['settlement', 'payout', id],
  destination: () => ['settlement', 'destination'],
  easySplit: () => ['settlement', 'easySplit'],
  affiliateBalance: () => ['settlement', 'affiliate', 'balance'],
  affiliatePayouts: (params) => ['settlement', 'affiliate', 'payouts', params],
  affiliateDestination: () => ['settlement', 'affiliate', 'destination'],
  adminOverview: () => ['settlement', 'admin', 'overview'],
  adminBalances: (params) => ['settlement', 'admin', 'balances', params],
  adminGateway: (params) => ['settlement', 'admin', 'gateway', params],
  adminRevenue: () => ['settlement', 'admin', 'revenue'],
  adminLedger: (params) => ['settlement', 'admin', 'ledger', params],
  adminPayouts: (params) => ['settlement', 'admin', 'payouts', params],
  adminPayout: (id) => ['settlement', 'admin', 'payout', id],
  reconciliation: (params) => ['settlement', 'admin', 'reconciliation', params],
};

/** Unwraps the standard paginated envelope: `data` is the array. */
async function fetchPage(url, params) {
  const response = await apiClient.get(url, { params });
  return {
    items: response.data?.data ?? [],
    pagination: response.data?.meta?.pagination ?? null,
  };
}

/** Every financial query, dropped at once. See the header. */
function useFinancialMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settlementKeys.all }),
  });
}

/* -------------------------------------------------------------------------- *
 * Seller
 * -------------------------------------------------------------------------- */

export function useSellerBalance() {
  return useQuery({
    queryKey: settlementKeys.balance(),
    queryFn: () => api.get(ENDPOINTS.vendor.settlementBalance),
  });
}

/**
 * The seller's settlement history.
 *
 * `settlementHistory` rather than `settlements`: the server declares
 * `/vendor/settlements/history` as an alias of the statement - same handler,
 * same schema - because "history" is what the seller-facing language calls it.
 * Using the alias keeps the screen and its endpoint named the same thing.
 *
 * `state` and `type` are filters the endpoint already accepts, and paging is
 * the server's. Nothing here is filtered, counted or paged in the browser.
 */
export function useSellerStatement(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.statement(params),
    queryFn: () => fetchPage(ENDPOINTS.vendor.settlementHistory, params),
  });
}

/**
 * Sales Cashfree Easy Split settled to the seller DIRECTLY: one row per sale
 * with its goods, discount, tax, delivery, affiliate deduction, gateway charge
 * (null until Cashfree reports it), refunds and net, plus the server's totals.
 * These never enter the payout balance, so nothing here is paid out by us.
 */
export function useSellerGatewaySettlements(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.gateway(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.vendor.settlementGateway, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
        totals: response.data?.meta?.totals ?? null,
      };
    },
  });
}

export function useSellerPayouts(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.payouts(params),
    queryFn: () => fetchPage(ENDPOINTS.vendor.payouts, params),
  });
}

export function useSellerDestination() {
  return useQuery({
    queryKey: settlementKeys.destination(),
    queryFn: async () => (await api.get(ENDPOINTS.vendor.payoutDestination)).destination,
  });
}

/**
 * Ask to be paid.
 *
 * The idempotency key is generated ONCE per attempt by the caller and reused if
 * the user presses the button again on the same screen — see the page. A fresh
 * key on every click would defeat the whole mechanism.
 *
 * NOTE what is not sent: no amount, no destination, no seller id.
 */
export const useRequestSellerPayout = () =>
  useFinancialMutation(({ idempotencyKey }) =>
    api.post(ENDPOINTS.vendor.payouts, { idempotencyKey }),
  );

/**
 * Save bank details.
 *
 * The account number goes over TLS to the server, which forwards it to the
 * payout provider and never stores it. Nothing in this app keeps it either —
 * the form clears it on success and the response carries only the masked form.
 */
export const useSetSellerDestination = () =>
  useFinancialMutation((details) => api.put(ENDPOINTS.vendor.payoutDestination, details));

/**
 * Cashfree Easy Split vendor onboarding.
 *
 * `{ easySplit, enabled }`: the masked registration, and whether this
 * deployment uses Easy Split at all (it does not on Razorpay). The account
 * number is sent once by `useSubmitSellerEasySplit` and never comes back.
 */
export function useSellerEasySplit() {
  return useQuery({
    queryKey: settlementKeys.easySplit(),
    queryFn: () => api.get(ENDPOINTS.vendor.easySplit),
  });
}

/** Both answers carry the new masked record; it replaces the cached one. */
function useEasySplitMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: (data) =>
      queryClient.setQueryData(settlementKeys.easySplit(), (current) => ({
        ...current,
        easySplit: data.easySplit,
      })),
    // A refusal (already submitted elsewhere, say) means our copy is stale.
    onError: () => queryClient.invalidateQueries({ queryKey: settlementKeys.easySplit() }),
  });
}

export const useSubmitSellerEasySplit = () =>
  useEasySplitMutation((details) => api.post(ENDPOINTS.vendor.easySplit, details));

export const useRefreshSellerEasySplit = () =>
  useEasySplitMutation(() => api.post(ENDPOINTS.vendor.easySplitRefresh, {}));

/* -------------------------------------------------------------------------- *
 * Affiliate
 * -------------------------------------------------------------------------- */

export function useAffiliateBalance() {
  return useQuery({
    queryKey: settlementKeys.affiliateBalance(),
    queryFn: () => api.get(ENDPOINTS.affiliate.payoutBalance),
  });
}

export function useAffiliatePayouts(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.affiliatePayouts(params),
    queryFn: () => fetchPage(ENDPOINTS.affiliate.payouts, params),
  });
}

export const useRequestAffiliatePayout = () =>
  useFinancialMutation(({ idempotencyKey }) =>
    api.post(ENDPOINTS.affiliate.payouts, { idempotencyKey }),
  );

export const useSetAffiliateDestination = () =>
  useFinancialMutation((details) => api.put(ENDPOINTS.affiliate.payoutDestination, details));

/* -------------------------------------------------------------------------- *
 * Admin
 * -------------------------------------------------------------------------- */

export function useSettlementOverview() {
  return useQuery({
    queryKey: settlementKeys.adminOverview(),
    queryFn: () => api.get(ENDPOINTS.admin.settlementOverview),
    staleTime: 30_000,
  });
}

/**
 * Every vendor's Cashfree Easy Split settlements, with totals over the same
 * filter. Cashfree settled these directly; none of it is in the payout ledger.
 */
export function useAdminGatewaySettlements(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.adminGateway(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.settlementGateway, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
        totals: response.data?.meta?.totals ?? null,
      };
    },
  });
}

/** The platform's own revenue by source; affiliate commission reported beside it, not in it. */
export function usePlatformRevenue({ enabled = true } = {}) {
  return useQuery({
    queryKey: settlementKeys.adminRevenue(),
    queryFn: () => api.get(ENDPOINTS.admin.settlementRevenue),
    staleTime: 30_000,
    enabled,
  });
}

export function useSellerBalances(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.adminBalances(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.sellerBalances, params),
  });
}

export function useAdminLedger(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.adminLedger(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.settlements, params),
  });
}

export function useAdminPayouts(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: settlementKeys.adminPayouts(params),
    queryFn: () => fetchPage(ENDPOINTS.admin.payouts, params),
  });
}

export function useAdminPayout(payoutId) {
  return useQuery({
    queryKey: settlementKeys.adminPayout(payoutId),
    queryFn: async () => (await api.get(ENDPOINTS.admin.payoutById(payoutId))).payout,
    enabled: Boolean(payoutId),
  });
}

export function useReconciliation(params = {}) {
  return useQuery({
    queryKey: settlementKeys.reconciliation(params),
    queryFn: () => api.get(ENDPOINTS.admin.reconciliation, { params }),
    staleTime: 15_000,
  });
}

/** Pay somebody on their behalf. Same service, same claim, same idempotency. */
export const useAdminCreatePayout = () =>
  useFinancialMutation(({ payeeType, sellerId, affiliateId, idempotencyKey }) =>
    api.post(ENDPOINTS.admin.payouts, { payeeType, sellerId, affiliateId, idempotencyKey }),
  );

export const useRetryPayout = () =>
  useFinancialMutation(({ payoutId }) => api.post(ENDPOINTS.admin.retryPayout(payoutId), {}));

export const useCancelPayout = () =>
  useFinancialMutation(({ payoutId, reason }) =>
    api.post(ENDPOINTS.admin.cancelPayout(payoutId), { reason }),
  );

/**
 * Ask the provider what happened to an uncertain payout.
 *
 * Deliberately not "mark paid" or "mark failed" — those endpoints do not exist.
 * An operator's belief about an unknown transfer is not evidence, and the two
 * ways of being wrong are paying twice and never paying at all.
 */
export const useReconcilePayout = () =>
  useFinancialMutation(({ payoutId }) => api.post(ENDPOINTS.admin.reconcilePayout(payoutId), {}));

export const useRunSweep = () =>
  useFinancialMutation(({ limit = 500 } = {}) =>
    api.post(ENDPOINTS.admin.settlementSweep, { limit }),
  );
