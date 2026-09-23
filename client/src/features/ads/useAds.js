import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';

/**
 * Sponsored ads hooks.
 *
 * THREE AUDIENCES, ONE FILE
 * -------------------------
 * Public serving, vendor campaign management, admin moderation. Together
 * because a change to the campaign shape lands in one place — the seller's
 * dashboard and the moderator's queue render the same object, and a copy per
 * audience is how the two would drift.
 *
 * NOTHING HERE COMPUTES MONEY OR DECIDES ELIGIBILITY
 * --------------------------------------------------
 * Budget, spend, remaining and CTR arrive already computed in integer paise (or
 * integer basis points) and are rendered as-is. `isServable` comes from the
 * server too — the page never works out for itself whether a campaign is live,
 * because it would have to duplicate the state machine and the eligibility
 * check to do so.
 */

export const adKeys = {
  all: ['ads'],
  sponsored: (params) => ['ads', 'sponsored', params],
  campaigns: (scope, params) => ['ads', scope, 'campaigns', params],
  campaign: (scope, id) => ['ads', scope, 'campaign', id],
  report: (id) => ['ads', 'report', id],
};

function usePaginated(queryKey, url, params, enabled = true) {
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

/* ========================================================================== *
 * Public serving
 * ========================================================================== */

/**
 * Sponsored placements for a listing page.
 *
 * Fetched SEPARATELY from the catalogue, and rendered separately — the two
 * lists never merge. `retry: false` because an ad strip is decoration: if it
 * fails, the page is a catalogue without ads, which is a perfectly good page.
 * Retrying would cost the shopper latency for something they did not ask for.
 */
/**
 * @param {boolean} [enabled]  Phase M. A caller that already has placements —
 *   the search page receives them in `meta.sponsored` — passes `false` so the
 *   strip does not fetch a second, possibly different, selection for a page
 *   that has already chosen one.
 */
export function useSponsored({ categoryId, limit, enabled = true } = {}) {
  const params = { ...(categoryId && { categoryId }), ...(limit && { limit }) };

  return useQuery({
    queryKey: adKeys.sponsored(params),
    queryFn: () => api.get(ENDPOINTS.ads.sponsored, { params }),
    enabled,
    retry: false,
    // Placements carry a signed token with a TTL. Refetching on focus would
    // mint fresh ones for a page the shopper is already looking at, and charge
    // a second impression for the same view.
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
}

/**
 * Report an impression or a click.
 *
 * Sends back the PLACEMENT the server issued — not a campaign id, and not an
 * event id. Both are inside the signed token, which is what stops a page from
 * reporting events against a campaign it was never served.
 *
 * Deliberately fire-and-forget: a failed beacon must never surface to a
 * shopper, and must never block navigation to the product they clicked.
 */
export function useReportAdEvent() {
  return useMutation({
    retry: false,
    mutationFn: ({ placement, type }) =>
      api.post(ENDPOINTS.ads.events, { placement, type }),
    onError: () => {
      // Swallowed on purpose. An ad measurement failure is not the shopper's
      // problem and must not interrupt what they were doing.
    },
  });
}

/* ========================================================================== *
 * Vendor
 * ========================================================================== */

export function useVendorCampaigns(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    adKeys.campaigns('vendor', params),
    ENDPOINTS.vendor.ads.campaigns,
    params,
    isAuthenticated,
  );
}

export function useVendorCampaign(campaignId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: adKeys.campaign('vendor', campaignId),
    queryFn: () => api.get(ENDPOINTS.vendor.ads.campaignById(campaignId)),
    enabled: isAuthenticated && Boolean(campaignId),
  });
}

export function useCampaignReport(campaignId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: adKeys.report(campaignId),
    queryFn: () => api.get(ENDPOINTS.vendor.ads.report(campaignId)),
    enabled: isAuthenticated && Boolean(campaignId),
  });
}

function useAdMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    // Automatic retry is right for reads and wrong for submitting a campaign
    // for review or ending one. The server is idempotent; leaning on that to
    // clean up after a retry we chose to send is the wrong way round.
    retry: false,
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adKeys.all }),
  });
}

export const useCreateCampaign = () =>
  useAdMutation((payload) => api.post(ENDPOINTS.vendor.ads.campaigns, payload));

export const useUpdateCampaign = () =>
  useAdMutation(({ campaignId, ...patch }) =>
    api.patch(ENDPOINTS.vendor.ads.campaignById(campaignId), patch),
  );

export const useSubmitCampaign = () =>
  useAdMutation(({ campaignId }) => api.post(ENDPOINTS.vendor.ads.submit(campaignId), {}));

export const usePauseCampaign = () =>
  useAdMutation(({ campaignId, reason }) =>
    api.post(ENDPOINTS.vendor.ads.pause(campaignId), { reason }),
  );

export const useResumeCampaign = () =>
  useAdMutation(({ campaignId }) => api.post(ENDPOINTS.vendor.ads.resume(campaignId), {}));

export const useEndCampaign = () =>
  useAdMutation(({ campaignId }) => api.post(ENDPOINTS.vendor.ads.end(campaignId), {}));

export const useReopenCampaign = () =>
  useAdMutation(({ campaignId }) => api.post(ENDPOINTS.vendor.ads.reopen(campaignId), {}));

/* ========================================================================== *
 * Admin moderation
 * ========================================================================== */

export function useAdminCampaigns(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    adKeys.campaigns('admin', params),
    ENDPOINTS.admin.adCampaigns,
    params,
    isAuthenticated,
  );
}

export function useAdminCampaign(campaignId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: adKeys.campaign('admin', campaignId),
    queryFn: () => api.get(ENDPOINTS.admin.adCampaignById(campaignId)),
    enabled: isAuthenticated && Boolean(campaignId),
  });
}

export const useApproveCampaign = () =>
  useAdMutation(({ campaignId, note }) =>
    api.post(ENDPOINTS.admin.approveCampaign(campaignId), { note }),
  );

export const useRejectCampaign = () =>
  useAdMutation(({ campaignId, reason }) =>
    api.post(ENDPOINTS.admin.rejectCampaign(campaignId), { reason }),
  );

export const useAdminPauseCampaign = () =>
  useAdMutation(({ campaignId, reason }) =>
    api.post(ENDPOINTS.admin.pauseCampaign(campaignId), { reason }),
  );

/**
 * Lift a moderation pause.
 *
 * Separate from `useResumeCampaign` because it posts to the ADMIN route, which
 * is the only one that may resume a campaign an administrator paused. The rule
 * itself lives in the service; this is the button that calls it.
 */
export const useAdminResumeCampaign = () =>
  useAdMutation(({ campaignId }) =>
    api.post(ENDPOINTS.admin.resumeCampaign(campaignId), {}),
  );

export const useAdminEndCampaign = () =>
  useAdMutation(({ campaignId }) => api.post(ENDPOINTS.admin.endCampaign(campaignId), {}));
