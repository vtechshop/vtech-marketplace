import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { orderKeys } from '@/features/orders/useOrders';

/**
 * Retail replacement requests — data hooks for the three audiences.
 *
 * The server decides everything: eligibility, the window, the seller, and
 * which status changes the caller may make (`allowedTransitions`). Nothing
 * here computes any of it. Contract: docs/REPLACEMENTS_API.md.
 *
 * `scope` is 'customer', 'vendor' or 'admin' and picks the API, exactly as the
 * URL the page was reached through picks the audience.
 */

export const replacementKeys = {
  all: ['replacements'],
  list: (scope, params) => ['replacements', scope, 'list', params],
  detail: (scope, id) => ['replacements', scope, 'detail', id],
};

const ROUTES = {
  customer: {
    list: ENDPOINTS.customer.replacements.base,
    byId: ENDPOINTS.customer.replacements.byId,
  },
  vendor: {
    list: ENDPOINTS.vendor.replacements,
    byId: ENDPOINTS.vendor.replacementById,
    status: ENDPOINTS.vendor.replacementStatus,
  },
  admin: {
    list: ENDPOINTS.admin.replacements,
    byId: ENDPOINTS.admin.replacementById,
    status: ENDPOINTS.admin.replacementStatus,
  },
};

/** Paged list: `data` is the array, `meta.pagination` the counts. */
export function useReplacementList(scope, params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: replacementKeys.list(scope, params),
    queryFn: async () => {
      const response = await apiClient.get(ROUTES[scope].list, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: isAuthenticated,
  });
}

/**
 * One request, with fresh five-minute photo links. `staleTime: 0` because the
 * links expire and the status moves under other people's hands.
 */
export function useReplacement(scope, id) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: replacementKeys.detail(scope, id),
    queryFn: async () => (await api.get(ROUTES[scope].byId(id))).replacement,
    enabled: isAuthenticated && Boolean(id),
    staleTime: 0,
  });
}

/** Customer: ask for a replacement of one order line. */
export function useCreateReplacement(orderId) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (payload) =>
      api.post(ENDPOINTS.customer.orders.replacements(orderId), payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orderKeys.detail(orderId) });
      queryClient.invalidateQueries({ queryKey: replacementKeys.all });
    },
    // A 409 means the order or the line is not what the page showed: read it again.
    onError: (error) => {
      if (error?.status === 409) {
        queryClient.invalidateQueries({ queryKey: orderKeys.detail(orderId) });
      }
    },
  });
}

/** Customer: upload photos to private storage; answers `[{ publicId, url }]`. */
export function useUploadReplacementPhotos() {
  return useMutation({
    retry: false,
    mutationFn: async (files) => {
      const form = new FormData();
      for (const file of files) form.append('photos', file);
      const response = await apiClient.post(ENDPOINTS.customer.replacements.evidence, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return response.data?.data?.evidence ?? [];
    },
  });
}

/**
 * Seller or admin: move a request on. `{ status, reason?, note? }`.
 *
 * On any 409 (changed concurrently, or a move no longer allowed) the request
 * is read again so the buttons come from the fresh `allowedTransitions`.
 */
export function useChangeReplacementStatus(scope, id) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (payload) => api.post(ROUTES[scope].status(id), payload),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: replacementKeys.all }),
    onError: (error) => {
      if (error?.status === 409 || error?.status === 404) {
        queryClient.invalidateQueries({ queryKey: replacementKeys.all });
      }
    },
  });
}
