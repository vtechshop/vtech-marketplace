import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Vendor catalog hooks. Person 2.
 *
 * Prices are sent as INTEGER PAISE. The forms collect rupees and convert once,
 * at the input boundary, via `@/lib/money` — nothing between the form field and
 * the API sees a decimal.
 *
 * Channel configuration is its own mutation, mirroring the API. Bundling it
 * into the general product update would let a retail edit carry a wholesale
 * field along with it, which is the invariant the backend refuses.
 */

export const productKeys = {
  all: ['vendor', 'products'],
  list: (params) => ['vendor', 'products', 'list', params],
  detail: (id) => ['vendor', 'products', 'detail', id],
  adminPending: (params) => ['admin', 'products', 'pending', params],
  adminDetail: (id) => ['admin', 'products', 'detail', id],
  adminList: (params) => ['admin', 'products', 'list', params],
  categories: ['admin', 'categories'],
};

export function useVendorProducts(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: productKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.vendor.products, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
  });
}

export function useVendorProduct(productId) {
  return useQuery({
    queryKey: productKeys.detail(productId),
    queryFn: () => api.get(ENDPOINTS.vendor.productById(productId)),
    enabled: Boolean(productId),
  });
}

function useProductMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: productKeys.all }),
  });
}

export const useCreateProduct = () =>
  useProductMutation((payload) => api.post(ENDPOINTS.vendor.products, payload));

export const useUpdateProduct = () =>
  useProductMutation(({ productId, patch }) =>
    api.patch(ENDPOINTS.vendor.productById(productId), patch),
  );

export const useConfigureChannel = () =>
  useProductMutation(({ productId, channel, config }) =>
    api.put(ENDPOINTS.vendor.productChannel(productId, channel), config),
  );

export const useRemoveChannel = () =>
  useProductMutation(({ productId, channel }) =>
    api.delete(ENDPOINTS.vendor.productChannel(productId, channel)),
  );

export const useSubmitProduct = () =>
  useProductMutation((productId) => api.post(ENDPOINTS.vendor.productSubmit(productId)));

export const useSetProductStatus = () =>
  useProductMutation(({ productId, status }) =>
    api.patch(ENDPOINTS.vendor.productStatus(productId), { status }),
  );

/** Multipart image upload. Product media is public by design. */
export function useUploadProductMedia() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ productId, file, alt }) => {
      const form = new FormData();
      form.append('file', file);
      if (alt) form.append('alt', alt);

      const response = await apiClient.post(ENDPOINTS.vendor.productMedia(productId), form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return response.data?.data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: productKeys.all }),
  });
}

export const useDeleteProductMedia = () =>
  useProductMutation(({ productId, publicId }) =>
    apiClient
      .delete(ENDPOINTS.vendor.productMedia(productId), { params: { publicId } })
      .then((response) => response.data?.data),
  );

/* -------------------------------------------------------------------------- *
 * Admin review
 * -------------------------------------------------------------------------- */

export function usePendingProducts(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: productKeys.adminPending(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.pendingProducts, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
  });
}

/** An AI review still waiting or running: the panel refreshes until it settles. */
const AI_REVIEW_OPEN = ['QUEUED', 'PROCESSING'];

export function useAdminProduct(productId) {
  return useQuery({
    queryKey: productKeys.adminDetail(productId),
    queryFn: () => api.get(ENDPOINTS.admin.productById(productId)),
    enabled: Boolean(productId),
    refetchInterval: (query) => (AI_REVIEW_OPEN.includes(query.state.data?.aiReview?.status) ? 3_000 : false),
  });
}

export function useReviewProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ productId, decision, reviewNote }) =>
      api.post(ENDPOINTS.admin.reviewProduct(productId), { decision, reviewNote }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin'] }),
  });
}

/* -------------------------------------------------------------------------- *
 * Every listing, across sellers — and taking ONE down (Task 5)
 * -------------------------------------------------------------------------- */

/** `GET /admin/products` — search, status, channel, seller; paged. */
export function useAdminProducts(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: productKeys.adminList(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.products, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
  });
}

/**
 * After a suspension or reinstatement, every admin view of products is stale,
 * and so is the storefront this browser may have cached.
 */
function useListingMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin'] });
      queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
}

/** Take one live listing down. The reason is what the seller is told. */
export const useSuspendProduct = () =>
  useListingMutation(({ productId, reason }) => api.post(ENDPOINTS.admin.suspendProduct(productId), { reason }));

/** Put a suspended listing back on sale — the server checks it may go back. */
export const useReinstateProduct = () =>
  useListingMutation(({ productId, note }) =>
    api.post(ENDPOINTS.admin.reinstateProduct(productId), note ? { note } : {}),
  );

/**
 * Categories a vendor picks from.
 *
 * Read from the PUBLIC catalog endpoint, not /admin/categories: a vendor is not
 * an admin, and gating the reference data a listing form needs behind an admin
 * permission would make product creation impossible for the people who do it.
 * Curated by admins, chosen by vendors, browsed by shoppers - one read.
 */
export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => api.get(ENDPOINTS.catalog.categories).then((data) => data.categories),
    staleTime: 5 * 60_000,
  });
}
