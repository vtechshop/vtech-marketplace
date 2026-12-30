import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { ProductDTO } from '../../api/types';
import type { StoreTheme } from './storeTheme';
import type { CollectionKind, ResolvedLink, StorePageKey, TrustBadge } from './sectionCatalog';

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
  /** SaaS S6a. The PUBLISHED theme, or null (none, or the store builder is off). */
  theme?: StoreTheme | null;
  /** SaaS S6b. The PUBLISHED home page sections, drawn; null while the builder is off. */
  sections?: RenderedSection[] | null;
  /** SaaS S6c. The header and footer menus, drawn; null while the builder is off. */
  navigation?: StoreNavigation | null;
}

/**
 * SaaS S6c. A store's menus as shoppers get them: links already resolved to
 * the store's own paths (links to nothing left out, the default menus when
 * the seller set none), and the platform's policy pages, always shown.
 */
export interface StoreNavigation {
  header: { label: string; link: ResolvedLink }[];
  footer: { label: string; link: ResolvedLink }[];
  policies: { key: string; label: string; href: string }[];
}

/**
 * SaaS S6b. A section as shoppers get it: the server has already chosen the
 * products (only those on sale), resolved links to the store's own pages,
 * taken picture addresses from its own records, and worded trust badges from
 * real data. Sections with nothing to show are left out by the server.
 */
type Picture = { url: string; alt: string | null } | null;
export type RenderedSection = { id: string } & (
  | { type: 'hero'; heading: string; subheading: string | null; image: Picture; cta: { label: string; link: ResolvedLink } | null; align: 'left' | 'center' }
  | {
      type: 'featuredCollection';
      title: string | null;
      description: string | null;
      layout: 'grid' | 'carousel';
      products: ProductDTO[];
      handles: Record<string, string>;
      /** S6c. The collection's own page ("View all"). */
      collection?: { ref: string; href: string };
    }
  | { type: 'productGrid'; title: string | null; source: string; products: ProductDTO[]; handles: Record<string, string> }
  | { type: 'imageWithText'; image: Picture; heading: string; body: string | null; imageSide: 'left' | 'right' }
  | { type: 'richText'; heading: string | null; body: string }
  | { type: 'banner'; image: Picture; link: ResolvedLink | null }
  | { type: 'testimonials'; title: string | null; items: { quote: string; name: string }[] }
  | { type: 'faq'; title: string | null; items: { question: string; answer: string }[] }
  | { type: 'contact'; title: string | null; email: string | null; phone: string | null; address: string | null }
  | { type: 'trustBadges'; title: string | null; badges: TrustBadge[] }
);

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
  product: (slug: string, ref: string) => ['stores', slug, 'product', ref] as const,
  directory: (q: string, sort: DirectorySort) => ['stores', 'directory', q, sort] as const,
  collection: (slug: string, ref: string, sort: CollectionSort | null) => ['stores', slug, 'collection', ref, sort] as const,
  page: (slug: string, page: string) => ['stores', slug, 'page', page] as const,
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

/* ========================================================================== *
 * SaaS S4b: a product by its store handle, and the store directory
 * ========================================================================== */

export interface PublicStoreProduct {
  product: ProductDTO;
  handle: string | null;
  store: PublicStore;
}

/**
 * One product of a store, by its handle (or its id). 404 STORE_NOT_FOUND when
 * the store is hidden; 404 when the product is not this store's or not on sale.
 */
export function usePublicStoreProduct(slug: string | undefined, ref: string | undefined) {
  return useQuery({
    queryKey: publicStoreKeys.product(slug ?? '', ref ?? ''),
    queryFn: ({ signal }) =>
      api.get<PublicStoreProduct>(ENDPOINTS.stores.product(slug as string, ref as string), { signal }),
    enabled: Boolean(slug && ref),
    staleTime: 60_000,
    retry: notFoundOnce,
  });
}

export interface DirectoryStore {
  slug: string;
  path: string;
  name: string;
  description: string;
  logo: { url: string } | null;
}

export const DIRECTORY_SORTS = [
  ['newest', 'Newest'],
  ['name', 'Name: A to Z'],
] as const;
export type DirectorySort = (typeof DIRECTORY_SORTS)[number][0];

/**
 * The open stores, a page at a time. 404 unless the `stores` and
 * `storeDirectory` switches are both on.
 */
export function usePublicStores({ q = '', sort = 'newest' as DirectorySort, enabled = true } = {}) {
  return useInfiniteQuery({
    queryKey: publicStoreKeys.directory(q, sort),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<DirectoryStore[]>(ENDPOINTS.stores.directory, {
        params: { page: pageParam, limit: 24, q: q || undefined, sort },
        signal,
      });
      const pagination = envelope.meta?.pagination;
      return {
        stores: envelope.data ?? [],
        page: pagination?.page ?? pageParam,
        hasNextPage: pagination?.hasNextPage ?? false,
        total: pagination?.total ?? 0,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    enabled,
    staleTime: 30_000,
    retry: notFoundOnce,
  });
}

/* ========================================================================== *
 * SaaS S6c: collection pages, and the About and Contact pages
 * ========================================================================== */

/** `featured` is the seller's own order (hand-picked collections only). */
export const COLLECTION_SORTS = [
  ['featured', 'Featured'],
  ['newest', 'Newest'],
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number][0];

export interface PublicCollection {
  ref: string;
  title: string;
  description: string | null;
  kind: CollectionKind;
}

/**
 * A collection's page, a page of products at a time, with the store (theme
 * and menus). 404 COLLECTION_NOT_FOUND for a hidden or unknown collection
 * (or with the builder off); 404 STORE_NOT_FOUND for a hidden store.
 */
export function usePublicStoreCollection(slug: string | undefined, ref: string | undefined, sort: CollectionSort | null) {
  return useInfiniteQuery({
    queryKey: publicStoreKeys.collection(slug ?? '', ref ?? '', sort),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<ProductDTO[]>(ENDPOINTS.stores.collection(slug as string, ref as string), {
        params: { page: pageParam, limit: 20, sort: sort ?? undefined },
        signal,
      });
      const meta = (envelope.meta ?? {}) as {
        pagination?: { page: number; hasNextPage: boolean; total: number };
        handles?: Record<string, string>;
        sort?: CollectionSort;
        collection?: PublicCollection;
        store?: PublicStore;
      };
      return {
        products: envelope.data ?? [],
        page: meta.pagination?.page ?? pageParam,
        hasNextPage: meta.pagination?.hasNextPage ?? false,
        total: meta.pagination?.total ?? 0,
        handles: meta.handles ?? {},
        sort: meta.sort ?? null,
        collection: meta.collection ?? null,
        store: meta.store ?? null,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    enabled: Boolean(slug && ref),
    staleTime: 30_000,
    retry: notFoundOnce,
  });
}

export type PublicStorePage =
  | { key: 'about'; heading: string | null; body: string }
  | { key: 'contact'; email: string | null; phone: string | null; address: string | null };

/** The store's About or Contact page: `{ page, store }`. 404 when there is nothing to show. */
export function usePublicStorePage(slug: string | undefined, page: StorePageKey | undefined) {
  return useQuery({
    queryKey: publicStoreKeys.page(slug ?? '', page ?? ''),
    queryFn: ({ signal }) =>
      api.get<{ page: PublicStorePage; store: PublicStore }>(ENDPOINTS.stores.page(slug as string, page as string), { signal }),
    enabled: Boolean(slug && page),
    staleTime: 60_000,
    retry: notFoundOnce,
  });
}
