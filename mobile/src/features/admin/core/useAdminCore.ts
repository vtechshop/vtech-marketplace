import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import { api } from '../../../api/client';
import { ADMIN_ENDPOINTS } from './endpoints';
import type {
  AdminListing,
  AdminCategory,
  AdminDispute,
  AdminInventoryEntry,
  AdminOrder,
  AdminPage,
  AdminQuotation,
  AdminRfq,
  AdminSummary,
  AdminUser,
  AuditEntry,
  CategoryPayload,
  FeatureSwitch,
  PendingProduct,
  PlatformSettings,
  ProductReviewDetail,
  ResolveDisputeInput,
  ReviewDecision,
  SettingsPatch,
  StockAdjustment,
  VerificationDetail,
  VerificationQueueEntry,
} from './types';

/**
 * ==========================================================================
 *  THE CONSOLE'S DATA — `client/src/features/admin/useAdmin.js`
 * ==========================================================================
 *
 * EVERY FIGURE COMES FROM THE SERVER. Nothing here totals a collection on the
 * phone: the dashboard is one endpoint that counts in the database, and every
 * list is paginated by the API.
 *
 * MUTATIONS INVALIDATE RATHER THAN PATCH. An admin action ripples — resolving
 * a dispute changes the dispute, the order, the payment and possibly stock —
 * so each write invalidates everything under `['admin']` and lets the server
 * say what is true, exactly as the website does.
 *
 * NO WRITE IS EVER RE-SENT ON ITS OWN (`retry: 0`). A suspension, a decision or
 * a stock correction the server did receive must not be sent again on a guess.
 *
 * THE PHONE SENDS WHAT THE WEBSITE SENDS. Each body below is the website's,
 * field for field, and each is a closed schema on the server; there is nothing
 * extra to send and nowhere for it to land.
 */

type Params = Record<string, string | number | boolean | undefined>;

export const adminKeys = {
  all: ['admin'] as const,
  dashboard: () => ['admin', 'dashboard'] as const,
  users: (params: Params) => ['admin', 'users', params] as const,
  verificationQueue: (params: Params) => ['admin', 'verifications', params] as const,
  verification: (id: string) => ['admin', 'verification', id] as const,
  pendingProducts: (params: Params) => ['admin', 'products', 'pending', params] as const,
  listings: (params: Params) => ['admin', 'products', 'list', params] as const,
  product: (id: string) => ['admin', 'product', id] as const,
  categories: () => ['admin', 'categories'] as const,
  orders: (params: Params) => ['admin', 'orders', params] as const,
  inventory: (params: Params) => ['admin', 'inventory', params] as const,
  rfqs: (params: Params) => ['admin', 'rfqs', params] as const,
  quotations: (params: Params) => ['admin', 'quotations', params] as const,
  disputes: (params: Params) => ['admin', 'disputes', params] as const,
  dispute: (id: string) => ['admin', 'dispute', id] as const,
  audit: (params: Params) => ['admin', 'audit', params] as const,
  settings: () => ['admin', 'settings'] as const,
  features: () => ['admin', 'features'] as const,
};

/** Unwraps the standard paginated envelope: `data` is the array, `meta` the counts. */
async function fetchPage<T>(path: string, params: Params, signal?: AbortSignal): Promise<AdminPage<T>> {
  const envelope = await api.envelope<T[]>(path, { params, signal });
  return {
    items: envelope.data ?? [],
    pagination: envelope.meta?.pagination ?? null,
  };
}

/** A paginated console list. The page before stays on screen while the next one loads. */
function usePage<T>(queryKey: QueryKey, path: string, params: Params, enabled = true) {
  return useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchPage<T>(path, params, signal),
    placeholderData: keepPreviousData,
    enabled,
  });
}

function useAdminMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

/* -------------------------------------------------------------------------- *
 * Dashboard
 * -------------------------------------------------------------------------- */

export function useAdminDashboard(enabled = true) {
  return useQuery({
    queryKey: adminKeys.dashboard(),
    queryFn: async ({ signal }) =>
      (await api.get<{ summary: AdminSummary }>(ADMIN_ENDPOINTS.dashboard, { signal })).summary,
    // Queue counts go stale the moment somebody else acts on one. Half a
    // minute is short enough to be useful and long enough not to count the
    // database again on every visit.
    staleTime: 30_000,
    enabled,
  });
}

