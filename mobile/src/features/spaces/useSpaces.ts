import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import { fetchPage } from '../ads/useAds';

/**
 * ==========================================================================
 *  SPONSORED SPACES — the seller's side  (`features/spaces/useSpaces.js`)
 * ==========================================================================
 *
 * The monthly placement auctions, the placements a seller has won, paying for
 * them, and the creative that runs in them. The same routes as the website:
 * `/vendor/ad-auctions/*` and `/vendor/ad-bookings/*`.
 *
 * NOTHING HERE DECIDES ANYTHING
 * -----------------------------
 * A bid carries an amount and nothing else: the reserve, the increment, the
 * bidding window and the seller's standing are applied by the server, and its
 * refusal is shown as it gives it. `minimumNextBid` is displayed, never worked
 * out. A payment carries NO amount at all — the price is the winning bid, read
 * server-side from the booking — and nothing the app receives marks a payment
 * settled: a signature-verified webhook does that, and the app reads the result.
 *
 * NO RIVAL IS EVER NAMED. The seller's auction view carries the leading amount
 * and no bidder, so there is nothing here to leak even by accident.
 */

/** The paths the web client's `ENDPOINTS.vendor` names for this area. */
export const SPACE_ENDPOINTS = {
  auctions: '/vendor/ad-auctions',
  auctionById: (id: string) => `/vendor/ad-auctions/${id}`,
  placeBid: (id: string) => `/vendor/ad-auctions/${id}/bids`,
  myBids: '/vendor/ad-auctions/bids',
  bookings: '/vendor/ad-bookings',
  bookingPayments: (id: string) => `/vendor/ad-bookings/${id}/payments`,
  bookingContent: (id: string) => `/vendor/ad-bookings/${id}/content`,
  submitContent: (id: string) => `/vendor/ad-bookings/${id}/content/submit`,
} as const;

export type AuctionStatus = 'SCHEDULED' | 'OPEN' | 'CLOSED' | 'AWARDED' | 'UNSOLD' | 'CANCELLED';

/** `SpaceAuction.toVendorJSON()`. Money is integer paise. */
export interface VendorAuction {
  id: string;
  spaceId: string | null;
  space: {
    id: string;
    key: string;
    name: string;
    placement: 'HOME' | 'CATEGORY' | string;
    categoryId: string | null;
  } | null;
  /** `YYYY-MM`. */
  period: string;
  periodStart: string | null;
  periodEnd: string | null;
  bidsOpenAt: string | null;
  bidsCloseAt: string | null;
  status: AuctionStatus | string;
  reservePrice: number;
  /** The leading AMOUNT. Never who placed it. */
  highestBidAmount: number | null;
  /** The server's own figure: the reserve, or the leader plus the increment. */
  minimumNextBid: number | null;
  bidCount: number;
  isBiddable: boolean;
  youAreHighestBidder: boolean;
  /** Sent by the detail route only; the list reports standing, not the figure. */
  yourHighestBid: number | null;
  youWon: boolean;
  /** Only ever sent to the winner. */
  winningAmount: number | null;
  paymentDeadlineAt: string | null;
}

/** `SpaceBid.toOwnerJSON()`. */
export interface OwnBid {
  id: string;
  auctionId: string | null;
  spaceId: string | null;
  period: string;
  amount: number;
  status: 'PLACED' | 'OUTBID' | 'WON' | 'LOST' | 'EXPIRED_UNPAID' | string;
  placedAt: string;
}

