import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { vendorKeys } from './useVendor';
import type { Page } from './sellerFormat';

/**
 * ==========================================================================
 *  DISPUTES, SUPPLIER SIDE — `features/b2b/useFulfillment.js` + `disputeDisplay.js`
 * ==========================================================================
 *
 * Complaints buyers have raised against this seller's orders, and the seller's
 * replies to them.
 *
 * A REPLY IS WORDS ONLY. The server accepts no evidence file on a response
 * (`respondToDisputeSchema`: "Evidence files cannot be attached yet") and has
 * no upload route for one, so neither the website nor this app offers a way to
 * attach anything. Evidence already on a case is listed by its filename.
 *
 * A seller cannot withdraw, resolve or close a dispute — the buyer withdraws,
 * an administrator decides. There is no route for either here.
 */

const ROUTES = {
  disputes: '/vendor/b2b/disputes',
  disputeById: (id: string) => `/vendor/b2b/disputes/${id}`,
  responses: (id: string) => `/vendor/b2b/disputes/${id}/responses`,
} as const;

/** `Dispute.toSellerJSON()`. */
export interface SellerDispute {
  id: string;
  disputeNumber: string;
  orderId: string;
  reason: string;
  description: string;
  /** What the buyer says they are out of pocket. A claim, not an instruction. */
  claimedAmount: number | null;
  status: string;
  evidence: { id: string; filename: string | null; addedByType: string; addedAt: string }[];
  responses: {
    id: string;
    authorType: string;
    body: string;
    proposedResolution: string | null;
    at: string;
  }[];
  resolution: {
    outcome: string;
    note: string | null;
    refundAmount: number | null;
    decidedAt: string | null;
  } | null;
  /** Whether it can still be replied to. The server's own list of live states. */
  isLive: boolean;
  openedAt: string;
}

/** `DISPUTE_REASON` in the buyer's words — mirror of `disputeDisplay.js`. */
export const DISPUTE_REASON_LABELS: Record<string, string> = {
  NOT_DELIVERED: 'Never arrived',
  DAMAGED: 'Arrived damaged',
  WRONG_ITEM: 'Wrong item sent',
  QUANTITY_SHORT: 'Short delivery',
  QUALITY: 'Quality problem',
  LATE: 'Delivered late',
  OTHER: 'Other',
};

export const DISPUTE_STATUS_TONES: Record<string, 'warning' | 'brand' | 'success' | 'danger' | 'neutral'> = {
  OPEN: 'warning',
  SELLER_RESPONDED: 'brand',
  UNDER_REVIEW: 'brand',
  RESOLVED: 'success',
  REJECTED: 'danger',
  CLOSED: 'neutral',
};

const disputeKeys = {
  all: [...vendorKeys.all, 'disputes'] as const,
  list: () => [...disputeKeys.all, 'list'] as const,
  detail: (id: string) => [...disputeKeys.all, 'detail', id] as const,
};

export function useSellerDisputes() {
  return useInfiniteQuery({
    queryKey: disputeKeys.list(),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<Page<SellerDispute>> => {
      const envelope = await api.envelope<SellerDispute[]>(ROUTES.disputes, {
        params: { page: pageParam, limit: 20 },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** One case. Another seller's dispute answers 404, not 403. */
export function useSellerDispute(disputeId: string | undefined) {
  return useQuery({
    queryKey: disputeKeys.detail(disputeId ?? ''),
    enabled: Boolean(disputeId),
    queryFn: ({ signal }) => api.get<{ dispute: SellerDispute }>(ROUTES.disputeById(disputeId!), { signal }),
  });
}

/**
 * Reply to the buyer, optionally with a proposal.
 *
 * `proposedResolution` binds nobody until agreed. Not retried: every reply is
 * kept and none can be edited, so a duplicate would stay on the record.
 */
export function useRespondToDispute() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { disputeId: string; body: string; proposedResolution?: string }) =>
      api.post(ROUTES.responses(input.disputeId), {
        body: input.body,
        ...(input.proposedResolution ? { proposedResolution: input.proposedResolution } : {}),
      }),
    retry: 0,
    // A first reply moves the dispute's status, and the order page shows it.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.all }),
  });
}