/* -------------------------------------------------------------------------- *
 * Users
 * -------------------------------------------------------------------------- */

export function useAdminUsers(params: Params, enabled = true) {
  return usePage<AdminUser>(adminKeys.users(params), ADMIN_ENDPOINTS.users, params, enabled);
}

export const useSuspendUser = () =>
  useAdminMutation(({ userId, reason }: { userId: string; reason: string }) =>
    api.post<{ user: AdminUser }>(ADMIN_ENDPOINTS.suspendUser(userId), { reason }),
  );

/** The website reactivates without asking for a reason; the server's is optional. */
export const useReactivateUser = () =>
  useAdminMutation(({ userId }: { userId: string }) =>
    api.post<{ user: AdminUser }>(ADMIN_ENDPOINTS.reactivateUser(userId), {}),
  );

/**
 * Set the COMPLETE role set on an account.
 *
 * A whole set, not a delta, mirroring the API. "Add vendor" leaves it ambiguous
 * what else the account keeps; naming the result makes the audit row read
 * unambiguously a year later.
 */
export const useSetUserRoles = () =>
  useAdminMutation(({ userId, roles }: { userId: string; roles: string[] }) =>
    api.patch<{ user: AdminUser }>(ADMIN_ENDPOINTS.userRoles(userId), { roles }),
  );

/**
 * Settle an older account that holds both VENDOR and AFFILIATE.
 *
 * `keep: 'VENDOR'` closes the affiliate profile and removes the Affiliate role;
 * `keep: 'AFFILIATE'` suspends the seller profile and removes the Vendor role.
 * Earnings and records are kept — nothing is deleted. 409 when the account is
 * not conflicting, or (keeping Affiliate) while the seller has open orders.
 */
export const useResolveAccountType = () =>
  useAdminMutation(
    ({ userId, keep, reason }: { userId: string; keep: 'VENDOR' | 'AFFILIATE'; reason: string }) =>
      api.post<{ user: AdminUser }>(ADMIN_ENDPOINTS.userAccountType(userId), { keep, reason }),
  );

/* -------------------------------------------------------------------------- *
 * Seller verification
 * -------------------------------------------------------------------------- */

export function useVerificationQueue(params: Params, enabled = true) {
  return usePage<VerificationQueueEntry>(
    adminKeys.verificationQueue(params),
    ADMIN_ENDPOINTS.verificationQueue,
    params,
    enabled,
  );
}

/**
 * One application, with its documents.
 *
 * The document links are short-lived signatures minted for this single read,
 * so the answer is never treated as fresh: opening the application again asks
 * again, and gets links that still work.
 */
export function useVerification(verificationId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: adminKeys.verification(verificationId ?? ''),
    queryFn: ({ signal }) =>
      api.get<VerificationDetail>(ADMIN_ENDPOINTS.verificationById(verificationId!), { signal }),
    enabled: enabled && Boolean(verificationId),
    staleTime: 0,
    gcTime: 0,
  });
}

export const useReviewVerification = () =>
  useAdminMutation(
    (input: {
      verificationId: string;
      decision: ReviewDecision;
      reviewNote?: string;
      changesRequested?: string[];
    }) =>
      api.post(ADMIN_ENDPOINTS.reviewVerification(input.verificationId), {
        decision: input.decision,
        reviewNote: input.reviewNote,
        changesRequested: input.changesRequested,
      }),
  );

/* -------------------------------------------------------------------------- *
 * Product review
 * -------------------------------------------------------------------------- */

export function usePendingProducts(params: Params, enabled = true) {
  return usePage<PendingProduct>(
    adminKeys.pendingProducts(params),
    ADMIN_ENDPOINTS.pendingProducts,
    params,
    enabled,
  );
}

/** An AI review still in hand: the listing is read again every few seconds until it settles — the website's rule. */
const AI_REVIEW_OPEN = ['QUEUED', 'PROCESSING'];

export function useReviewableProduct(productId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: adminKeys.product(productId ?? ''),
    queryFn: ({ signal }) =>
      api.get<ProductReviewDetail>(ADMIN_ENDPOINTS.productById(productId!), { signal }),
    enabled: enabled && Boolean(productId),
    refetchInterval: (query) => (AI_REVIEW_OPEN.includes(query.state.data?.aiReview?.status ?? '') ? 3_000 : false),
  });
}

