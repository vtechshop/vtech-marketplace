import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { CategoryNode, ProductDTO, SponsoredPlacement } from '../../api/types';

/**
 * ==========================================================================
 *  CATALOGUE QUERIES  (Phase P7, P11, P20)
 * ==========================================================================
 *
 * SPONSORED PLACEMENTS TRAVEL SEPARATELY, AND STAY SEPARATE
 * ---------------------------------------------------------
 * The server returns organic results in `data` and sponsored placements in
 * `meta.sponsored`. This module keeps them in two fields all the way to the
 * screen, so there is no point at which a `[...organic, ...sponsored]` could be
 * written by accident. The app cannot reorder, reweight or merge them — it does
 * not have the information to, and that is the design (Phase P11).
 *
 * PAGINATION IS INFINITE, NOT "LOAD EVERYTHING"
 * ---------------------------------------------
 * `useInfiniteQuery` with the server's own `hasNextPage`. A phone must never
 * hold a whole catalogue in memory, and the server caps `page` at 10,000
 * anyway (Phase N4).
 */

export const catalogKeys = {
  all: ['catalog'] as const,
  search: (params: SearchParams) => [...catalogKeys.all, 'search', params] as const,
  product: (id: string) => [...catalogKeys.all, 'product', id] as const,
  related: (id: string) => [...catalogKeys.all, 'related', id] as const,
  categories: () => [...catalogKeys.all, 'categories'] as const,
  home: () => [...catalogKeys.all, 'home'] as const,
};

export interface SearchParams {
  q?: string;
  category?: string;
  brand?: string;
  minPrice?: number;
  maxPrice?: number;
  sort?: string;
  inStockOnly?: boolean;
  limit?: number;
}

interface SearchPage {
  products: ProductDTO[];
  sponsored: SponsoredPlacement[];
  page: number;
  hasNextPage: boolean;
  total: number;
}

/**
 * The storefront search.
 *
 * Reads the RAW envelope rather than the unwrapped `data`, because
 * `meta.sponsored` and `meta.pagination` both carry meaning the screen needs.
 */
export function useSearch(params: SearchParams) {
  return useInfiniteQuery({
    queryKey: catalogKeys.search(params),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<SearchPage> => {
      const envelope = await api.envelope<ProductDTO[]>(ENDPOINTS.catalog.search, {
        params: {
          page: pageParam,
          limit: params.limit ?? 20,
          q: params.q,
          category: params.category,
          brand: params.brand,
          minPrice: params.minPrice,
          maxPrice: params.maxPrice,
          sort: params.sort,
          inStockOnly: params.inStockOnly ? 'true' : undefined,
        },
        anonymous: false,
        signal,
      });

      const pagination = envelope.meta?.pagination;

      return {
        products: envelope.data ?? [],
        // Sponsored placements accompany the FIRST page only. Repeating them
        // under every scroll would turn a listing into an ad board.
        sponsored:
          pageParam === 1 ? ((envelope.meta?.sponsored as SponsoredPlacement[]) ?? []) : [],
        page: pagination?.page ?? pageParam,
        hasNextPage: pagination?.hasNextPage ?? false,
        total: pagination?.total ?? 0,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

export function useProduct(productId: string | undefined) {
  return useQuery({
    queryKey: catalogKeys.product(productId ?? ''),
    enabled: Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<{ product: ProductDTO }>(ENDPOINTS.catalog.productById(productId!), { signal }),
    staleTime: 60_000,
  });
}

export function useRelatedProducts(productId: string | undefined) {
  return useQuery({
    queryKey: catalogKeys.related(productId ?? ''),
    enabled: Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<{ products: ProductDTO[] }>(ENDPOINTS.catalog.related(productId!), { signal }),
    staleTime: 5 * 60_000,
  });
}

export function useCategories() {
  return useQuery({
    queryKey: catalogKeys.categories(),
    queryFn: ({ signal }) =>
      api.get<{ categories: CategoryNode[] }>(ENDPOINTS.catalog.categoryTree, { signal }),
    // The category tree changes rarely and is read on every home screen visit.
    staleTime: 10 * 60_000,
  });
}

interface HomeSections {
  newArrivals: ProductDTO[];
  deals: ProductDTO[];
  totalPublished: number;
}

export function useHome() {
  return useQuery({
    queryKey: catalogKeys.home(),
    queryFn: ({ signal }) => api.get<HomeSections>(ENDPOINTS.catalog.home, { signal }),
    staleTime: 2 * 60_000,
  });
}

/**
 * Sponsored placements for a screen that has no search of its own.
 *
 * Separate hook, separate query key, separate render slot — the home screen
 * cannot accidentally fold these into `newArrivals`.
 */
export function useSponsored(categoryId?: string) {
  return useQuery({
    queryKey: [...catalogKeys.all, 'sponsored', categoryId ?? 'all'],
    queryFn: ({ signal }) =>
      api.get<{ sponsored: SponsoredPlacement[]; disclosure: string }>(ENDPOINTS.ads.sponsored, {
        params: { category: categoryId },
        signal,
      }),
    staleTime: 60_000,
    // A failed ad request must never break a storefront screen.
    retry: false,
  });
}
