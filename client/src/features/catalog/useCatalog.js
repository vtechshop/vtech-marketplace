import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import * as catalogApi from './catalog.api';

/**
 * Storefront data hooks.
 *
 * `keepPreviousData` on the listing is what stops the grid collapsing to a
 * spinner every time a shopper changes a filter or turns a page — the previous
 * results stay on screen, dimmed, until the new page lands. Without it,
 * browsing flickers on every keystroke of a search box.
 *
 * The query key carries every parameter, so back/forward and shared URLs
 * restore the exact same page from cache rather than refetching blind.
 */

export const catalogKeys = {
  all: ['catalog'],
  home: (limit) => ['catalog', 'home', limit],
  facets: (params) => ['catalog', 'facets', params],
  list: (params) => ['catalog', 'products', params],
  detail: (productId) => ['catalog', 'product', productId],
  // Phase M. Every filter is in the key, so one combination's results can never
  // be shown as another's — the M20 requirement, expressed as a cache key.
  search: (params) => ['catalog', 'search', params],
  searchFacets: (params) => ['catalog', 'search-facets', params],
  categories: (parent) => ['catalog', 'category-tree', parent ?? 'root'],
  flatCategories: ['catalog', 'categories-flat'],
  browseCategories: ['catalog', 'categories-browse'],
  discover: (limit) => ['catalog', 'discover', limit],
  related: (productId) => ['catalog', 'related', productId],
};

export function useHome(limit = 8) {
  return useQuery({
    queryKey: catalogKeys.home(limit),
    queryFn: () => catalogApi.getHome({ limit }),
  });
}

export function useProducts(params) {
  return useQuery({
    queryKey: catalogKeys.list(params),
    queryFn: () => catalogApi.listProducts(params),
    placeholderData: keepPreviousData,
  });
}

export function useFacets(params) {
  return useQuery({
    queryKey: catalogKeys.facets(params),
    queryFn: () => catalogApi.getFacets(params),
    // The filter panel changes far less often than the grid it sits beside.
    staleTime: 5 * 60_000,
  });
}

/**
 * The Phase M search.
 *
 * `placeholderData: keepPreviousData` keeps the previous page on screen while
 * the next loads, so typing into the search box does not flash an empty grid on
 * every debounced request. The parameters are the cache key in full, so results
 * from one filter combination can never be displayed under another.
 */
export function useSearch(params) {
  return useQuery({
    queryKey: catalogKeys.search(params),
    queryFn: () => catalogApi.search(params),
    placeholderData: keepPreviousData,
  });
}

export function useSearchFacets(params) {
  return useQuery({
    queryKey: catalogKeys.searchFacets(params),
    queryFn: () => catalogApi.searchFacets(params),
    // The panel changes far less often than the grid beside it.
    staleTime: 5 * 60_000,
  });
}

export function useCategoryTree(parent = null) {
  return useQuery({
    queryKey: catalogKeys.categories(parent),
    queryFn: () => catalogApi.categoryTree(parent ? { parent } : {}),
    staleTime: 10 * 60_000,
  });
}

/**
 * Every category as one flat list — names and parent links, no counts. The
 * wholesale side uses it to name the categories its listings sit in and to
 * group them under their parents; counts there come from the wholesale
 * listings themselves, never from the storefront's retail counts.
 */
export function useCategories() {
  return useQuery({
    queryKey: catalogKeys.flatCategories,
    queryFn: catalogApi.categories,
    staleTime: 10 * 60_000,
  });
}

/**
 * Ask for a category from the seller's product form. It waits, switched off,
 * until an administrator approves it — so nothing new appears in the form's
 * list until then; the seller's own waiting requests are read below.
 *
 * Lives beside `useCategories` deliberately: it exists to invalidate that exact
 * query, and a mutation whose whole purpose is refreshing a cache belongs next
 * to the cache it refreshes.
 *
 * `retry: false` because a failed create must not be retried silently — the
 * server refuses a duplicate with a 409, and repeating the request would turn
 * one clear conflict into several.
 *
 * Both category cache keys are invalidated: `flatCategories` is what the
 * product form reads, and `catalogKeys.all` covers the storefront trees that
 * also list categories.
 */
export function useCreateVendorCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    retry: false,
    mutationFn: (name) => api.post(ENDPOINTS.vendor.categories, { name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: catalogKeys.all });
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      queryClient.invalidateQueries({ queryKey: vendorCategoryRequestKey });
    },
  });
}

/**
 * The Categories page's tree: each category with how many products a shopper
 * can buy in it and its picture — its own, or a photo of a product in it.
 */
export function useBrowseCategories() {
  return useQuery({
    queryKey: catalogKeys.browseCategories,
    queryFn: catalogApi.browseCategories,
    staleTime: 5 * 60_000,
  });
}

const vendorCategoryRequestKey = ['vendor', 'category-requests'];

/** The seller's own category requests still waiting for approval. */
export function useVendorCategoryRequests({ enabled = true } = {}) {
  return useQuery({
    queryKey: vendorCategoryRequestKey,
    queryFn: () => api.get(ENDPOINTS.vendor.categoryRequests).then((data) => data?.categories ?? []),
    enabled,
  });
}

export function useDiscover(limit = 8) {
  return useQuery({
    queryKey: catalogKeys.discover(limit),
    queryFn: () => catalogApi.discover({ limit }),
    staleTime: 60_000,
  });
}

export function useRelatedProducts(productId, limit = 8) {
  return useQuery({
    queryKey: catalogKeys.related(productId),
    queryFn: () => catalogApi.relatedProducts(productId, { limit }),
    enabled: Boolean(productId),
    staleTime: 5 * 60_000,
  });
}

export function useProduct(productId) {
  return useQuery({
    queryKey: catalogKeys.detail(productId),
    queryFn: () => catalogApi.getProduct(productId),
    enabled: Boolean(productId),
  });
}
