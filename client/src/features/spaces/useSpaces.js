import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';

/**
 * Sponsored SPACE hooks — the fixed-placement advertising inventory.
 *
 * Step 1 of the monthly auction system, and only step 1: these read and write
 * the places the platform can sell. There is no bidding, no auction, no payment
 * and no serving here, because none of it exists on the server yet.
 *
 * THE ONLY SPONSORED HOOKS THERE ARE
 * ----------------------------------
 * These replaced `features/ads/useAds.js`, which belonged to the pay-per-click
 * product and was retired with it. Nothing here bids, charges or reports an
 * impression: a placement is bought for a month, in advance.
 *
 * NOTHING HERE DECIDES ANYTHING
 * -----------------------------
 * The reserve price arrives as integer paise and is rendered as-is. Whether a
 * placement/category pairing is legal is the server's rule; this file sends the
 * request and shows the answer, so the rule cannot drift into two versions.
 */

export const spaceKeys = {
  all: ['sponsored-spaces'],
  list: (params) => ['sponsored-spaces', 'list', params],
  detail: (id) => ['sponsored-spaces', 'detail', id],
};

export function useSponsoredSpaces(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: spaceKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.sponsoredSpaces, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

export function useSponsoredSpace(spaceId) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: spaceKeys.detail(spaceId),
    queryFn: () => api.get(ENDPOINTS.admin.sponsoredSpaceById(spaceId)),
    enabled: isAuthenticated && Boolean(spaceId),
  });
}

function useSpaceMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    /**
     * Automatic retry is right for reads and wrong for creating inventory. The
     * key is unique, so a retried create earns a 409 rather than a duplicate —
     * but leaning on that to clean up after a retry we chose to send is the
     * wrong way round.
     */
    retry: false,
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: spaceKeys.all }),
  });
}

export const useCreateSpace = () =>
  useSpaceMutation((payload) => api.post(ENDPOINTS.admin.sponsoredSpaces, payload));

export const useUpdateSpace = () =>
  useSpaceMutation(({ spaceId, ...patch }) =>
    api.patch(ENDPOINTS.admin.sponsoredSpaceById(spaceId), patch),
  );

/**
 * Activation is its own call, matching the server.
 *
 * Retiring a space takes inventory off sale; renaming it does not. Folding them
 * into one mutation would mean a typo correction could carry an `isActive` the
 * caller never meant to send.
 */
export const useSetSpaceActive = () =>
  useSpaceMutation(({ spaceId, isActive }) =>
    api.patch(ENDPOINTS.admin.sponsoredSpaceActive(spaceId), { isActive }),
  );

/* ========================================================================== *
 * Monthly placement auctions — administrative oversight
 * ========================================================================== */

export const auctionKeys = {
  all: ['space-auctions'],
  list: (params) => ['space-auctions', 'list', params],
  detail: (id) => ['space-auctions', 'detail', id],
  bids: (id, params) => ['space-auctions', 'bids', id, params],
};

export function useSpaceAuctions(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: auctionKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.adAuctions, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

/**
 * One auction's full bid history, bidders included.
 *
 * There is no vendor equivalent of this hook, and that is the point: open
 * bidding publishes the leading amount, never the list or the identities.
 */
export function useAuctionBids(auctionId, params = { page: 1, limit: 50 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: auctionKeys.bids(auctionId, params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.adAuctionBids(auctionId), { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated && Boolean(auctionId),
  });
}

function useAuctionMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn,
    /**
     * The whole auction namespace, not just the row. Closing changes the list,
     * the detail and the bid statuses at once, and a stale list still offering
     * "close" on a closed auction is how the same action gets taken twice.
     */
    onSuccess: () => queryClient.invalidateQueries({ queryKey: auctionKeys.all }),
  });
}

export const useCloseAuction = () =>
  useAuctionMutation(({ auctionId }) => api.post(ENDPOINTS.admin.closeAdAuction(auctionId), {}));

export const useAwardAuction = () =>
  useAuctionMutation(({ auctionId }) => api.post(ENDPOINTS.admin.awardAdAuction(auctionId), {}));

export const useCancelAuction = () =>
  useAuctionMutation(({ auctionId, reason }) =>
    api.post(ENDPOINTS.admin.cancelAdAuction(auctionId), { reason }),
  );

/** The same pass the cron runs, on demand. */
export const useRunAuctionHousekeeping = () =>
  useAuctionMutation(() => api.post(ENDPOINTS.admin.adAuctionHousekeeping, {}));

/* ========================================================================== *
 * The vendor's own placements, and paying for them
 * ========================================================================== */

/* ========================================================================== *
 * Vendor — bidding in the monthly auctions
 * ========================================================================== */

/**
 * Separate keys from the administrator's `auctionKeys`: the two surfaces read
 * different endpoints with different fields (the vendor's never names a
 * bidder), and an account holding both roles must not see one served from the
 * other's cache.
 */
export const vendorAuctionKeys = {
  all: ['vendor-ad-auctions'],
  list: (params) => ['vendor-ad-auctions', 'list', params],
  detail: (auctionId) => ['vendor-ad-auctions', 'detail', auctionId],
  myBids: (params) => ['vendor-ad-auctions', 'my-bids', params],
};

export function useVendorAuctions(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorAuctionKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.vendor.adAuctions, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

/**
 * One auction, as this vendor may see it: the amounts, the server-computed
 * `minimumNextBid`, and this vendor's own standing and highest bid — never who
 * else is bidding.
 */
export function useVendorAuction(auctionId) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorAuctionKeys.detail(auctionId),
    queryFn: () => api.get(ENDPOINTS.vendor.adAuctionById(auctionId)),
    enabled: isAuthenticated && Boolean(auctionId),
    select: (data) => data?.auction ?? null,
  });
}

