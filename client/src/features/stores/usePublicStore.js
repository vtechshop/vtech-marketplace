import { keepPreviousData, useQuery } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * SaaS S4a. A published store, as shoppers see it.
 *
 * `GET /stores/:slug` answers 404 STORE_NOT_FOUND for every store a shopper
 * may not see (no such address, not open, switched off), so the page has one
 * "not found" state and learns nothing more.
 */

export const publicStoreKeys = {
  store: (slug) => ['stores', slug],
  products: (slug, params) => ['stores', slug, 'products', params],
};

const notFoundOnce = (count, error) => error?.status !== 404 && count < 2;

export function usePublicStore(slug) {
  return useQuery({
    queryKey: publicStoreKeys.store(slug),
    queryFn: async () => (await api.get(ENDPOINTS.stores.bySlug(slug))).store,
    enabled: Boolean(slug),
    staleTime: 60_000,
    retry: notFoundOnce,
  });
}

/** The store's own products, paged. `meta.pagination` sits beside `data`. */
export function usePublicStoreProducts(slug, params, { enabled = true } = {}) {
  return useQuery({
    queryKey: publicStoreKeys.products(slug, params),
    queryFn: async () => {
      const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null));
      const response = await apiClient.get(ENDPOINTS.stores.products(slug), { params: query });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled: enabled && Boolean(slug),
    placeholderData: keepPreviousData,
    retry: notFoundOnce,
  });
}
