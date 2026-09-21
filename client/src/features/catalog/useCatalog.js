import { keepPreviousData, useQuery } from '@tanstack/react-query';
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