/** `SpaceBooking.toOwnerJSON()`. */
export interface Booking {
  id: string;
  auctionId: string | null;
  spaceId: string | null;
  space: { id: string; key: string; name: string; placement: string } | null;
  period: string;
  periodStart: string | null;
  periodEnd: string | null;
  winningAmount: number;
  paymentStatus: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED' | string;
  paidAt: string | null;
  approvalStatus: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | string | null;
  rejectionReason: string | null;
  displayStatus: 'SCHEDULED' | 'LIVE' | 'ENDED' | 'CANCELLED' | string;
  /** The server's answer, with its reason when the answer is no. */
  canAssignContent: boolean;
  contentBlockedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `SpacePayment.toOwnerJSON()`. */
export interface BookingPayment {
  id: string;
  bookingId: string | null;
  amount: number;
  currency: string;
  provider: string | null;
  method: string | null;
  status: string;
  redirectUrl: string | null;
  expiresAt: string | null;
  paidAt: string | null;
  reference: string | null;
  failure: { code: string | null; message: string | null; at: string | null } | null;
  refundedAmount: number | null;
  refundedAt: string | null;
  createdAt: string;
}

/** The creative as the booking stores it. `product` is an id. */
export interface BookingContent {
  product?: string | null;
  headline?: string | null;
  subtext?: string | null;
  imageUrl?: string | null;
  imagePublicId?: string | null;
  ctaUrl?: string | null;
}

export interface BookingContentResponse {
  booking: Booking;
  /** The working copy. */
  content: BookingContent | null;
  /** The snapshot that actually serves — written only by a moderator's approval. */
  approvedContent: BookingContent | null;
}

/** `updateContentSchema`. Explicit null clears a field. */
export interface SaveContentInput {
  bookingId: string;
  productId: string | null;
  headline: string | null;
  subtext: string | null;
  imageUrl: string | null;
  ctaUrl: string | null;
}

/* ========================================================================== *
 * Auctions and bids
 * ========================================================================== */

export const vendorAuctionKeys = {
  all: ['vendor-ad-auctions'] as const,
  list: (params: object) => ['vendor-ad-auctions', 'list', params] as const,
  detail: (auctionId: string) => ['vendor-ad-auctions', 'detail', auctionId] as const,
  myBids: (params: object) => ['vendor-ad-auctions', 'my-bids', params] as const,
};

export function useVendorAuctions(params: { page: number; limit: number; status?: string }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorAuctionKeys.list(params),
    queryFn: ({ signal }) => fetchPage<VendorAuction>(SPACE_ENDPOINTS.auctions, params, signal),
    enabled: isAuthenticated,
    placeholderData: keepPreviousData,
  });
}

/**
 * One auction, as this seller may see it: the amounts, the server-computed
 * `minimumNextBid`, and this seller's own standing and highest bid.
 */
export function useVendorAuction(auctionId: string | null | undefined) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorAuctionKeys.detail(auctionId ?? ''),
    queryFn: ({ signal }) =>
      api.get<{ auction: VendorAuction }>(SPACE_ENDPOINTS.auctionById(auctionId!), { signal }),
    enabled: isAuthenticated && Boolean(auctionId),
    select: (data) => data?.auction ?? null,
  });
}

/** This seller's own bids, and nobody else's — the server scopes it to the session. */
export function useMyAdBids(params: { page: number; limit: number } = { page: 1, limit: 50 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorAuctionKeys.myBids(params),
    queryFn: ({ signal }) => fetchPage<OwnBid>(SPACE_ENDPOINTS.myBids, params, signal),
    enabled: isAuthenticated,
    placeholderData: keepPreviousData,
  });
}

/**
 * Place a bid. The amount — integer paise — is all the request carries.
 */
export function usePlaceAdBid() {
  const queryClient = useQueryClient();

  return useMutation({
    // A bid is money offered. Never re-send one the server did not confirm.
    retry: 0,
    mutationFn: ({ auctionId, amount }: { auctionId: string; amount: number }) =>
      api.post<{ bid: OwnBid }>(SPACE_ENDPOINTS.placeBid(auctionId), { amount }),
    // On a refusal too: an OUTBID 409 means the figures on screen are stale,
    // and the fresh ones should be there by the time the message is read.
    onSettled: () => queryClient.invalidateQueries({ queryKey: vendorAuctionKeys.all }),
  });
}