/* -------------------------------------------------------------------------- *
 * Every listing — and taking ONE down (Task 5), the website's useVendorProducts.js
 * -------------------------------------------------------------------------- */

/** `GET /admin/products` — search, status, channel, seller; paged. */
export function useAdminListings(params: Params, enabled = true) {
  return usePage<AdminListing>(adminKeys.listings(params), ADMIN_ENDPOINTS.products, params, enabled);
}

/**
 * After either, every admin view is stale (`adminKeys.all`), and so is the
 * storefront this app may have cached — the catalogue is read again.
 */
function useListingMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminKeys.all });
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
}

/** Take one live listing down. The reason is what the seller is told. */
export const useSuspendListing = () =>
  useListingMutation((input: { productId: string; reason: string }) =>
    api.post(ADMIN_ENDPOINTS.suspendProduct(input.productId), { reason: input.reason }),
  );

/** Put a suspended listing back on sale — the server checks it may go back. */
export const useReinstateListing = () =>
  useListingMutation((input: { productId: string; note?: string }) =>
    api.post(ADMIN_ENDPOINTS.reinstateProduct(input.productId), input.note ? { note: input.note } : {}),
  );

export const useReviewProduct = () =>
  useAdminMutation((input: { productId: string; decision: ReviewDecision; reviewNote?: string }) =>
    api.post(ADMIN_ENDPOINTS.reviewProduct(input.productId), {
      decision: input.decision,
      reviewNote: input.reviewNote,
    }),
  );

/* -------------------------------------------------------------------------- *
 * Categories — `useAdminCategories.js`
 * -------------------------------------------------------------------------- */

export function useAdminCategories(enabled = true) {
  return useQuery({
    queryKey: adminKeys.categories(),
    queryFn: async ({ signal }) =>
      (await api.get<{ categories: AdminCategory[] }>(ADMIN_ENDPOINTS.categories, { signal }))
        .categories ?? [],
    staleTime: 0,
    enabled,
  });
}

/**
 * Every category write also invalidates the other readers of the tree: the
 * storefront's category list and search facets. An administrator who adds a
 * category and then cannot find it has been lied to by a cache.
 */
function useCategoryWrite<TInput>(
  mutationFn: (input: TInput) => Promise<{ category: AdminCategory }>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminKeys.categories() });
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });
}

export const useCreateCategory = () =>
  useCategoryWrite((payload: CategoryPayload) =>
    api.post<{ category: AdminCategory }>(ADMIN_ENDPOINTS.categories, payload),
  );

export const useUpdateCategory = () =>
  useCategoryWrite(({ categoryId, patch }: { categoryId: string; patch: CategoryPayload }) =>
    api.patch<{ category: AdminCategory }>(ADMIN_ENDPOINTS.categoryById(categoryId), patch),
  );

/** A seller's request: approved, it is switched on and the seller is told. */
export const useApproveCategory = () =>
  useCategoryWrite((categoryId: string) =>
    api.post<{ category: AdminCategory }>(ADMIN_ENDPOINTS.approveCategory(categoryId)),
  );

/** A seller's request, refused with a reason the seller is sent. It is deleted. */
export const useRejectCategory = () =>
  useCategoryWrite(({ categoryId, reason }: { categoryId: string; reason: string }) =>
    api.post<{ category: AdminCategory }>(ADMIN_ENDPOINTS.rejectCategory(categoryId), { reason }),
  );

/* -------------------------------------------------------------------------- *
 * Orders
 * -------------------------------------------------------------------------- */

export function useAdminOrders(params: Params, enabled = true) {
  return usePage<AdminOrder>(adminKeys.orders(params), ADMIN_ENDPOINTS.orders, params, enabled);
}

/**
 * Cash on delivery: record a COD order's cash as collected. The server
 * re-checks the permission, the method and the order's state.
 */
export const useAdminCollectCash = () =>
  useAdminMutation(({ orderId }: { orderId: string }) =>
    api.post<{ order: AdminOrder }>(ADMIN_ENDPOINTS.collectCash(orderId), {}),
  );

/* -------------------------------------------------------------------------- *
 * Inventory
 * -------------------------------------------------------------------------- */

export function useAdminInventory(params: Params, enabled = true) {
  return usePage<AdminInventoryEntry>(
    adminKeys.inventory(params),
    ADMIN_ENDPOINTS.inventory,
    params,
    enabled,
  );
}

