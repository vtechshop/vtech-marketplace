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
  product: (slug, ref) => ['stores', slug, 'product', ref],
  directory: (params) => ['stores', 'directory', params],
  collection: (slug, ref, params) => ['stores', slug, 'collection', ref, params],
  page: (slug, page) => ['stores', slug, 'page', page],
};

/** S4b. A product's address inside a store: by its handle, or its id. */
export const storeProductPath = (slug, ref) =>
  `/store/${encodeURIComponent(slug)}/products/${encodeURIComponent(ref)}`;

/** S6c. A collection's page inside a store: by its handle, or its id. */
export const storeCollectionPath = (slug, ref) =>
  `/store/${encodeURIComponent(slug)}/collections/${encodeURIComponent(ref)}`;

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
        // S4b. productId -> store handle, for links.
        handles: response.data?.meta?.handles ?? {},
      };
    },
    enabled: enabled && Boolean(slug),
    placeholderData: keepPreviousData,
    retry: notFoundOnce,
  });
}

/**
 * SaaS S4b. One product of a store, by its handle (or its id):
 * `{ product, handle, store }`. 404 when the store is hidden or the product is
 * not this store's or not on sale.
 */
export function usePublicStoreProduct(slug, ref) {
  return useQuery({
    queryKey: publicStoreKeys.product(slug, ref),
    queryFn: () => api.get(ENDPOINTS.stores.product(slug, ref)),
    enabled: Boolean(slug && ref),
    staleTime: 60_000,
    retry: notFoundOnce,
  });
}

/**
 * SaaS S4b. The store directory, paged. 404 unless the `stores` and
 * `storeDirectory` switches are both on.
 */
export function usePublicStores(params, { enabled = true } = {}) {
  return useQuery({
    queryKey: publicStoreKeys.directory(params),
    queryFn: async () => {
      const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null));
      const response = await apiClient.get(ENDPOINTS.stores.directory, { params: query });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled,
    placeholderData: keepPreviousData,
    retry: notFoundOnce,
  });
}

/**
 * SaaS S6c. A collection's page: the collection, a page of its products, and
 * the store (theme and menus). 404 COLLECTION_NOT_FOUND for a hidden or
 * unknown collection (or with the store builder off); STORE_NOT_FOUND for a
 * hidden store.
 */
export function usePublicStoreCollection(slug, ref, params) {
  return useQuery({
    queryKey: publicStoreKeys.collection(slug, ref, params),
    queryFn: async () => {
      const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null));
      const response = await apiClient.get(ENDPOINTS.stores.collection(slug, ref), { params: query });
      const meta = response.data?.meta ?? {};
      return {
        items: response.data?.data ?? [],
        pagination: meta.pagination ?? null,
        handles: meta.handles ?? {},
        sort: meta.sort ?? null,
        collection: meta.collection ?? null,
        store: meta.store ?? null,
      };
    },
    enabled: Boolean(slug && ref),
    placeholderData: keepPreviousData,
    retry: notFoundOnce,
  });
}

/** SaaS S6c. The store's About or Contact page: `{ page, store }`. */
export function usePublicStorePage(slug, page) {
  return useQuery({
    queryKey: publicStoreKeys.page(slug, page),
    queryFn: () => api.get(ENDPOINTS.stores.page(slug, page)),
    enabled: Boolean(slug && page),
    staleTime: 60_000,
    retry: notFoundOnce,
  });
}
