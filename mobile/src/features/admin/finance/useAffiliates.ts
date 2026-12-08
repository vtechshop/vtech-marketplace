import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { fetchPage } from './shared';

/**
 * ==========================================================================
 *  THE AFFILIATE CONSOLE — the admin half of
 *  `features/affiliate/useAffiliate.js` on the website.
 * ==========================================================================
 *
 * THE SERVER OWNS THE TRANSITIONS. One decision endpoint carries a decision
 * rather than four verbs; the affiliate state machine in `affiliate.service.js`
 * asserts each one, and an invalid decision comes back as a refusal that the
 * screen shows as it was given.
 *
 * MONEY IS RENDERED, NEVER COMPUTED. Every figure is integer paise from the
 * server. Commission rates are integer basis points and are sent back as
 * integers.
 */

const PATHS = {
  affiliates: '/admin/affiliates',
  affiliate: (id: string) => `/admin/affiliates/${id}`,
  review: (id: string) => `/admin/affiliates/${id}/review`,
  configuration: (id: string) => `/admin/affiliates/${id}/configuration`,
  commissions: (id: string) => `/admin/affiliates/${id}/commissions`,
};

export interface AffiliateStats {
  referrals?: number;
  conversions?: number;
  pendingAmount?: number;
  approvedAmount?: number;
  payableAmount?: number;
  paidAmount?: number;
  reversedAmount?: number;
  lifetimeEarned?: number;
}

/** `AffiliateProfile.toAdminJSON()`. */
export interface AdminAffiliate {
  id: string;
  userId: string;
  displayName: string | null;
  website: string | null;
  promotionMethod: string | null;
  referralCode: string;
  status: string;
  commissionRateBasisPoints: number | null;
  b2bCommissionRateBasisPoints: number | null;
  eligibleChannels: string[];
  attributionWindowDays: number | null;
  clickCount: number;
  stats: AffiliateStats | null;
  suspensionReason: string | null;
  createdAt: string | null;
}

/** `Commission.toAdminJSON()`. */
export interface AdminCommission {
  id: string;
  orderNumber: string;
  channel: string;
  amount: number;
  reversedAmount: number;
  netAmount: number;
  status: string;
  createdAt: string;
}

export type AffiliateDecision = 'ACTIVATE' | 'REJECT' | 'SUSPEND' | 'CLOSE';

/** `configureAffiliateSchema` — only what was actually given is sent. */
export interface AffiliateConfigurationPatch {
  commissionRateBasisPoints?: number;
  b2bCommissionRateBasisPoints?: number;
  attributionWindowDays?: number;
  eligibleChannels?: string[];
}

export interface AffiliateListParams {
  page: number;
  limit: number;
  status?: string;
}

export const adminAffiliateKeys = {
  all: ['admin', 'affiliates'] as const,
  queue: (params: AffiliateListParams) => ['admin', 'affiliates', 'queue', params] as const,
  detail: (id: string) => ['admin', 'affiliates', 'detail', id] as const,
  commissions: (id: string) => ['admin', 'affiliates', 'commissions', id] as const,
};

export function useAffiliateQueue(params: AffiliateListParams, enabled = true) {
  return useQuery({
    queryKey: adminAffiliateKeys.queue(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminAffiliate>(PATHS.affiliates, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

/** One account, with stats recomputed server-side from the commission rows. */
export function useAdminAffiliate(affiliateId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: adminAffiliateKeys.detail(affiliateId ?? ''),
    enabled: enabled && Boolean(affiliateId),
    queryFn: async ({ signal }) =>
      (await api.get<{ affiliate: AdminAffiliate }>(PATHS.affiliate(affiliateId!), { signal })).affiliate,
  });
}

/** The ten most recent commissions, newest first. */
export function useAdminAffiliateCommissions(affiliateId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: adminAffiliateKeys.commissions(affiliateId ?? ''),
    enabled: enabled && Boolean(affiliateId),
    queryFn: ({ signal }) =>
      fetchPage<AdminCommission>(PATHS.commissions(affiliateId!), { page: 1, limit: 10 }, signal),
    // The route needs commission:manage as well; a refusal is an answer, not a blip.
    retry: false,
  });
}

/**
 * The whole affiliate namespace, not just the one row. A decision changes the
 * queue and the detail at once, and a stale queue still listing an account that
 * was just activated is how the same decision gets taken twice.
 */
function useAffiliateMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminAffiliateKeys.all }),
  });
}

export const useReviewAffiliate = () =>
  useAffiliateMutation((input: { affiliateId: string; decision: AffiliateDecision; reason?: string }) =>
    api.post<{ affiliate: AdminAffiliate }>(PATHS.review(input.affiliateId), {
      decision: input.decision,
      ...(input.reason && { reason: input.reason }),
    }),
  );

/** Commission rate, eligible channels and attribution window. Audited. */
export const useConfigureAffiliate = () =>
  useAffiliateMutation((input: { affiliateId: string; patch: AffiliateConfigurationPatch }) =>
    api.patch<{ affiliate: AdminAffiliate }>(PATHS.configuration(input.affiliateId), input.patch),
  );
