import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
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

/** S6b. The owner's draft preview. */
export const storePreviewKey = ['vendor', 'store', 'design', 'draft-preview'];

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
      queryClient.setQueryData(storeDesignKeys.design, (current) => ({
        ...(current ?? {}),
        design: data.design,
        // S6b. The names of products the sections name.
        ...(data.references && { references: data.references }),
      }));
      queryClient.invalidateQueries({ queryKey: storeDesignKeys.revisions });
      queryClient.invalidateQueries({ queryKey: storePreviewKey });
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

/* ========================================================================== *
 * SaaS S6b: home page sections, their pictures, the preview, collections
 * ========================================================================== */

/** Save the draft's sections: the whole list, in order. Answers `{ design }`. */
export const useSaveStoreSections = () =>
  useDesignWrite((sections) => api.put(ENDPOINTS.vendor.store.design.sections, { sections }));

/** S6c. Save the draft's header and footer menus (each the whole list, in order). */
export const useSaveStoreNavigation = () =>
  useDesignWrite((navigation) => api.put(ENDPOINTS.vendor.store.design.navigation, navigation));

/** S6c. Save the draft's About page (`{ about: null }` removes it). */
export const useSaveStorePages = () => useDesignWrite((pages) => api.put(ENDPOINTS.vendor.store.design.pages, pages));

/** Upload a picture for a section: answers `{ publicId, url }`. */
export function useUploadSectionImage() {
  return useMutation({
    retry: 0,
    mutationFn: async (file) => {
      const form = new FormData();
      form.append('file', file);
      const response = await apiClient.post(ENDPOINTS.vendor.store.design.images, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return response.data?.data?.image;
    },
  });
}


/**
 * The owner's draft, drawn as shoppers would see it:
 * `{ store, sections, about, status, hasUnpublishedChanges }` (S6c: `store.navigation` and `about`).
 */
export function useStoreDraftPreview({ enabled = true } = {}) {
  return useQuery({
    queryKey: storePreviewKey,
    queryFn: async () => (await api.get(ENDPOINTS.vendor.store.design.draftPreview)).preview,
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: (count, error) => error?.status !== 403 && count < 2,
  });
}

export const storeCollectionKeys = {
  all: ['vendor', 'store', 'collections'],
  one: (id) => ['vendor', 'store', 'collections', id],
};

export function useStoreCollections({ enabled = true } = {}) {
  return useQuery({
    queryKey: storeCollectionKeys.all,
    queryFn: async () => (await api.get(ENDPOINTS.vendor.store.design.collections)).collections,
    enabled,
    staleTime: 0,
    retry: (count, error) => error?.status !== 403 && count < 2,
  });
}

export function useStoreCollection(id) {
  return useQuery({
    queryKey: storeCollectionKeys.one(id),
    queryFn: async () => (await api.get(ENDPOINTS.vendor.store.design.collection(id))).collection,
    enabled: Boolean(id),
    staleTime: 0,
    retry: 0,
  });
}

function useCollectionWrite(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: storeCollectionKeys.all });
      if (data?.collection) queryClient.setQueryData(storeCollectionKeys.one(data.collection.id), data.collection);
    },
  });
}

export const useCreateStoreCollection = () =>
  useCollectionWrite((body) => api.post(ENDPOINTS.vendor.store.design.collections, body));
export const useUpdateStoreCollection = () =>
  useCollectionWrite(({ id, ...body }) => api.patch(ENDPOINTS.vendor.store.design.collection(id), body));
export const useDeleteStoreCollection = () =>
  useCollectionWrite((id) => api.delete(ENDPOINTS.vendor.store.design.collection(id)));
