import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { ProductDTO } from '../../api/types';

/**
 * SaaS S4a. A published store, as shoppers see it — the website's
 * `usePublicStore`, against the same public endpoints.
 *
 * `GET /stores/:slug` answers 404 STORE_NOT_FOUND for every store a shopper
 * may not see (no such address, not open, switched off), so the screen has one
 * "not found" state and learns nothing more.
 */

export interface PublicStore {
  slug: string;
  path: string;
  name: string;
  description: string;
  contact: {
    email: string | null;
    phone: string | null;
    address: { line: string | null; city: string | null; state: string | null; pincode: string | null } | null;
  };
  branding: {
    logo: { url: string } | null;
    banner: { url: string; alt: string | null } | null;
  };
  publishedAt: string | null;
}

export const STORE_SORTS = [
  ['newest', 'Newest'],
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
  ['name_asc', 'Name: A to Z'],
  ['discount', 'Biggest discount'],
] as const;
export type StoreSort = (typeof STORE_SORTS)[number][0];

export const publicStoreKeys = {
  store: (slug: string) => ['stores', slug] as const,
  products: (slug: string, q: string, sort: StoreSort) => ['stores', slug, 'products', q, sort] as const,
};

const notFoundOnce = (count: number, error: { status?: number }) => error?.status !== 404 && count < 2;

export function usePublicStore(slug: string | undefined) {
  return useQuery({
    queryKey: publicStoreKeys.store(slug ?? ''),
    queryFn: async ({ signal }) =>
      (await api.get<{ store: PublicStore }>(ENDPOINTS.stores.bySlug(slug as string), { signal })).store,
    enabled: Boolean(slug),
    staleTime: 60_000,
    retry: notFoundOnce,
  });
}

/** The store's own products, a page at a time. No sponsored placements. */
export function usePublicStoreProducts(slug: string | undefined, { q = '', sort = 'newest' as StoreSort, enabled = true } = {}) {
  return useInfiniteQuery({
    queryKey: publicStoreKeys.products(slug ?? '', q, sort),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<ProductDTO[]>(ENDPOINTS.stores.products(slug as string), {
        params: { page: pageParam, limit: 20, q: q || undefined, sort },
        signal,
      });
      const pagination = envelope.meta?.pagination;
      return {
        products: envelope.data ?? [],
        page: pagination?.page ?? pageParam,
        hasNextPage: pagination?.hasNextPage ?? false,
        total: pagination?.total ?? 0,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    enabled: enabled && Boolean(slug),
    staleTime: 30_000,
    retry: notFoundOnce,
  });
}
