import { useEffect, useRef } from 'react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { ApiError, api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type {
  CategoryNode,
  PlacementToken,
  SearchFacets,
  ProductDTO,
  SponsoredPlacement,
} from '../../api/types';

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
  browseCategories: () => [...catalogKeys.all, 'categories-browse'] as const,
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
  /**
   * Present ONLY when the search found nothing: real listings and categories to
   * try instead, chosen by the server (`search.controller.js`).
   */
  suggestions: { products: ProductDTO[]; categories: CategoryNode[] } | null;
  /**
   * The category these results are scoped to, with the way UP from it (its
   * ancestors) and the way DOWN (its children) — `search.service.js`. Null
   * when no category is applied.
   */
  category: SearchCategoryScope | null;
}

export interface SearchCategoryScope {
  id: string;
  name: string;
  breadcrumb: { id: string; name: string }[];
  children: { id: string; name: string }[];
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
        suggestions:
          (envelope.meta?.suggestions as SearchPage['suggestions'] | undefined) ?? null,
        category: (envelope.meta?.category as SearchCategoryScope | null | undefined) ?? null,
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

/** One category on the Categories tab (`GET /catalog/categories/browse`). */
export interface BrowseCategory {
  id: string;
  name: string;
  slug: string;
  path: string;
  depth: number;
  parentId: string | null;
  /** Products a shopper can buy in it, the categories beneath it included. */
  productCount: number;
  /** Its own image, else a photo of the newest product in it, else none. */
  picture: { url: string; source: 'category' | 'product' } | null;
  children: BrowseCategory[];
}

/**
 * The Categories tab from `GET /catalog/categories/tree`, for a server without
 * the browse endpoint: its top-level categories, counted the same way (what a
 * shopper can buy, everything beneath included), those with something in them.
 * That endpoint has no pictures and no children, so each shows its initial and
 * opens onto its own products.
 */
export function browseTreeFromTopLevel(list: CategoryNode[]): BrowseCategory[] {
  return list
    .filter((category) => (category.productCount ?? 0) > 0)
    .map((category) => ({
      id: category.id,
      name: category.name,
      slug: category.slug,
      path: category.path ?? `/${category.slug}/`,
      depth: 0,
      parentId: null,
      productCount: category.productCount ?? 0,
      picture: null,
      children: [],
    }));
}

/**
 * The Categories tab's tree: only categories with something to buy, each with
 * its count and picture — the website's All Categories page, from the same
 * endpoint.
 *
 * An installed app can be newer than the server it talks to. Where the server
 * does not have the browse endpoint yet (404), the tab is built from the
 * top-level category list instead, rather than showing an error.
 */
export function useBrowseCategories() {
  return useQuery({
    queryKey: catalogKeys.browseCategories(),
    queryFn: async ({ signal }) => {
      try {
        const data = await api.get<{ categories: BrowseCategory[] }>(ENDPOINTS.catalog.categoryBrowse, { signal });
        return data.categories ?? [];
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        const data = await api.get<{ categories: CategoryNode[] }>(ENDPOINTS.catalog.categoryTree, { signal });
        return browseTreeFromTopLevel(data.categories ?? []);
      }
    },
    staleTime: 5 * 60_000,
  });
}

interface HomeSections {
  newArrivals: ProductDTO[];
  deals: ProductDTO[];
  totalPublished: number;
}

/**
 * What the current results can be narrowed by: the brands and categories in
 * them, with how many of each, and the range of prices.
 *
 * Asked with the SAME filters as the search, so the counts are of what is on
 * screen — a brand with nothing in the chosen category is simply not listed.
 * The server works this out; the app never counts products itself.
 */
export function useFacets(params: Pick<SearchParams, 'q' | 'category' | 'brand' | 'inStockOnly'> = {}, enabled = true) {
  return useQuery({
    queryKey: [...catalogKeys.all, 'facets', params] as const,
    enabled,
    queryFn: ({ signal }) =>
      api.get<SearchFacets>(ENDPOINTS.catalog.searchFacets, {
        params: {
          q: params.q,
          category: params.category,
          brand: params.brand,
          inStockOnly: params.inStockOnly ? 'true' : undefined,
        },
        signal,
        anonymous: true,
      }),
    staleTime: 60_000,
    // A filter list that fails must not take the results down with it.
    retry: false,
  });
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
/**
 * Tell the server a sponsored placement was shown, or tapped.
 *
 * The placement is the SIGNED token the server issued with the ad, handed back
 * exactly as it came. The server recomputes the signature and checks the
 * expiry, so nothing the app could send would count an ad that was not served.
 * A seller pays for these, and is told how their campaign performed from them —
 * which is why an app that showed ads and never reported them was a defect.
 *
 * Never retried and never surfaced: a lost report must not hold up a screen.
 */
export function useReportAdEvent() {
  return useMutation({
    mutationFn: (input: { placement: PlacementToken; type: 'IMPRESSION' | 'CLICK' }) =>
      api.post(ENDPOINTS.ads.events, input),
    retry: 0,
  });
}

/**
 * Report each placement as SHOWN — once.
 *
 * Keyed by the placement's own id and remembered for as long as the screen is
 * mounted, so a re-render, a refetch that returns the same ads, or a scroll
 * does not count the same impression again.
 */
export function useSponsoredImpressions(placements: SponsoredPlacement[] | undefined) {
  const { mutate: report } = useReportAdEvent();
  const seen = useRef(new Set<string>());

  useEffect(() => {
    for (const entry of placements ?? []) {
      const key = entry.placement?.placementId;
      if (!key || seen.current.has(key)) continue;
      seen.current.add(key);
      report({ placement: entry.placement, type: 'IMPRESSION' });
    }
  }, [placements, report]);
}

export function useSponsored(categoryId?: string) {
  return useQuery({
    queryKey: [...catalogKeys.all, 'sponsored', categoryId ?? 'all'],
    queryFn: ({ signal }) =>
      api.get<{ sponsored: SponsoredPlacement[]; disclosure: string }>(ENDPOINTS.ads.sponsored, {
        // `categoryId`, as the server's query schema names it (and the web sends).
        params: { categoryId },
        signal,
      }),
    staleTime: 60_000,
    // A failed ad request must never break a storefront screen.
    retry: false,
  });
}
