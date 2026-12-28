import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * SaaS S3. A seller's own store settings.
 *
 * `GET /vendor/store` creates the store as a DRAFT on the first visit and
 * answers `{ store }`. Every write answers the whole store, which replaces the
 * cached copy. While the `stores` switch is off every route answers 403
 * FEATURE_DISABLED.
 */

export const myStoreKeys = {
  mine: ['vendor', 'store'],
  slugCheck: (slug) => ['vendor', 'store', 'slug-check', slug],
  readiness: ['vendor', 'store', 'readiness'],
};

export function useMyStore({ enabled = true } = {}) {
  return useQuery({
    queryKey: myStoreKeys.mine,
    queryFn: async () => (await api.get(ENDPOINTS.vendor.store.root)).store,
    enabled,
    staleTime: 0,
    retry: (count, error) => error?.status !== 403 && count < 2,
  });
}

function useStoreWrite(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: (data) => {
      queryClient.setQueryData(myStoreKeys.mine, data.store);
      // S6a. A change to the store can change what it still needs to open.
      queryClient.invalidateQueries({ queryKey: myStoreKeys.readiness });
    },
  });
}

/**
 * SaaS S6a. What the store still needs before it can open:
 * `{ ready, checks: [{ key, label, ok }] }`. Publishing is refused (409
 * STORE_NOT_READY) until every check passes.
 */
export function useStoreReadiness({ enabled = true } = {}) {
  return useQuery({
    queryKey: myStoreKeys.readiness,
    queryFn: async () => (await api.get(ENDPOINTS.vendor.store.readiness)).readiness,
    enabled,
    staleTime: 0,
    retry: 0,
  });
}

export const useSaveStore = () => useStoreWrite((changes) => api.patch(ENDPOINTS.vendor.store.root, changes));

export const useSetStoreSlug = () => useStoreWrite((slug) => api.put(ENDPOINTS.vendor.store.slug, { slug }));

export const useReplaceStoreImage = () =>
  useStoreWrite(async ({ kind, file, alt }) => {
    const form = new FormData();
    if (alt) form.append('alt', alt);
    form.append('file', file);
    const response = await apiClient.put(ENDPOINTS.vendor.store.media(kind), form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data?.data;
  });

/** SaaS S4a. Open the store to shoppers, or close it for now. */
export const usePublishStore = () => useStoreWrite(() => api.post(ENDPOINTS.vendor.store.publish, {}));
export const usePauseStore = () => useStoreWrite(() => api.post(ENDPOINTS.vendor.store.pause, {}));

/** SaaS S5. A live store asks an administrator for a new address: `{ slug, note? }`. */
export const useRequestStoreSlug = () =>
  useStoreWrite(({ slug, note }) => api.post(ENDPOINTS.vendor.store.slugRequest, note ? { slug, note } : { slug }));

/** SaaS S5. Withdraw a pending request, or dismiss a rejected one. */
export const useWithdrawStoreSlugRequest = () =>
  useStoreWrite(() => api.delete(ENDPOINTS.vendor.store.slugRequest));

export const useRemoveStoreImage = () =>
  useStoreWrite((kind) => api.delete(ENDPOINTS.vendor.store.media(kind)));

/** Is this address free? Asked while the seller types (debounced by the caller). */
export function useStoreSlugCheck(slug, { enabled = true } = {}) {
  return useQuery({
    queryKey: myStoreKeys.slugCheck(slug),
    queryFn: async () =>
      (await api.get(ENDPOINTS.vendor.store.slugCheck, { params: { slug } })).check,
    enabled: enabled && Boolean(slug),
    staleTime: 10_000,
    retry: 0,
  });
}
