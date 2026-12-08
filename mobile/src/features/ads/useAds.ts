import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type ApiEnvelope } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';

/**
 * ==========================================================================
 *  SPONSORED ADS — the seller's campaigns  (`features/ads/useAds.js`)
 * ==========================================================================
 *
 * The same routes the website's advertising desk uses (`/vendor/ads/...`), so a
 * campaign created on a laptop is here on the phone and the other way round.
 *
 * NOTHING HERE COMPUTES MONEY OR DECIDES ELIGIBILITY
 * --------------------------------------------------
 * Budget, spend, remaining and click rate arrive already computed in integer
 * paise (or integer basis points) and are shown as they are. `isServable` is
 * the server's too — the app never works out for itself whether a campaign is
 * live, because it would have to copy the state machine and the eligibility
 * check to do so.
 *
 * Every lifecycle call posts an INTENT. The server's state machine decides
 * whether it is legal, and a stale screen earns a 409 that says why.
 */

/** `/vendor/ads/*` — the paths the web client's `ENDPOINTS.vendor.ads` names. */
export const AD_ENDPOINTS = {
  campaigns: '/vendor/ads/campaigns',
  campaignById: (id: string) => `/vendor/ads/campaigns/${id}`,
  submit: (id: string) => `/vendor/ads/campaigns/${id}/submit`,
  pause: (id: string) => `/vendor/ads/campaigns/${id}/pause`,
  resume: (id: string) => `/vendor/ads/campaigns/${id}/resume`,
  end: (id: string) => `/vendor/ads/campaigns/${id}/end`,
  reopen: (id: string) => `/vendor/ads/campaigns/${id}/reopen`,
  report: (id: string) => `/vendor/ads/campaigns/${id}/report`,
  pickProducts: '/vendor/pickers/products',
  pickCategories: '/vendor/pickers/categories',
} as const;

export type CampaignStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'APPROVED'
  | 'ACTIVE'
  | 'PAUSED'
  | 'ENDED'
  | 'REJECTED';

export type CampaignTarget = 'PRODUCT' | 'CATEGORY';

/** `SponsoredCampaign.toSellerJSON()`. Money is integer paise. */
export interface Campaign {
  id: string;
  name: string;
  status: CampaignStatus | string;
  targetType: CampaignTarget;
  productId: string | null;
  categoryId: string | null;
  channel: string;
  budget: number;
  spend: number;
  remainingBudget: number;
  pricingModel: string;
  bidAmount: number;
  startAt: string;
  endAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  pausedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  stats: { impressions: number; clicks: number; ctrBasisPoints: number };
  /** The server's answer to "is it being shown right now". */
  isServable: boolean;
  timeline: { status: string; at: string; byType?: string | null; note?: string | null }[];
  createdAt: string;
  updatedAt: string;
}

/** `sponsorship.service.js` `reportFor`. */
export interface CampaignReport {
  campaignId: string;
  status: string;
  budget: number;
  spend: number;
  remainingBudget: number;
  bidAmount: number;
  pricingModel: string;
  impressions: number;
  clicks: number;
  chargedEvents: number;
  totalChargedFromEvents: number;
  ctrBasisPoints: number;
  startAt: string;
  endAt: string;
  isServable: boolean;
}

export type Pagination = NonNullable<NonNullable<ApiEnvelope<unknown>['meta']>['pagination']>;

export interface Paged<T> {
  items: T[];
  pagination: Pagination | null;
}

/** One page of a paginated list, with the server's own page arithmetic. */
export async function fetchPage<T>(
  path: string,
  params: Record<string, string | number | boolean | undefined | null>,
  signal?: AbortSignal,
): Promise<Paged<T>> {
  const envelope = await api.envelope<T[]>(path, { params, signal });
  return { items: envelope.data ?? [], pagination: envelope.meta?.pagination ?? null };
}

/** `createCampaignSchema` — exactly the fields the website's form sends. */
export interface CreateCampaignInput {
  name: string;
  targetType: CampaignTarget;
  productId?: string;
  categoryId?: string;
  /** Integer paise. */
  budget: number;
  /** Integer paise. */
  bidAmount: number;
  /** ISO timestamps. */
  startAt: string;
  endAt: string;
}

/** A draft edit — the website changes the budget and the cost per click. */
export interface UpdateCampaignInput {
  campaignId: string;
  budget?: number;
  bidAmount?: number;
}

export const adKeys = {
  all: ['ads'] as const,
  campaigns: (params: object) => ['ads', 'vendor', 'campaigns', params] as const,
  campaign: (id: string) => ['ads', 'vendor', 'campaign', id] as const,
  report: (id: string) => ['ads', 'report', id] as const,
  pickProducts: (params: object) => ['ads', 'picker', 'products', params] as const,
  pickCategories: (q: string) => ['ads', 'picker', 'categories', q] as const,
};

export function useVendorCampaigns(params: { page: number; limit: number; status?: string }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: adKeys.campaigns(params),
    queryFn: ({ signal }) => fetchPage<Campaign>(AD_ENDPOINTS.campaigns, params, signal),
    enabled: isAuthenticated,
    // Turning the page keeps the last one on screen instead of flashing a spinner.
    placeholderData: keepPreviousData,
  });
}

