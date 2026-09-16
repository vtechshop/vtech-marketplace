import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';

/**
 * Affiliate hooks.
 *
 * NOTHING HERE COMPUTES MONEY
 * ---------------------------
 * Every figure — commission amount, reversed amount, the earnings breakdown —
 * arrives already computed in integer paise and is rendered as-is. There is no
 * multiplication anywhere in this file, which is the property that keeps a
 * dashboard from disagreeing with what an affiliate is actually paid.
 *
 * `GET /me` ANSWERS FOR NON-AFFILIATES TOO
 * ----------------------------------------
 * It returns `{ affiliate: null, isRegistered: false }` rather than a 404, so
 * the page can choose between "join the programme" and "your dashboard" from
 * one call. Treating a 404 as a state is how a loading spinner ends up
 * flickering into an error nobody meant.
 */

export const affiliateKeys = {
  all: ['affiliate'],
  me: ['affiliate', 'me'],
  dashboard: ['affiliate', 'dashboard'],
  referrals: (params) => ['affiliate', 'referrals', params],
  commissions: (params) => ['affiliate', 'commissions', params],
  commission: (id) => ['affiliate', 'commission', id],
};

/** The caller's affiliate profile, or `null` when they have not joined. */
export function useAffiliateProfile() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.me,
    queryFn: () => api.get(ENDPOINTS.affiliate.me),
    enabled: isAuthenticated,
  });
}

/**
 * The dashboard.
 *
 * `enabled` is gated on the caller actually being an affiliate — the endpoint
 * is permission-guarded, so firing it for everybody would mean a 403 on every
 * page load for every ordinary customer.
 */
export function useAffiliateDashboard({ enabled = true } = {}) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.dashboard,
    queryFn: () => api.get(ENDPOINTS.affiliate.dashboard),
    enabled: isAuthenticated && enabled,
  });
}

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

export function useAffiliateReferrals(params = { page: 1, limit: 20 }, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    affiliateKeys.referrals(params),
    ENDPOINTS.affiliate.referrals,
    params,
    isAuthenticated && enabled,
  );
}

export function useAffiliateCommissions(params = { page: 1, limit: 20 }, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    affiliateKeys.commissions(params),
    ENDPOINTS.affiliate.commissions,
    params,
    isAuthenticated && enabled,
  );
}

export function useAffiliateCommission(commissionId) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.commission(commissionId),
    queryFn: () => api.get(ENDPOINTS.affiliate.commissionById(commissionId)),
    enabled: isAuthenticated && Boolean(commissionId),
  });
}

function useAffiliateMutation(mutationFn, { afterSuccess } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    // `retry: false` — automatic retry is right for reads and wrong for
    // joining a programme or claiming a referral. The server is idempotent
    // anyway; leaning on that to clean up after a retry we chose to send is
    // the wrong way round.
    retry: false,
    mutationFn,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: affiliateKeys.all });
      await afterSuccess?.();
    },
  });
}

/**
 * Joining grants AFFILIATE on the server — and with it the commission and payout
 * permissions the programme's own pages are gated on — so the signed-in user in
 * AuthProvider is stale the moment this succeeds. Same reasoning, and the same
 * deliberately-caught re-read, as `useRegisterSeller`.
 */
export function useRegisterAffiliate() {
  const { refreshUser } = useAuth();
  return useAffiliateMutation((payload) => api.post(ENDPOINTS.affiliate.register, payload), {
    afterSuccess: () => refreshUser().catch(() => null),
  });
}

export const useUpdateAffiliateProfile = () =>
  useAffiliateMutation((patch) => api.patch(ENDPOINTS.affiliate.me, patch));

/**
 * Claim a referral code for the signed-in customer.
 *
 * The customer is the caller — there is no field through which somebody could
 * attribute another person. Used by the landing page when a visitor arrives on
 * `?ref=CODE` and then signs in.
 */
export const useClaimReferral = () =>
  useAffiliateMutation(({ code, source }) =>
    api.post(ENDPOINTS.affiliate.attribute, { code, ...(source && { source }) }),
  );