/**
 * A platform stock correction.
 *
 * `sellerId` is deliberately NOT a parameter. The server reads the owning
 * seller from the inventory record; sending one would be sending a value the
 * API is right to ignore.
 */
export const useAdminAdjustStock = () =>
  useAdminMutation(({ productId, delta, setTo, reason }: StockAdjustment) =>
    api.post(ADMIN_ENDPOINTS.adjustInventory(productId), { delta, setTo, reason }),
  );

/* -------------------------------------------------------------------------- *
 * B2B oversight — read only, matching the API
 * -------------------------------------------------------------------------- */

export function useAdminRfqs(params: Params, enabled = true) {
  return usePage<AdminRfq>(adminKeys.rfqs(params), ADMIN_ENDPOINTS.rfqs, params, enabled);
}

export function useAdminQuotations(params: Params, enabled = true) {
  return usePage<AdminQuotation>(
    adminKeys.quotations(params),
    ADMIN_ENDPOINTS.quotations,
    params,
    enabled,
  );
}

/* -------------------------------------------------------------------------- *
 * Disputes
 * -------------------------------------------------------------------------- */

export function useAdminDisputes(params: Params, enabled = true) {
  return usePage<AdminDispute>(adminKeys.disputes(params), ADMIN_ENDPOINTS.disputes, params, enabled);
}

export function useAdminDispute(disputeId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: adminKeys.dispute(disputeId ?? ''),
    queryFn: async ({ signal }) =>
      (await api.get<{ dispute: AdminDispute }>(ADMIN_ENDPOINTS.disputeById(disputeId!), { signal }))
        .dispute,
    enabled: enabled && Boolean(disputeId),
  });
}

export const useReviewDispute = () =>
  useAdminMutation(({ disputeId }: { disputeId: string }) =>
    api.post<{ dispute: AdminDispute }>(ADMIN_ENDPOINTS.reviewDispute(disputeId), {}),
  );

/**
 * Decide a dispute.
 *
 * Resolving in the buyer's favour MOVES MONEY, which is why the screen puts a
 * confirmation in front of this that states the amount. `refundAmount` is sent
 * only for a PARTIAL outcome; the server computes the full remaining
 * refundable figure itself for BUYER_FAVOURED, because a client that named the
 * amount could name the wrong one.
 */
export const useResolveDispute = () =>
  useAdminMutation(({ disputeId, outcome, note, refundAmount, restock }: ResolveDisputeInput) =>
    api.post<{ dispute: AdminDispute; refunded: number; alreadyResolved: boolean }>(
      ADMIN_ENDPOINTS.resolveDispute(disputeId),
      {
        outcome,
        note,
        restock: Boolean(restock),
        ...(outcome === 'PARTIAL' && { refundAmount }),
      },
    ),
  );

/* -------------------------------------------------------------------------- *
 * Audit and settings
 * -------------------------------------------------------------------------- */

export function useAuditLog(params: Params, enabled = true) {
  return usePage<AuditEntry>(adminKeys.audit(params), ADMIN_ENDPOINTS.audit, params, enabled);
}

export function useAdminSettings(enabled = true) {
  return useQuery({
    queryKey: adminKeys.settings(),
    queryFn: async ({ signal }) =>
      (await api.get<{ settings: PlatformSettings }>(ADMIN_ENDPOINTS.settings, { signal })).settings,
    enabled,
  });
}

export const useUpdateSettings = () =>
  useAdminMutation((patch: SettingsPatch) =>
    api.patch<{ settings: PlatformSettings }>(ADMIN_ENDPOINTS.settings, patch),
  );

/**
 * SaaS S2. The platform feature switches, as the server resolved them — the
 * website's `useAdminFeatures`. What a switch does is enforced on the server.
 */
export function useAdminFeatures(enabled = true) {
  return useQuery({
    queryKey: adminKeys.features(),
    queryFn: async ({ signal }) =>
      (await api.get<{ features: FeatureSwitch[] }>(ADMIN_ENDPOINTS.features, { signal })).features,
    enabled,
  });
}

/** One switch per call, as on the website. */
export const useSetFeature = () =>
  useAdminMutation(({ key, enabled }: { key: string; enabled: boolean }) =>
    api.patch<{ changed: boolean; features: FeatureSwitch[] }>(ADMIN_ENDPOINTS.featureByKey(key), { enabled }),
  );
