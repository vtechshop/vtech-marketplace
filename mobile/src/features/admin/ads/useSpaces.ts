import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { fetchPage } from '../finance/shared';

/**
 * ==========================================================================
 *  SPONSORED SPACES, THEIR MONTHLY AUCTIONS AND THE CREATIVE THAT RUNS IN THEM
 *  — the admin half of `features/spaces/useSpaces.js` on the website.
 * ==========================================================================
 *
 * Every route here requires `sponsorship:moderate`.
 *
 * NOTHING HERE DECIDES ANYTHING. The reserve price arrives as integer paise and
 * is rendered as-is. Whether a placement/category pairing is legal is the
 * server's rule. Close and award call the same service path the scheduler
 * calls, so a manual intervention cannot produce a result the automatic sweep
 * could not — and there is no bid action, because an auction the house can
 * enter is not an auction.
 *
 * `retry: 0` on every mutation: a space key is unique, so a retried create
 * earns a refusal rather than a duplicate, but leaning on that to clean up
 * after a retry we chose to send is the wrong way round.
 */

const PATHS = {
  spaces: '/admin/sponsored-spaces',
  space: (id: string) => `/admin/sponsored-spaces/${id}`,
  spaceActive: (id: string) => `/admin/sponsored-spaces/${id}/active`,

  auctions: '/admin/ad-auctions',
  auctionBids: (id: string) => `/admin/ad-auctions/${id}/bids`,
  closeAuction: (id: string) => `/admin/ad-auctions/${id}/close`,
  awardAuction: (id: string) => `/admin/ad-auctions/${id}/award`,
  cancelAuction: (id: string) => `/admin/ad-auctions/${id}/cancel`,
  housekeeping: '/admin/ad-auctions/housekeeping',

  contentQueue: '/admin/ad-bookings/content',
  approveContent: (id: string) => `/admin/ad-bookings/${id}/content/approve`,
  rejectContent: (id: string) => `/admin/ad-bookings/${id}/content/reject`,
};

/* ========================================================================== *
 * Spaces — the advertising inventory
 * ========================================================================== */

/** `SponsoredSpace.toAdminJSON()`. */
export interface SponsoredSpace {
  id: string;
  key: string;
  name: string;
  placement: 'HOME' | 'CATEGORY' | string;
  categoryId: string | null;
  reservePrice: number;
  isActive: boolean;
  description: string | null;
}

/** `createSpaceSchema`. `reservePrice` is integer paise. */
export interface CreateSpaceInput {
  key: string;
  name: string;
  placement: string;
  categoryId?: string;
  reservePrice: number;
  description?: string;
}

/**
 * `updateSpaceSchema` — only what changed is sent. The key is not here, and
 * cannot be: it is the space's permanent address.
 */
export interface UpdateSpacePatch {
  name?: string;
  reservePrice?: number;
  description?: string | null;
}

export const spaceKeys = {
  all: ['admin', 'sponsored-spaces'] as const,
  list: (params: { page: number; limit: number }) => ['admin', 'sponsored-spaces', 'list', params] as const,
};

