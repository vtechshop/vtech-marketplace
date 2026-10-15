import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import type {
  AffiliateBalanceResponse,
  AffiliateCommission,
  AffiliateDashboard,
  AffiliateMe,
  AffiliatePayout,
  AffiliateProfile,
  PayoutDestination,
  PayoutDestinationInput,
  RegisterAffiliateInput,
} from './types';

/**
 * ==========================================================================
 *  THE AFFILIATE PROGRAMME — `features/affiliate/useAffiliate.js` and the
 *  affiliate half of `features/settlement/useSettlement.js`
 * ==========================================================================
 *
 * The same routes the website calls, with the same bodies. An application made
 * here is the one an administrator reviews on the web console; a payout
 * requested here is the one the website lists.
 *
 * NOTHING HERE COMPUTES MONEY. Every figure — a commission, what was reversed,
 * the balance — arrives already worked out in integer paise and is shown as it
 * is. There is no multiplication in this file, which is what keeps this screen
 * from disagreeing with what an affiliate is actually paid.
 *
 * WHAT THE APP SENDS IS SMALL ON PURPOSE. Joining sends a name and two optional
 * lines. A payout request sends an idempotency key and nothing else: no amount,
 * no destination, no choice of commissions. The server works out the rest from
 * the signed-in account, so there is no field through which a request could
 * name somebody else's money.
 *
 * NO CUSTOMER, ANYWHERE. A referral carries an opaque six-character suffix and
 * a commission carries an order NUMBER. The server's serializers send nothing
 * more, and this layer never reaches for it.
 */

/** `/api/v1/affiliate/*` — `server/src/modules/affiliate/affiliate.routes.js`. */
const PATHS = {
  register: '/affiliate/register',
  me: '/affiliate/me',
  dashboard: '/affiliate/dashboard',
  attribute: '/affiliate/attribute',
  commissions: '/affiliate/commissions',
  commissionById: (id: string) => `/affiliate/commissions/${id}`,
  payouts: '/affiliate/payouts',
  payoutBalance: '/affiliate/payouts/balance',
  payoutDestination: '/affiliate/payouts/destination',
};

const PAGE_SIZE = 20;

export const affiliateKeys = {
  all: ['affiliate'] as const,
  me: () => [...affiliateKeys.all, 'me'] as const,
  dashboard: () => [...affiliateKeys.all, 'dashboard'] as const,
  commissions: (status: string) => [...affiliateKeys.all, 'commissions', status || 'all'] as const,
  commission: (id: string) => [...affiliateKeys.all, 'commission', id] as const,
  balance: () => [...affiliateKeys.all, 'payouts', 'balance'] as const,
  payouts: () => [...affiliateKeys.all, 'payouts', 'history'] as const,
};

/**
 * The caller's affiliate profile, or `null` when they have not joined.
 *
 * `GET /me` answers for a non-affiliate too, with `isRegistered: false` rather
 * than a 404, so a screen chooses between "join the programme" and "your
 * dashboard" from one call and never has to treat an error as a state.
 */
/**
 * `enabled` lets a screen other than the affiliate one (the Profile) ask only
 * for an account that can hold affiliate earnings. Default: whenever signed in.
 */
export function useAffiliateProfile(enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.me(),
    queryFn: ({ signal }) => api.get<AffiliateMe>(PATHS.me, { signal }),
    enabled: isAuthenticated && enabled,
  });
}

/**
 * The dashboard: stats recomputed from the commissions, the rate that will
 * actually apply, and the five most recent referrals and commissions.
 *
 * `enabled` is for the caller to say "this account is an affiliate". The route
 * needs an affiliate permission, so asking for everybody would be a refusal on
 * every visit by an ordinary customer.
 */
export function useAffiliateDashboard(enabled: boolean) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.dashboard(),
    queryFn: ({ signal }) => api.get<AffiliateDashboard>(PATHS.dashboard, { signal }),
    enabled: isAuthenticated && enabled,
  });
}

/**
 * The commission ledger, a page at a time.
 *
 * `status` is one of the server's commission states or '' for all of them. The
 * server pages this list, so the screen asks for the next page as it is
 * reached rather than for everything at once.
 */
export function useAffiliateCommissions(status: string) {
  const { isAuthenticated } = useAuth();

  return useInfiniteQuery({
    queryKey: affiliateKeys.commissions(status),
    queryFn: ({ pageParam, signal }) =>
      api.envelope<AffiliateCommission[]>(PATHS.commissions, {
        params: { page: pageParam, limit: PAGE_SIZE, status: status || undefined },
        signal,
      }),
    initialPageParam: 1,
    getNextPageParam: (last) => {
      const pagination = last.meta?.pagination;
      return pagination?.hasNextPage ? pagination.page + 1 : undefined;
    },
    enabled: isAuthenticated,
  });
}

