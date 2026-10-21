import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { fetchPage } from './shared';

/**
 * ==========================================================================
 *  SETTLEMENT, PAYOUTS AND RECONCILIATION — the admin half of
 *  `features/settlement/useSettlement.js` on the website.
 * ==========================================================================
 *
 * NOT ONE FIGURE ON ANY SCREEN IS COMPUTED HERE. Every number arrives from the
 * server already aggregated; an app that recomputes money will eventually
 * disagree with the server that pays it.
 *
 * THERE IS NO "MARK AS PAID". No such endpoint exists: a payout becomes PAID
 * when the provider says so. What an operator can do is pay somebody through
 * the same claim a self-service request uses, retry, cancel before it is sent,
 * and ask the provider what happened.
 *
 * EVERY MUTATION DROPS THE WHOLE FINANCIAL BRANCH. A payout changes the
 * balances, the payout list, the overview and reconciliation at once, and
 * "confidently stale" about money is worse than a spinner.
 *
 * `retry: 0` ON ALL OF THEM. The server is idempotent on the key — that is the
 * real guarantee — but an app that quietly re-fires a payout is one whose logs
 * disagree with what was asked.
 */

const PATHS = {
  overview: '/admin/settlements/overview',
  balances: '/admin/settlements/balances',
  sweep: '/admin/settlements/sweep',
  payouts: '/admin/payouts',
  payout: (id: string) => `/admin/payouts/${id}`,
  retry: (id: string) => `/admin/payouts/${id}/retry`,
  cancel: (id: string) => `/admin/payouts/${id}/cancel`,
  reconciliation: '/admin/reconciliation',
  reconcile: (id: string) => `/admin/reconciliation/payouts/${id}`,
};

interface PayoutBucket {
  paid: number;
  processing: number;
  failed: number;
  unknown: number;
  requested: number;
  count: number;
}

/** `GET /admin/settlements/overview`. */
export interface SettlementOverview {
  settlement: {
    seller: { held: number; payable: number; processing: number; paid: number };
    platform: { feesEarned: number; grossSettled: number; reversed: number };
    sellersOwed: number;
    sellersInDebt: number;
  };
  payouts: { SELLER: PayoutBucket; AFFILIATE: PayoutBucket };
  exceptions: number;
  payoutsConfigured: boolean;
  generatedAt: string;
}

/** `SellerBalance.toAdminJSON()`. */
export interface SellerBalanceRow {
  sellerId: string;
  currency: string;
  held: number;
  payable: number;
  available: number;
  recoverable: number;
  processing: number;
  lifetime: { gross: number; fees: number; reversed: number; paid: number; net: number };
}

/** `Payout.toAdminJSON()`. */
export interface AdminPayout {
  id: string;
  payoutNumber: string;
  amount: number;
  currency: string;
  status: string;
  lineCount: number;
  destination: { accountHolderName: string | null; bankName: string | null; last4: string | null } | null;
  failureReason: string | null;
  timeline: { status: string; at: string; note: string | null }[];
  requestedAt: string | null;
  processedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  payeeType: 'SELLER' | 'AFFILIATE';
  sellerId: string | null;
  affiliateId: string | null;
  provider: string | null;
  providerReference: string | null;
  providerStatus: string | null;
  attempts: number;
  initiatedByAdmin: boolean;
  lines: { kind: string; refId: string | null; amount: number; reference: string | null }[];
}

export interface BalanceTriple {
  held: number;
  payable: number;
  processing: number;
}

/** `GET /admin/reconciliation`. */
export interface Reconciliation {
  unknown: AdminPayout[];
  stuck: AdminPayout[];
  total: number;
  balanceDrift: { sellerId: string; cached: BalanceTriple; ledger: BalanceTriple }[];
  healthy: boolean;
}

export interface PayoutListParams {
  page: number;
  limit: number;
  status?: string;
  payeeType?: string;
}

export const settlementKeys = {
  all: ['admin', 'settlement'] as const,
  overview: () => ['admin', 'settlement', 'overview'] as const,
  balances: (params: { page: number; limit: number }) => ['admin', 'settlement', 'balances', params] as const,
  payouts: (params: PayoutListParams) => ['admin', 'settlement', 'payouts', params] as const,
  payout: (id: string) => ['admin', 'settlement', 'payout', id] as const,
  reconciliation: () => ['admin', 'settlement', 'reconciliation'] as const,
};

export function useSettlementOverview(enabled = true) {
  return useQuery({
    queryKey: settlementKeys.overview(),
    enabled,
    queryFn: ({ signal }) => api.get<SettlementOverview>(PATHS.overview, { signal }),
    staleTime: 30_000,
  });
}

export function useSellerBalances(params: { page: number; limit: number }, enabled = true) {
  return useQuery({
    queryKey: settlementKeys.balances(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<SellerBalanceRow>(PATHS.balances, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useAdminPayouts(params: PayoutListParams, enabled = true) {
  return useQuery({
    queryKey: settlementKeys.payouts(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminPayout>(PATHS.payouts, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useAdminPayout(payoutId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: settlementKeys.payout(payoutId ?? ''),
    enabled: enabled && Boolean(payoutId),
    queryFn: async ({ signal }) =>
      (await api.get<{ payout: AdminPayout }>(PATHS.payout(payoutId!), { signal })).payout,
  });
}

export function useReconciliation(enabled = true) {
  return useQuery({
    queryKey: settlementKeys.reconciliation(),
    enabled,
    queryFn: ({ signal }) => api.get<Reconciliation>(PATHS.reconciliation, { signal }),
    staleTime: 15_000,
  });
}

/** Every financial query, dropped at once. See the header. */
function useFinancialMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settlementKeys.all }),
  });
}

/**
 * Pay somebody on their behalf. Same service, same claim, same idempotency.
 *
 * NOTE what is not sent: no amount. The server claims whatever is payable and
 * computes the total, so an administrator cannot decide what a seller is owed
 * any more than the seller can.
 */
export const useAdminCreatePayout = () =>
  useFinancialMutation(
    (input: { payeeType: 'SELLER' | 'AFFILIATE'; payeeId: string; idempotencyKey: string }) =>
      api.post<{ payout: AdminPayout; duplicate: boolean }>(PATHS.payouts, {
        payeeType: input.payeeType,
        ...(input.payeeType === 'SELLER' ? { sellerId: input.payeeId } : { affiliateId: input.payeeId }),
        idempotencyKey: input.idempotencyKey,
      }),
  );

export const useRetryPayout = () =>
  useFinancialMutation((input: { payoutId: string }) =>
    api.post<{ payout: AdminPayout; status: string }>(PATHS.retry(input.payoutId), {}),
  );

export const useCancelPayout = () =>
  useFinancialMutation((input: { payoutId: string; reason: string }) =>
    api.post<{ payout: AdminPayout }>(PATHS.cancel(input.payoutId), { reason: input.reason }),
  );

/**
 * Ask the provider what happened to an uncertain payout.
 *
 * Deliberately not "mark paid" or "mark failed" — those endpoints do not exist.
 * An operator's belief about an unknown transfer is not evidence, and the two
 * ways of being wrong are paying twice and never paying at all.
 */
export const useReconcilePayout = () =>
  useFinancialMutation((input: { payoutId: string }) =>
    api.post<{ payout: AdminPayout; changed: boolean }>(PATHS.reconcile(input.payoutId), {}),
  );

/** Release earnings whose hold has ended. The same sweep the scheduler runs. */
export const useRunSweep = () =>
  useFinancialMutation((input: { limit?: number }) =>
    api.post<{ result: unknown }>(PATHS.sweep, { limit: input.limit ?? 500 }),
  );
