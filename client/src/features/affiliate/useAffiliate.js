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
 * the page can choose between "no affiliate account" and the application's
 * status (pending, approved, suspended, rejected, closed) from one call. Treating a 404 as a state is how a loading spinner ends up
 * flickering into an error nobody meant.
 */

export const affiliateKeys = {
  all: ['affiliate'],
  me: ['affiliate', 'me'],
  dashboard: ['affiliate', 'dashboard'],
  referrals: (params) => ['affiliate', 'referrals', params],
  commissions: (params) => ['affiliate', 'commissions', params],
  commission: (id) => ['affiliate', 'commission', id],
  adminQueue: (params) => ['affiliate', 'admin', 'queue', params],
  adminAffiliate: (id) => ['affiliate', 'admin', 'detail', id],
  adminCommissions: (id, params) => ['affiliate', 'admin', 'commissions', id, params],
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
 * Whether the affiliate programme is open to new applications, as a Super Admin
 * set it. Public (the Create Account page is signed out), and always read
 * fresh: a cached "open" would let somebody fill in a form the server refuses.
 *
 * There is no "join" hook: the one way to apply is `POST /auth/register` with
 * an `affiliateApplication`, sent by the Create Account page.
 */
export function useRegistrationOptions() {
  return useQuery({
    queryKey: ['auth', 'registration-options'],
    queryFn: () => api.get(ENDPOINTS.auth.registrationOptions),
    staleTime: 0,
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

/* -------------------------------------------------------------------------- *
 * Admin review
 * -------------------------------------------------------------------------- */

/**
 * The console's affiliate list.
 *
 * These live here rather than in a `features/admin` folder for the same reason
 * the seller verification hooks live in `features/vendor/useVendor.js`: the
 * SCREEN belongs to the console, but the DOMAIN is the affiliate programme, and
 * one feature folder owning one domain is what stops a status label or a rate
 * format being defined twice and drifting.
 */
export function useAffiliateQueue(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: affiliateKeys.adminQueue(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.affiliates, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
  });
}

/** One account, with stats recomputed server-side from the commission rows. */
export function useAdminAffiliate(affiliateId) {
  return useQuery({
    queryKey: affiliateKeys.adminAffiliate(affiliateId),
    queryFn: () => api.get(ENDPOINTS.admin.affiliateById(affiliateId)),
    enabled: Boolean(affiliateId),
  });
}

export function useAdminAffiliateCommissions(affiliateId, params = { page: 1, limit: 10 }) {
  return useQuery({
    queryKey: affiliateKeys.adminCommissions(affiliateId, params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.affiliateCommissions(affiliateId), {
        params,
      });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: Boolean(affiliateId),
  });
}

function useAdminAffiliateMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    /**
     * The whole affiliate namespace, not just the one row. A decision changes
     * the queue, the detail pane and the affiliate's own dashboard at once, and
     * a stale queue still listing an account that was just activated is how the
     * same decision gets taken twice.
     */
    onSuccess: () => queryClient.invalidateQueries({ queryKey: affiliateKeys.all }),
  });
}

/**
 * The one decision endpoint, mirroring the server: a single call carrying a
 * decision rather than four verbs, so every outcome is audited identically.
 * The service asserts the transition, so an invalid decision for the current
 * status comes back as a refusal rather than being filtered out here.
 */
export const useReviewAffiliate = () =>
  useAdminAffiliateMutation(({ affiliateId, decision, reason }) =>
    api.post(ENDPOINTS.admin.reviewAffiliate(affiliateId), { decision, reason }),
  );

/** Commission rate, eligible channels and attribution window. Audited. */
export const useConfigureAffiliate = () =>
  useAdminAffiliateMutation(({ affiliateId, patch }) =>
    api.patch(ENDPOINTS.admin.affiliateConfiguration(affiliateId), patch),
  );
