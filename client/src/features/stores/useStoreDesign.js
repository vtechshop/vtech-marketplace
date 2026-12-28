import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * SaaS S6a. The store page's design: the draft the seller edits, the copy
 * shoppers see, and the published versions.
 *
 * `GET /vendor/store/design` answers `{ design, themes }`; every write answers
 * `{ design }`, which replaces the cached one. Needs the `stores` AND
 * `storeBuilder` switches: otherwise 403 FEATURE_DISABLED.
 */

export const storeDesignKeys = {
  design: ['vendor', 'store', 'design'],
  revisions: ['vendor', 'store', 'design', 'revisions'],
  preview: (theme) => ['vendor', 'store', 'design', 'preview', theme],
};

export function useStoreDesign({ enabled = true } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.design,
    queryFn: () => api.get(ENDPOINTS.vendor.store.design.root),
    enabled,
    staleTime: 0,
    retry: (count, error) => error?.status !== 403 && count < 2,
  });
}

/**
 * What a theme would look like, from the server's own arithmetic, without
 * saving it: `{ theme, resolved, problems }`. Asked as the seller changes
 * settings (the caller debounces).
 */
export function useThemePreview(theme, { enabled = true } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.preview(theme),
    queryFn: async () => (await api.post(ENDPOINTS.vendor.store.design.preview, theme)).preview,
    enabled: enabled && Boolean(theme?.preset),
    staleTime: 60_000,
    placeholderData: (previous) => previous,
    retry: 0,
  });
}

function useDesignWrite(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: (data) => {
      queryClient.setQueryData(storeDesignKeys.design, (current) => ({ ...(current ?? {}), design: data.design }));
      queryClient.invalidateQueries({ queryKey: storeDesignKeys.revisions });
    },
  });
}

export const useSaveStoreTheme = () => useDesignWrite((theme) => api.put(ENDPOINTS.vendor.store.design.theme, theme));
export const usePublishStoreDesign = () => useDesignWrite(() => api.post(ENDPOINTS.vendor.store.design.publish, {}));
export const useDiscardStoreDesign = () => useDesignWrite(() => api.post(ENDPOINTS.vendor.store.design.discard, {}));
export const useRestoreStoreRevision = () =>
  useDesignWrite((version) => api.post(ENDPOINTS.vendor.store.design.restore(version), {}));

export function useStoreRevisions({ enabled = true } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.revisions,
    queryFn: async () => (await api.get(ENDPOINTS.vendor.store.design.revisions)).revisions,
    enabled,
    staleTime: 0,
    retry: 0,
  });
}