export function useVendorCampaign(campaignId: string | undefined) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: adKeys.campaign(campaignId ?? ''),
    queryFn: ({ signal }) =>
      api.get<{ campaign: Campaign }>(AD_ENDPOINTS.campaignById(campaignId!), { signal }),
    enabled: isAuthenticated && Boolean(campaignId),
  });
}

export function useCampaignReport(campaignId: string | undefined) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: adKeys.report(campaignId ?? ''),
    queryFn: ({ signal }) =>
      api.get<{ report: CampaignReport }>(AD_ENDPOINTS.report(campaignId!), { signal }),
    enabled: isAuthenticated && Boolean(campaignId),
  });
}

function useAdMutation<TInput>(mutationFn: (input: TInput) => Promise<{ campaign: Campaign }>) {
  const queryClient = useQueryClient();

  return useMutation({
    // Automatic retry is right for reads and wrong for submitting a campaign
    // for review or ending one. Never re-send what the server did not confirm.
    retry: 0,
    mutationFn,
    // The list, the campaign and its report all move together.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adKeys.all }),
  });
}

export const useCreateCampaign = () =>
  useAdMutation((payload: CreateCampaignInput) =>
    api.post<{ campaign: Campaign }>(AD_ENDPOINTS.campaigns, payload),
  );

export const useUpdateCampaign = () =>
  useAdMutation(({ campaignId, ...patch }: UpdateCampaignInput) =>
    api.patch<{ campaign: Campaign }>(AD_ENDPOINTS.campaignById(campaignId), patch),
  );

export const useSubmitCampaign = () =>
  useAdMutation(({ campaignId }: { campaignId: string }) =>
    api.post<{ campaign: Campaign }>(AD_ENDPOINTS.submit(campaignId), {}),
  );

export const usePauseCampaign = () =>
  useAdMutation(({ campaignId }: { campaignId: string }) =>
    api.post<{ campaign: Campaign }>(AD_ENDPOINTS.pause(campaignId), {}),
  );

export const useResumeCampaign = () =>
  useAdMutation(({ campaignId }: { campaignId: string }) =>
    api.post<{ campaign: Campaign }>(AD_ENDPOINTS.resume(campaignId), {}),
  );

export const useEndCampaign = () =>
  useAdMutation(({ campaignId }: { campaignId: string }) =>
    api.post<{ campaign: Campaign }>(AD_ENDPOINTS.end(campaignId), {}),
  );

export const useReopenCampaign = () =>
  useAdMutation(({ campaignId }: { campaignId: string }) =>
    api.post<{ campaign: Campaign }>(AD_ENDPOINTS.reopen(campaignId), {}),
  );

/* ========================================================================== *
 * Pickers — `/vendor/pickers/*`
 *
 * A typeahead where a form would otherwise want a 24-character id. A
 * CONVENIENCE, not a permission: every route that receives the chosen id
 * re-checks ownership, lifecycle and channel against the signed-in seller.
 * ========================================================================== */

/** `vendorPickers.controller.js` `pickProducts`. */
export interface PickedProduct {
  id: string;
  name: string;
  sku: string | null;
  brand: string | null;
  status: string;
  channels: string[];
  thumbnail: string | null;
  /** Published, so it can be advertised. */
  sellable: boolean;
}

/** `vendorPickers.controller.js` `pickCategories`. */
export interface PickedCategory {
  id: string;
  name: string;
  slug: string;
  /** Tells apart identically-named categories under different parents. */
  path: string | null;
  depth: number;
}

export function useProductPicker(
  input: { q: string; channel?: 'B2C' | 'B2B'; sellableOnly?: boolean },
  enabled: boolean,
) {
  const params = {
    ...(input.q ? { q: input.q } : {}),
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.sellableOnly ? { sellableOnly: true } : {}),
    limit: 10,
  };

  return useQuery({
    queryKey: adKeys.pickProducts(params),
    queryFn: ({ signal }) =>
      api.get<{ products: PickedProduct[] }>(AD_ENDPOINTS.pickProducts, { params, signal }),
    // Only while the picker is open. A closed picker should cost nothing.
    enabled,
    staleTime: 30_000,
  });
}

export function useCategoryPicker(q: string, enabled: boolean) {
  return useQuery({
    queryKey: adKeys.pickCategories(q),
    queryFn: ({ signal }) =>
      api.get<{ categories: PickedCategory[] }>(AD_ENDPOINTS.pickCategories, {
        params: { ...(q ? { q } : {}), limit: 25 },
        signal,
      }),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * A typed `YYYY-MM-DD` to the ISO timestamp the website's date field sends
 * (`new Date('2026-11-01').toISOString()`), or null if it is not a real date.
 */
export function dateInputToIso(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;

  const date = new Date(`${match[1]}-${match[2]}-${match[3]}`);
  if (Number.isNaN(date.getTime())) return null;
  // `2026-02-31` parses on some engines by rolling into March. Not a real date.
  if (date.toISOString().slice(0, 10) !== value.trim()) return null;

  return date.toISOString();
}