/** One commission. Somebody else's is a 404 — the server never confirms it exists. */
export function useAffiliateCommission(commissionId: string | undefined) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.commission(commissionId ?? ''),
    queryFn: ({ signal }) =>
      api.get<{ commission: AffiliateCommission }>(PATHS.commissionById(commissionId as string), {
        signal,
      }),
    enabled: isAuthenticated && Boolean(commissionId),
  });
}

/**
 * The whole commission position and where it is paid to, in one call.
 *
 * All of it — pending, approved, available, paid, reversed — because an
 * affiliate looking at "₹0 available" needs to see what is sitting in
 * `approved` to know they have earned it and are waiting for the return window.
 */
export function useAffiliateBalance() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: affiliateKeys.balance(),
    queryFn: ({ signal }) => api.get<AffiliateBalanceResponse>(PATHS.payoutBalance, { signal }),
    enabled: isAuthenticated,
  });
}

/** Payout history, newest first, a page at a time. */
export function useAffiliatePayouts() {
  const { isAuthenticated } = useAuth();

  return useInfiniteQuery({
    queryKey: affiliateKeys.payouts(),
    queryFn: ({ pageParam, signal }) =>
      api.envelope<AffiliatePayout[]>(PATHS.payouts, {
        params: { page: pageParam, limit: 10 },
        signal,
      }),
    initialPageParam: 1,
    getNextPageParam: (last) => {
      const pagination = last.meta?.pagination;
      return pagination?.hasNextPage ? pagination.page + 1 : undefined;
    },
    enabled: isAuthenticated,
  });
}

/* -------------------------------------------------------------------------- *
 * Writes. None is retried: each is a decision somebody made once.
 * -------------------------------------------------------------------------- */

/**
 * Apply to join.
 *
 * Joining grants the AFFILIATE role on the server, and with it the permissions
 * the commission and payout routes check — so the signed-in user held by the
 * app is out of date the moment this succeeds, and is read again. A failure to
 * re-read is not a failure to join, so it is not allowed to look like one.
 */
export function useRegisterAffiliate() {
  const queryClient = useQueryClient();
  const { refreshProfile } = useAuth();

  return useMutation({
    retry: 0,
    mutationFn: (input: RegisterAffiliateInput) =>
      api.post<{ affiliate: AffiliateProfile }>(PATHS.register, input),
    onSuccess: async () => {
      await refreshProfile().catch(() => null);
      await queryClient.invalidateQueries({ queryKey: affiliateKeys.all });
    },
  });
}

/**
 * Attach the SIGNED-IN customer to a referral code.
 *
 * The customer is whoever is signed in — there is no field through which
 * somebody could attribute another person — and the server decides whether the
 * code counts: an unknown code, a suspended affiliate and the affiliate's own
 * account are all refused there.
 */
export function useClaimReferral() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: 0,
    mutationFn: ({ code }: { code: string }) =>
      api.post<{ attributed: boolean; expiresAt: string | null }>(PATHS.attribute, { code }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: affiliateKeys.all }),
  });
}

/**
 * Where commission is paid to.
 *
 * The account number goes to the payout provider and is never stored by the
 * platform; only the masked form comes back. It is sent once, to this route,
 * and is not kept by the app after the request.
 */
export function useSetAffiliateDestination() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: 0,
    mutationFn: (input: PayoutDestinationInput) =>
      api.put<{ destination: PayoutDestination }>(PATHS.payoutDestination, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: affiliateKeys.all }),
  });
}

/**
 * Ask to be paid everything that has cleared.
 *
 * The request carries an idempotency key and nothing else. The amount, which
 * commissions are included and whether the account may be paid at all — an
 * active profile and a payable destination — are the server's to decide. The
 * same key sent twice is answered with the payout it already made.
 */
export function useRequestAffiliatePayout() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: 0,
    mutationFn: ({ idempotencyKey }: { idempotencyKey: string }) =>
      api.post<{ payout: AffiliatePayout; duplicate: boolean }>(PATHS.payouts, { idempotencyKey }),
    // Settled, not only succeeded: a refusal can mean the balance on screen is
    // stale, and the truth is one read away.
    onSettled: () => queryClient.invalidateQueries({ queryKey: affiliateKeys.all }),
  });
}
