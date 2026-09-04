import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { AffiliateProfileDTO, CommissionDTO } from '../../api/types';

/**
 * ==========================================================================
 *  AFFILIATE QUERIES  (Phase P C4)
 * ==========================================================================
 *
 * READ ONLY, and that is the design rather than an omission.
 *
 * An affiliate does not create anything from a phone. They share a link and
 * watch what it earns. Attribution is created by the CUSTOMER signing in and
 * following a referral; a commission is created by the SERVER when an order
 * settles; a payout is claimed through an existing flow with its own
 * safeguards. None of that belongs behind a button on an affiliate's handset.
 *
 * ---------------------------------------------------------------------------
 * WHAT THE SERVER DELIBERATELY DOES NOT SEND, AND THE APP NEVER ASKS FOR
 * ---------------------------------------------------------------------------
 * The commission list carries an amount, a status and an order NUMBER — never
 * the customer's identity, their address, or what they bought. An affiliate is
 * paid for introducing somebody, not entitled to watch them shop.
 *
 * That boundary is enforced by the DTO on the server. This layer simply never
 * reaches beyond it, and the screens render only what arrives.
 */

export const affiliateKeys = {
  all: ['affiliate'] as const,
  profile: () => [...affiliateKeys.all, 'profile'] as const,
  commissions: (status?: string) =>
    [...affiliateKeys.all, 'commissions', status ?? 'all'] as const,
  referrals: () => [...affiliateKeys.all, 'referrals'] as const,
  payouts: () => [...affiliateKeys.all, 'payouts'] as const,
};

/**
 * The affiliate's own profile.
 *
 * Answers for a NON-affiliate too, with `isRegistered: false`, so a screen can
 * choose between "join the programme" and "your dashboard" in one call rather
 * than treating a 404 as a state.
 */
export function useAffiliateProfile() {
  return useQuery({
    queryKey: affiliateKeys.profile(),
    queryFn: ({ signal }) =>
      api.get<{ affiliate: AffiliateProfileDTO | null; isRegistered: boolean }>(
        ENDPOINTS.affiliate.me,
        { signal },
      ),
    staleTime: 60_000,
  });
}

/**
 * Earnings.
 *
 * `status` reflects the commission lifecycle the server owns — PENDING while
 * the return window is open, APPROVED, PAYABLE once the hold lapses, PAID
 * after a payout, REVERSED if the order was refunded. The app displays the
 * label; it never decides that a commission has become payable, because that
 * decision releases money.
 */
export function useCommissions(status?: string) {
  return useQuery({
    queryKey: affiliateKeys.commissions(status),
    queryFn: ({ signal }) =>
      api.envelope<CommissionDTO[]>(ENDPOINTS.affiliate.commissions, {
        params: { limit: 20, status },
        signal,
      }),
    staleTime: 30_000,
  });
}

/**
 * Referrals.
 *
 * Counts and dates only. The server's DTO carries no customer identity, and an
 * affiliate dashboard that listed who signed up would turn a referral
 * programme into a surveillance feed.
 */
export function useReferrals() {
  return useQuery({
    queryKey: affiliateKeys.referrals(),
    queryFn: ({ signal }) =>
      api.envelope<Record<string, unknown>[]>(ENDPOINTS.affiliate.referrals, {
        params: { limit: 20 },
        signal,
      }),
    staleTime: 60_000,
  });
}

/**
 * Payout history.
 *
 * Amounts, statuses and dates. No beneficiary detail: the platform never
 * stores a full account number in any form, and the payout DTO exposes only a
 * last-4 (Phase K).
 */
export function useAffiliatePayouts() {
  return useQuery({
    queryKey: affiliateKeys.payouts(),
    queryFn: ({ signal }) =>
      api.envelope<Record<string, unknown>[]>(ENDPOINTS.affiliate.payouts, {
        params: { limit: 20 },
        signal,
      }),
    staleTime: 30_000,
  });
}