/** This vendor's own bids, and nobody else's — the server scopes it to the session. */
export function useMyAdBids(params = { page: 1, limit: 50 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorAuctionKeys.myBids(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.vendor.myAdBids, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

/**
 * Place a bid. The amount — integer paise — is all the request carries; the
 * reserve, the increment, the window and the seller's standing are the
 * server's to apply, and its refusal is shown as it gives it.
 */
export function usePlaceAdBid() {
  const queryClient = useQueryClient();

  return useMutation({
    // A bid is money offered. Never re-send one the server did not confirm.
    retry: false,
    mutationFn: ({ auctionId, amount }) =>
      api.post(ENDPOINTS.vendor.placeAdBid(auctionId), { amount }),
    // The list (highest amount, your standing) and your bid history both move.
    onSettled: () => queryClient.invalidateQueries({ queryKey: vendorAuctionKeys.all }),
  });
}

export const bookingKeys = {
  all: ['ad-bookings'],
  list: (params) => ['ad-bookings', 'list', params],
  payments: (bookingId) => ['ad-bookings', 'payments', bookingId],
};

export function useMyAdBookings(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: bookingKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.vendor.adBookings, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

/**
 * The attempts against one booking.
 *
 * `enabled` so the list is only fetched when a row is expanded — a page of
 * bookings should not open one request per row to show a panel nobody opened.
 */
export function useBookingPayments(bookingId, enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: bookingKeys.payments(bookingId),
    queryFn: async () => {
      const response = await api.get(ENDPOINTS.vendor.adBookingPayments(bookingId));
      return response?.payments ?? [];
    },
    enabled: isAuthenticated && Boolean(bookingId) && enabled,
  });
}

/**
 * Start paying for a won placement.
 *
 * SENDS NO AMOUNT. The price is the winning bid, read server-side from the
 * booking; the request schema declares only an optional method, so there is
 * nowhere for a different figure to travel. And nothing this mutation returns
 * marks the payment settled — a signature-verified webhook does that, and this
 * page reads the result rather than asserting it.
 */
export const usePayBooking = () => {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: ({ bookingId, method }) =>
      api.post(ENDPOINTS.vendor.payAdBooking(bookingId), method ? { method } : {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: bookingKeys.all }),
  });
};

/* ========================================================================== *
 * Creative — the vendor side
 * ========================================================================== */

export const contentKeys = {
  all: ['ad-content'],
  mine: (bookingId) => ['ad-content', 'mine', bookingId],
  queue: (params) => ['ad-content', 'queue', params],
};

/**
 * The working copy AND the approved snapshot.
 *
 * Both, because a vendor revising an approved placement needs to see what is
 * still running while their change is reviewed. The server decides which is
 * which; this page only renders them.
 */
export function useBookingContent(bookingId, enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: contentKeys.mine(bookingId),
    queryFn: () => api.get(ENDPOINTS.vendor.adBookingContent(bookingId)),
    enabled: isAuthenticated && Boolean(bookingId) && enabled,
  });
}

function useContentMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn,
    onSuccess: () => {
      // The booking list carries the approval status too, so both move.
      queryClient.invalidateQueries({ queryKey: contentKeys.all });
      queryClient.invalidateQueries({ queryKey: bookingKeys.all });
    },
  });
}

export const useSaveContent = () =>
  useContentMutation(({ bookingId, ...patch }) =>
    api.patch(ENDPOINTS.vendor.adBookingContent(bookingId), patch),
  );

export const useSubmitContent = () =>
  useContentMutation(({ bookingId }) => api.post(ENDPOINTS.vendor.submitAdContent(bookingId), {}));

/* ========================================================================== *
 * Creative — moderation
 * ========================================================================== */

export function useContentQueue(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: contentKeys.queue(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.adContentQueue, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

export const useApproveContent = () =>
  useContentMutation(({ bookingId }) =>
    api.post(ENDPOINTS.admin.approveAdContent(bookingId), {}),
  );

/** A reason is required by the server — the vendor has to know what to change. */
export const useRejectContent = () =>
  useContentMutation(({ bookingId, reason }) =>
    api.post(ENDPOINTS.admin.rejectAdContent(bookingId), { reason }),
  );

/* ========================================================================== *
 * The storefront
 * ========================================================================== */

export const placementKeys = {
  all: ['space-placements'],
  page: (placement, categoryId) => ['space-placements', placement, categoryId ?? 'root'],
};

/**
 * What is running in this page's reserved spaces.
 *
 * PUBLIC and unauthenticated — a shopper browses before signing in. Nothing is
 * reported back: the placement was paid for months ago, so there is no
 * impression to bill and no beacon to fire.
 *
 * `retry: false` because an advertisement is decoration. If it fails the page
 * is a storefront without a banner, which is a perfectly good page; retrying
 * would cost the shopper latency for something they did not ask for.
 */
export function useSpacePlacements({ placement, categoryId } = {}) {
  const enabled = placement === 'HOME' || Boolean(categoryId);

  return useQuery({
    queryKey: placementKeys.page(placement, categoryId),
    queryFn: () =>
      placement === 'HOME'
        ? api.get(ENDPOINTS.spaces.home)
        : api.get(ENDPOINTS.spaces.category(categoryId)),
    enabled,
    retry: false,
    // A monthly placement does not change between page views.
    staleTime: 5 * 60_000,
  });
}
