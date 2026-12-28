import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { PickedFile } from '../vendor/sellerProfile';

/**
 * SaaS S3. A seller's own store settings — the website's `useMyStore`, against
 * the same endpoints.
 *
 * `GET /vendor/store` creates the store as a DRAFT on the first visit. Every
 * write answers the whole store, which replaces the cached copy. While the
 * platform's `stores` switch is off every route answers 403 FEATURE_DISABLED.
 */

export type StoreMediaKind = 'logo' | 'banner';

export interface MyStore {
  id: string;
  slug: string;
  path: string;
  name: string;
  description: string;
  contact: {
    email: string | null;
    phone: string | null;
    addressLine: string | null;
    city: string | null;
    state: string | null;
    pincode: string | null;
    showAddress: boolean;
  };
  branding: {
    logo: { url: string } | null;
    banner: { url: string; alt: string | null } | null;
  };
  status: 'DRAFT' | 'PUBLISHED' | 'PAUSED' | 'SUSPENDED';
  slugEditable: boolean;
  publishedAt: string | null;
  pausedAt: string | null;
  /** SaaS S5. A request to change a live store's address, if any. */
  slugRequest?: {
    slug: string;
    note: string;
    status: 'PENDING' | 'REJECTED';
    requestedAt: string;
    decidedAt: string | null;
    reason: string | null;
  } | null;
  /** SaaS S5. Why the marketplace suspended the store (only while SUSPENDED). */
  suspension?: { reason: string; at: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoreInput {
  name?: string;
  description?: string;
  contact?: Partial<Omit<MyStore['contact'], 'showAddress'> & { showAddress: boolean }>;
}

export interface SlugCheck {
  slug: string;
  available: boolean;
  current?: boolean;
  problem?: 'SLUG_FORMAT' | 'SLUG_RESERVED' | 'SLUG_TAKEN' | 'SLUG_LOCKED';
  message?: string;
}

/** Mirrors server/src/constants/stores.js. */
export const STORE_LIMITS = {
  nameMin: 2,
  nameMax: 60,
  descriptionMax: 500,
  slugMin: 3,
  slugMax: 40,
  bannerAltMax: 120,
} as const;
export const SLUG_FORMAT = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

export const STORE_IMAGE_RULES: Record<StoreMediaKind, { label: string; maxBytes: number; limitLabel: string }> = {
  logo: { label: 'Logo', maxBytes: 2 * 1024 * 1024, limitLabel: '2 MB' },
  banner: { label: 'Banner', maxBytes: 4 * 1024 * 1024, limitLabel: '4 MB' },
};
export const STORE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const myStoreKeys = {
  mine: ['vendor', 'store'] as const,
  slugCheck: (slug: string) => ['vendor', 'store', 'slug-check', slug] as const,
  readiness: ['vendor', 'store', 'readiness'] as const,
};

/** SaaS S6a. One thing a store needs before it can open, as the server checks it. */
export interface ReadinessCheck {
  key: 'sellerApproved' | 'name' | 'slug' | 'logo' | 'contactEmail' | 'publishedProduct';
  label: string;
  ok: boolean;
}
export interface StoreReadiness {
  ready: boolean;
  checks: ReadinessCheck[];
}

/**
 * SaaS S6a. What the store still needs before it can open — the website's
 * `useStoreReadiness`. Publishing is refused (409 STORE_NOT_READY) until every
 * check passes.
 */
export function useStoreReadiness({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: myStoreKeys.readiness,
    queryFn: async ({ signal }) =>
      (await api.get<{ readiness: StoreReadiness }>(ENDPOINTS.vendor.store.readiness, { signal })).readiness,
    enabled,
    staleTime: 0,
    retry: false,
  });
}

type StoreReply = { store: MyStore };

export function useMyStore({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: myStoreKeys.mine,
    queryFn: async ({ signal }) => (await api.get<StoreReply>(ENDPOINTS.vendor.store.root, { signal })).store,
    enabled,
    staleTime: 0,
    retry: (count, error: { status?: number }) => error?.status !== 403 && count < 2,
  });
}

function useStoreWrite<TInput>(mutationFn: (input: TInput) => Promise<StoreReply>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // Never re-sent on its own: an upload the server did store would be stored twice.
    retry: 0,
    onSuccess: (data) => {
      queryClient.setQueryData(myStoreKeys.mine, data.store);
      // S6a. A change to the store can change what it still needs to open.
      void queryClient.invalidateQueries({ queryKey: myStoreKeys.readiness });
    },
  });
}

export function useSaveStore() {
  return useStoreWrite((input: StoreInput) => api.patch<StoreReply>(ENDPOINTS.vendor.store.root, input));
}

export function useSetStoreSlug() {
  return useStoreWrite((slug: string) => api.put<StoreReply>(ENDPOINTS.vendor.store.slug, { slug }));
}

export function useReplaceStoreImage() {
  return useStoreWrite(({ kind, file, alt }: { kind: StoreMediaKind; file: PickedFile; alt?: string }) => {
    const form = new FormData();
    if (alt) form.append('alt', alt);
    // React Native's FormData takes a file as `{ uri, name, type }`.
    form.append('file', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
    return api.put<StoreReply>(ENDPOINTS.vendor.store.media(kind), undefined, { formData: form, timeout: 60_000 });
  });
}

/** SaaS S4a. Open the store to shoppers, or close it for now. */
export function usePublishStore() {
  return useStoreWrite(() => api.post<StoreReply>(ENDPOINTS.vendor.store.publish, {}));
}

export function usePauseStore() {
  return useStoreWrite(() => api.post<StoreReply>(ENDPOINTS.vendor.store.pause, {}));
}

/** SaaS S5. A live store asks an administrator for a new address. */
export function useRequestStoreSlug() {
  return useStoreWrite(({ slug, note }: { slug: string; note?: string }) =>
    api.post<StoreReply>(ENDPOINTS.vendor.store.slugRequest, note ? { slug, note } : { slug }),
  );
}

/** SaaS S5. Withdraw a pending request, or dismiss a rejected one. */
export function useWithdrawStoreSlugRequest() {
  return useStoreWrite(() => api.delete<StoreReply>(ENDPOINTS.vendor.store.slugRequest));
}

export function useRemoveStoreImage() {
  return useStoreWrite((kind: StoreMediaKind) => api.delete<StoreReply>(ENDPOINTS.vendor.store.media(kind)));
}

/** Is this address free? Asked while the seller types (debounced by the caller). */
export function useStoreSlugCheck(slug: string, enabled = true) {
  return useQuery({
    queryKey: myStoreKeys.slugCheck(slug),
    queryFn: async ({ signal }) =>
      (await api.get<{ check: SlugCheck }>(ENDPOINTS.vendor.store.slugCheck, { params: { slug }, signal })).check,
    enabled: enabled && Boolean(slug),
    staleTime: 10_000,
    retry: 0,
  });
}