export function useSponsoredSpaces(params: { page: number; limit: number }, enabled = true) {
  return useQuery({
    queryKey: spaceKeys.list(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<SponsoredSpace>(PATHS.spaces, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

function useSpaceMutation<TInput>(mutationFn: (input: TInput) => Promise<{ space: SponsoredSpace }>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: spaceKeys.all }),
  });
}

export const useCreateSpace = () =>
  useSpaceMutation((payload: CreateSpaceInput) => api.post(PATHS.spaces, payload));

export const useUpdateSpace = () =>
  useSpaceMutation((input: { spaceId: string; patch: UpdateSpacePatch }) =>
    api.patch(PATHS.space(input.spaceId), input.patch),
  );

/**
 * Activation is its own call, matching the server.
 *
 * Retiring a space takes inventory off sale; renaming it does not. Folding them
 * into one mutation would mean a typo correction could carry an `isActive` the
 * caller never meant to send.
 */
export const useSetSpaceActive = () =>
  useSpaceMutation((input: { spaceId: string; isActive: boolean }) =>
    api.patch(PATHS.spaceActive(input.spaceId), { isActive: input.isActive }),
  );

/* ========================================================================== *
 * Monthly placement auctions — administrative oversight
 * ========================================================================== */

/** `SpaceAuction.toAdminJSON()`. */
export interface AdminAuction {
  id: string;
  spaceId: string | null;
  space: { id: string; key: string; name: string } | null;
  period: string;
  periodStart: string;
  periodEnd: string;
  bidsOpenAt: string;
  bidsCloseAt: string;
  status: string;
  reservePrice: number;
  highestBid: { bidId: string | null; sellerId: string | null; amount: number; at: string } | null;
  bidCount: number;
  winnerId: string | null;
  winningAmount: number | null;
  paymentDeadlineAt: string | null;
  winnerSettledAt: string | null;
  cancelReason: string | null;
}

/** `SpaceBid.toAdminJSON()` — the one surface that names a bidder. */
export interface AdminBid {
  id: string;
  sellerId: string | null;
  amount: number;
  status: string;
  placedAt: string;
}

/** What the housekeeping pass reports having done. */
export interface HousekeepingResult {
  generated?: { created?: number };
  opened?: { opened?: number };
  closed?: { closed?: number };
  awarded?: { awarded?: number };
}

export interface AuctionListParams {
  page: number;
  limit: number;
  status?: string;
}

export const auctionKeys = {
  all: ['admin', 'space-auctions'] as const,
  list: (params: AuctionListParams) => ['admin', 'space-auctions', 'list', params] as const,
  bids: (id: string) => ['admin', 'space-auctions', 'bids', id] as const,
};

export function useSpaceAuctions(params: AuctionListParams, enabled = true) {
  return useQuery({
    queryKey: auctionKeys.list(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<AdminAuction>(PATHS.auctions, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

/**
 * One auction's full bid history, bidders included.
 *
 * There is no vendor equivalent of this, and that is the point: open bidding
 * publishes the leading amount, never the list or the identities.
 */
export function useAuctionBids(auctionId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: auctionKeys.bids(auctionId ?? ''),
    enabled: enabled && Boolean(auctionId),
    queryFn: ({ signal }) => fetchPage<AdminBid>(PATHS.auctionBids(auctionId!), { page: 1, limit: 50 }, signal),
  });
}

/**
 * The whole auction namespace, not just the row. Closing changes the list and
 * the bid statuses at once, and a stale list still offering "close" on a closed
 * auction is how the same action gets taken twice.
 */
function useAuctionMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: auctionKeys.all }),
  });
}

export const useCloseAuction = () =>
  useAuctionMutation((input: { auctionId: string }) =>
    api.post<{ auction: AdminAuction }>(PATHS.closeAuction(input.auctionId), {}),
  );

export const useAwardAuction = () =>
  useAuctionMutation((input: { auctionId: string }) =>
    api.post<{ auction: AdminAuction }>(PATHS.awardAuction(input.auctionId), {}),
  );

export const useCancelAuction = () =>
  useAuctionMutation((input: { auctionId: string; reason?: string }) =>
    api.post<{ auction: AdminAuction }>(PATHS.cancelAuction(input.auctionId), {
      ...(input.reason && { reason: input.reason }),
    }),
  );

/** The same pass the scheduler runs, on demand. */
export const useRunAuctionHousekeeping = () =>
  useAuctionMutation((_input: void) => api.post<HousekeepingResult>(PATHS.housekeeping, {}));

/* ========================================================================== *
 * Creative — moderation
 * ========================================================================== */

/** The creative a winner wants to run. `product` is the product's id. */
export interface BookingContent {
  product?: string | null;
  headline?: string | null;
  subtext?: string | null;
  imageUrl?: string | null;
  ctaUrl?: string | null;
}

/** A row of `GET /admin/ad-bookings/content`: the booking, its working copy and what is running. */
export interface ContentBooking {
  id: string;
  sellerId: string | null;
  space: { id: string; key: string; name: string; placement: string } | null;
  period: string;
  winningAmount: number;
  approvalStatus: string;
  rejectionReason: string | null;
  content: BookingContent | null;
  approvedContent: BookingContent | null;
}

export interface ContentQueueParams {
  page: number;
  limit: number;
  approvalStatus: string;
}

export const contentKeys = {
  all: ['admin', 'ad-content'] as const,
  queue: (params: ContentQueueParams) => ['admin', 'ad-content', 'queue', params] as const,
};

export function useContentQueue(params: ContentQueueParams, enabled = true) {
  return useQuery({
    queryKey: contentKeys.queue(params),
    enabled,
    queryFn: ({ signal }) => fetchPage<ContentBooking>(PATHS.contentQueue, { ...params }, signal),
    placeholderData: keepPreviousData,
  });
}

function useContentMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: contentKeys.all }),
  });
}

/** Approving takes a SNAPSHOT of the working copy; that snapshot is what serves. */
export const useApproveContent = () =>
  useContentMutation((input: { bookingId: string }) => api.post(PATHS.approveContent(input.bookingId), {}));

/** A reason is required by the server — the vendor has to know what to change. */
export const useRejectContent = () =>
  useContentMutation((input: { bookingId: string; reason: string }) =>
    api.post(PATHS.rejectContent(input.bookingId), { reason: input.reason }),
  );