/* ========================================================================== *
 * Placements won, and paying for them
 * ========================================================================== */

export const bookingKeys = {
  all: ['ad-bookings'] as const,
  list: (params: object) => ['ad-bookings', 'list', params] as const,
  payments: (bookingId: string) => ['ad-bookings', 'payments', bookingId] as const,
};

export function useMyAdBookings(params: { page: number; limit: number }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: bookingKeys.list(params),
    queryFn: ({ signal }) => fetchPage<Booking>(SPACE_ENDPOINTS.bookings, params, signal),
    enabled: isAuthenticated,
    placeholderData: keepPreviousData,
  });
}

/**
 * The attempts against one booking. Fetched only when its panel is opened — a
 * page of placements should not open one request per row for a panel nobody
 * asked for.
 */
export function useBookingPayments(bookingId: string, enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: bookingKeys.payments(bookingId),
    queryFn: async ({ signal }) => {
      const response = await api.get<{ payments: BookingPayment[] }>(
        SPACE_ENDPOINTS.bookingPayments(bookingId),
        { signal },
      );
      return response?.payments ?? [];
    },
    enabled: isAuthenticated && Boolean(bookingId) && enabled,
  });
}

/**
 * Start paying for a won placement.
 *
 * SENDS NO AMOUNT. The request schema declares only an optional method, so
 * there is nowhere for a different figure to travel. A second tap is answered
 * with the attempt already open (`reused`), not a second one.
 */
export function usePayBooking() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: 0,
    mutationFn: ({ bookingId }: { bookingId: string }) =>
      api.post<{ payment: BookingPayment; reused: boolean }>(
        SPACE_ENDPOINTS.bookingPayments(bookingId),
        {},
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: bookingKeys.all }),
  });
}

/* ========================================================================== *
 * Creative
 * ========================================================================== */

export const contentKeys = {
  all: ['ad-content'] as const,
  mine: (bookingId: string) => ['ad-content', 'mine', bookingId] as const,
};

/**
 * The working copy AND the approved snapshot. Both, because a seller revising
 * an approved placement needs to see what is still running while the change is
 * reviewed. The server decides which is which.
 */
export function useBookingContent(bookingId: string, enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: contentKeys.mine(bookingId),
    queryFn: ({ signal }) =>
      api.get<BookingContentResponse>(SPACE_ENDPOINTS.bookingContent(bookingId), { signal }),
    enabled: isAuthenticated && Boolean(bookingId) && enabled,
  });
}

function useContentMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();

  return useMutation({
    retry: 0,
    mutationFn,
    onSuccess: () => {
      // The booking list carries the approval status too, so both move.
      void queryClient.invalidateQueries({ queryKey: contentKeys.all });
      void queryClient.invalidateQueries({ queryKey: bookingKeys.all });
    },
  });
}

export const useSaveContent = () =>
  useContentMutation(({ bookingId, ...patch }: SaveContentInput) =>
    api.patch<{ booking: Booking; content: BookingContent | null }>(
      SPACE_ENDPOINTS.bookingContent(bookingId),
      patch,
    ),
  );

export const useSubmitContent = () =>
  useContentMutation(({ bookingId }: { bookingId: string }) =>
    api.post<{ booking: Booking; content: BookingContent | null }>(
      SPACE_ENDPOINTS.submitContent(bookingId),
      {},
    ),
  );

/* ========================================================================== *
 * Category names, for "Category page — Laptops"
 * ========================================================================== */

/**
 * The public flat category list the website's auctions page reads, so a
 * category space can be shown by name rather than by id.
 */
export function useFlatCategories() {
  return useQuery({
    queryKey: ['catalog', 'categories', 'flat'] as const,
    queryFn: ({ signal }) =>
      api.get<{ categories: { id: string; name: string }[] }>(ENDPOINTS.catalog.categories, { signal }),
    staleTime: 10 * 60_000,
    select: (data) => data?.categories ?? [],
  });
}
