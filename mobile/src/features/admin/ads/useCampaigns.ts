import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { fetchPage } from '../finance/shared';

/**
 * ==========================================================================
 *  SPONSORED CAMPAIGN MODERATION — the admin half of `features/ads/useAds.js`
 *  on the website.
 * ==========================================================================
 *
 * Every route here requires `sponsorship:moderate`.
 *
 * NOTHING HERE COMPUTES MONEY OR DECIDES ELIGIBILITY. Budget and spend arrive
 * in integer paise. Whether a campaign may be approved is the server's
 * `eligibility`, which it re-checks when the approval arrives — a campaign can
 * sit in the queue while the seller unpublishes the product it points at.
 */

const PATHS = {
  campaigns: '/admin/ads/campaigns',
  campaign: (id: string) => `/admin/ads/campaigns/${id}`,
  approve: (id: string) => `/admin/ads/campaigns/${id}/approve`,
  reject: (id: string) => `/admin/ads/campaigns/${id}/reject`,
  pause: (id: string) => `/admin/ads/campaigns/${id}/pause`,
  resume: (id: string) => `/admin/ads/campaigns/${id}/resume`,
  end: (id: string) => `/admin/ads/campaigns/${id}/end`,
};

/** `SponsoredCampaign.toAdminJSON()`. */
export interface AdminCampaign {
  id: string;
  name: string;
  status: string;
  targetType: 'PRODUCT' | 'CATEGORY' | string;
  productId: string | null;
  categoryId: string | null;
  sellerId: string;
  budget: number;
  spend: number;
  bidAmount: number;
  startAt: string;
  endAt: string;
  submittedAt: string | null;
  rejectionReason: string | null;
  endReason: string | null;
}

/** `GET /admin/ads/campaigns/:campaignId`. */
export interface AdminCampaignDetail {
  campaign: AdminCampaign;
  seller: { id: string; businessName: string; slug: string; status: string } | null;
  /** The product as a CUSTOMER would see it — the ordinary public shape. */
  product: { id: string; name: string } | null;
  eligibility: { eligible: boolean; reason: string | null };
  report: { spend: number; impressions: number; clicks: number };
}

export interface CampaignListParams {
  page: number;
  limit: number;
  status?: string;
}

export const adminCampaignKeys = {
  all: ['admin', 'ad-campaigns'] as const,
  list: (params: CampaignListParams) => ['admin', 'ad-campaigns', 'list', params] as const,
  detail: (id: string) => ['admin', 'ad-campaigns', 'detail', id] as const,
};

export function useAdminCampaigns(params: CampaignListParams, enabled = true) {
  return useQuery({
    queryKey: adminCampaignKeys.list(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminCampaign>(PATHS.campaigns, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

export function useAdminCampaign(campaignId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: adminCampaignKeys.detail(campaignId ?? ''),
    enabled: enabled && Boolean(campaignId),
    queryFn: ({ signal }) => api.get<AdminCampaignDetail>(PATHS.campaign(campaignId!), { signal }),
  });
}

/** A decision changes the queue and the detail at once, so both are dropped. */
function useCampaignMutation<TInput>(mutationFn: (input: TInput) => Promise<{ campaign: AdminCampaign }>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminCampaignKeys.all }),
  });
}

export const useApproveCampaign = () =>
  useCampaignMutation((input: { campaignId: string }) => api.post(PATHS.approve(input.campaignId), {}));

/** A reason is required by the server — the seller sees it. */
export const useRejectCampaign = () =>
  useCampaignMutation((input: { campaignId: string; reason: string }) =>
    api.post(PATHS.reject(input.campaignId), { reason: input.reason }),
  );

export const usePauseCampaign = () =>
  useCampaignMutation((input: { campaignId: string; reason?: string }) =>
    api.post(PATHS.pause(input.campaignId), { ...(input.reason && { reason: input.reason }) }),
  );

/**
 * Lift a moderation pause.
 *
 * Posts to the ADMIN route, which is the only one that may resume a campaign an
 * administrator paused. The rule itself lives in the service.
 */
export const useResumeCampaign = () =>
  useCampaignMutation((input: { campaignId: string }) => api.post(PATHS.resume(input.campaignId), {}));

export const useEndCampaign = () =>
  useCampaignMutation((input: { campaignId: string }) => api.post(PATHS.end(input.campaignId), {}));
