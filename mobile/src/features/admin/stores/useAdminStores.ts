import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { ADMIN_ENDPOINTS } from '../core/endpoints';
import type { MyStore } from '../../stores/useMyStore';
import type { DesignReferences, DraftPreview, StoreCollection, StoreDesign } from '../../stores/useStoreDesign';

/**
 * SaaS S5. Administrators and sellers' stores — the website's
 * `features/admin/useAdminStores.js`, against the same endpoints. Every action
 * answers the store as it now is; the list and the store are refetched after.
 */

export type StoreStatus = MyStore['status'];

export interface AdminStoreRow {
  id: string;
  slug: string;
  path: string;
  name: string;
  status: StoreStatus;
  seller: { id: string; businessName: string | null; status: string | null };
  slugRequest: MyStore['slugRequest'];
  publishedAt: string | null;
  updatedAt: string;
  /** S6d. Whether shoppers see a design, and whether an administrator removed one. */
  design?: { published: boolean; version: number; removed: boolean };
}

export interface AdminStore extends Omit<MyStore, 'suspension'> {
  seller: { id: string; businessName: string | null; status: string | null };
  suspension: { reason: string; at: string; by: string | null } | null;
  slugHistory: { slug: string; changedAt: string }[];
}

export interface AdminStoresParams {
  q?: string;
  status?: StoreStatus | '';
  slugRequest?: 'PENDING' | '';
  /** S6d. */
  design?: 'published' | 'removed' | '';
  page?: number;
  limit?: number;
}

export const adminStoreKeys = {
  all: ['admin', 'stores'] as const,
  list: (params: AdminStoresParams) => ['admin', 'stores', 'list', params] as const,
  one: (id: string) => ['admin', 'stores', 'one', id] as const,
  // S6d. Under `all`, so every store action refetches them.
  design: (id: string) => ['admin', 'stores', 'design', id] as const,
  preview: (id: string, view: AdminDesignView, version: number | null) =>
    ['admin', 'stores', 'design', id, 'preview', view, version] as const,
};

/** Same words as the website and the seller's screen. */
export const STORE_STATUS_LABELS: Record<StoreStatus, { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  PUBLISHED: { label: 'Open', tone: 'success' },
  PAUSED: { label: 'Paused', tone: 'warning' },
  SUSPENDED: { label: 'Suspended', tone: 'danger' },
};

/** The server's limits for a moderation reason (constants/stores.js). */
export const REASON_MIN = 5;
export const REASON_MAX = 500;

export function useAdminStores(params: AdminStoresParams) {
  return useQuery({
    queryKey: adminStoreKeys.list(params),
    queryFn: async ({ signal }) => {
      const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== '' && value != null));
      const envelope = await api.envelope<AdminStoreRow[]>(ADMIN_ENDPOINTS.stores, { params: query, signal });
      const meta = envelope.meta as { pagination?: never; pendingSlugRequests?: number } | undefined;
      return {
        items: envelope.data ?? [],
        pagination: envelope.meta?.pagination ?? null,
        pendingSlugRequests: meta?.pendingSlugRequests ?? 0,
      };
    },
    placeholderData: keepPreviousData,
  });
}

export function useAdminStore(storeId: string | undefined) {
  return useQuery({
    queryKey: adminStoreKeys.one(storeId ?? ''),
    queryFn: async ({ signal }) =>
      (await api.get<{ store: AdminStore }>(ADMIN_ENDPOINTS.storeById(storeId as string), { signal })).store,
    enabled: Boolean(storeId),
  });
}

function useStoreAction<TInput>(request: (input: TInput) => Promise<{ store: AdminStore }>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: TInput) => (await request(input)).store,
    retry: 0,
    onSuccess: (store) => {
      queryClient.setQueryData(adminStoreKeys.one(store.id), store);
      void queryClient.invalidateQueries({ queryKey: adminStoreKeys.all });
    },
  });
}

export const useSuspendStore = () =>
  useStoreAction(({ storeId, reason }: { storeId: string; reason: string }) =>
    api.post<{ store: AdminStore }>(ADMIN_ENDPOINTS.suspendStore(storeId), { reason }),
  );

export const useUnsuspendStore = () =>
  useStoreAction(({ storeId, reason }: { storeId: string; reason: string }) =>
    api.post<{ store: AdminStore }>(ADMIN_ENDPOINTS.unsuspendStore(storeId), { reason }),
  );

/** A rejection needs a reason, which the seller sees. */
export const useDecideSlugRequest = () =>
  useStoreAction(
    ({ storeId, decision, reason }: { storeId: string; decision: 'APPROVED' | 'REJECTED'; reason?: string }) =>
      api.post<{ store: AdminStore }>(
        ADMIN_ENDPOINTS.storeSlugDecision(storeId),
        reason ? { decision, reason } : { decision },
      ),
  );

/* ---------------------------------------------------------------- S6d design */

export type AdminDesignView = 'published' | 'draft' | 'revision';

export interface AdminStoreDesign {
  store: { id: string; slug: string; name: string; status: StoreStatus };
  design: StoreDesign;
  references: DesignReferences;
  revisions: { version: number; publishedAt: string; restoredFrom: number | null; live: boolean }[];
  collections: StoreCollection[];
  imageCount: number;
}

export interface AdminDesignPreview extends Omit<DraftPreview, 'hasUnpublishedChanges'> {
  view: AdminDesignView;
  version: number | null;
  removal: StoreDesign['removal'];
}

/** A store's design for administrators — the website's useAdminStoreDesign. Read-only. */
export function useAdminStoreDesign(storeId: string | undefined, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: adminStoreKeys.design(storeId ?? ''),
    queryFn: ({ signal }) => api.get<AdminStoreDesign>(ADMIN_ENDPOINTS.storeDesign(storeId as string), { signal }),
    enabled: Boolean(storeId) && enabled,
    retry: false,
  });
}

/** One design drawn as shoppers would see it. */
export function useAdminStoreDesignPreview(
  storeId: string | undefined,
  { view = 'published', version = null }: { view?: AdminDesignView; version?: number | null } = {},
) {
  return useQuery({
    queryKey: adminStoreKeys.preview(storeId ?? '', view, version),
    queryFn: async ({ signal }) =>
      (
        await api.get<{ preview: AdminDesignPreview }>(ADMIN_ENDPOINTS.storeDesignPreview(storeId as string), {
          params: view === 'revision' ? { view, version } : { view },
          signal,
        })
      ).preview,
    enabled: Boolean(storeId) && (view !== 'revision' || Boolean(version)),
    retry: false,
  });
}

/** Take the published design down. The seller is told in the app. */
export function useRemoveStoreDesign() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ storeId, reason }: { storeId: string; reason: string }) =>
      api.post<{ store: AdminStore; design: StoreDesign }>(ADMIN_ENDPOINTS.removeStoreDesign(storeId), { reason }),
    retry: 0,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: adminStoreKeys.all }),
  });
}
