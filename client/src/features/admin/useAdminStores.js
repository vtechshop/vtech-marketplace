import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * SaaS S5. Administrators and sellers' stores: the list, one store, and the
 * three actions. Every action answers the store as it now is; the list and the
 * store are refetched after it. The server checks every permission.
 */

export const adminStoreKeys = {
  all: ['admin', 'stores'],
  list: (params) => ['admin', 'stores', 'list', params],
  one: (id) => ['admin', 'stores', 'one', id],
  // S6d. Under `all`, so every store action refetches them.
  design: (id) => ['admin', 'stores', 'design', id],
  preview: (id, view, version) => ['admin', 'stores', 'design', id, 'preview', view, version ?? null],
};

export function useAdminStores(params) {
  return useQuery({
    queryKey: adminStoreKeys.list(params),
    queryFn: async () => {
      const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null));
      const response = await apiClient.get(ENDPOINTS.admin.stores, { params: query });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
        pendingSlugRequests: response.data?.meta?.pendingSlugRequests ?? 0,
      };
    },
    placeholderData: keepPreviousData,
  });
}

export function useAdminStore(storeId) {
  return useQuery({
    queryKey: adminStoreKeys.one(storeId),
    queryFn: async () => (await api.get(ENDPOINTS.admin.storeById(storeId))).store,
    enabled: Boolean(storeId),
  });
}

function useStoreAction(request) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables) => (await request(variables)).store,
    onSuccess: (store) => {
      queryClient.setQueryData(adminStoreKeys.one(store.id), store);
      queryClient.invalidateQueries({ queryKey: adminStoreKeys.all });
    },
  });
}

/** `{ storeId, reason }` */
export const useSuspendStore = () =>
  useStoreAction(({ storeId, reason }) => api.post(ENDPOINTS.admin.suspendStore(storeId), { reason }));

/** `{ storeId, reason }` */
export const useUnsuspendStore = () =>
  useStoreAction(({ storeId, reason }) => api.post(ENDPOINTS.admin.unsuspendStore(storeId), { reason }));

/** `{ storeId, decision: 'APPROVED' | 'REJECTED', reason? }` (a rejection needs a reason) */
export const useDecideSlugRequest = () =>
  useStoreAction(({ storeId, decision, reason }) =>
    api.post(ENDPOINTS.admin.storeSlugDecision(storeId), reason ? { decision, reason } : { decision }),
  );

/* ---------------------------------------------------------------- S6d design */

/** A store's design for administrators: published, draft, revisions, collections. Read-only. */
export function useAdminStoreDesign(storeId, { enabled = true } = {}) {
  return useQuery({
    queryKey: adminStoreKeys.design(storeId),
    queryFn: () => api.get(ENDPOINTS.admin.storeDesign(storeId)),
    enabled: Boolean(storeId) && enabled,
    retry: false,
  });
}

/** One design drawn as shoppers would see it: `view` published | draft | revision (with `version`). */
export function useAdminStoreDesignPreview(storeId, { view = 'published', version = null } = {}) {
  return useQuery({
    queryKey: adminStoreKeys.preview(storeId, view, version),
    queryFn: async () =>
      (
        await api.get(ENDPOINTS.admin.storeDesignPreview(storeId), {
          params: view === 'revision' ? { view, version } : { view },
        })
      ).preview,
    enabled: Boolean(storeId) && (view !== 'revision' || Boolean(version)),
    retry: false,
  });
}

/** `{ storeId, reason }`: take the published design down. The seller is told in the app. */
export function useRemoveStoreDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ storeId, reason }) => api.post(ENDPOINTS.admin.removeStoreDesign(storeId), { reason }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: adminStoreKeys.all }),
  });
}
