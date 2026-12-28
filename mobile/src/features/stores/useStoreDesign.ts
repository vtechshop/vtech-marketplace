import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { HeadingFont, RadiusName, ResolvedTheme, ThemePreset } from './storeTheme';

/**
 * SaaS S6a. The store page's design — the website's `useStoreDesign`, against
 * the same endpoints.
 *
 * `GET /vendor/store/design` answers `{ design, themes }`; every write answers
 * `{ design }`, which replaces the cached one. Needs the `stores` AND
 * `storeBuilder` switches: otherwise 403 FEATURE_DISABLED.
 */

export interface ThemeSettings {
  preset: ThemePreset;
  brand: string | null;
  accent: string | null;
  headingFont: HeadingFont | null;
  radius: RadiusName | null;
}

export interface StoreDesign {
  draft: { theme: ThemeSettings };
  published: { theme: ThemeSettings } | null;
  version: number;
  publishedAt: string | null;
  draftUpdatedAt: string | null;
  restoredFrom: number | null;
  hasUnpublishedChanges: boolean;
  resolved: { draft: ResolvedTheme; published: ResolvedTheme | null };
  canPublish: boolean;
}

export interface ThemeChoice {
  name: ThemePreset;
  label: string;
  description: string;
  defaults: { brand: string; accent: string; headingFont: HeadingFont; radius: RadiusName };
  tokens: ResolvedTheme;
}

export interface StoreRevision {
  version: number;
  publishedAt: string;
  restoredFrom: number | null;
  live: boolean;
  config: { theme: ThemeSettings };
  resolved: ResolvedTheme;
}

export interface ThemePreview {
  theme: ThemeSettings;
  resolved: ResolvedTheme;
  problems: { field: string; message: string }[];
}

export const storeDesignKeys = {
  design: ['vendor', 'store', 'design'] as const,
  revisions: ['vendor', 'store', 'design', 'revisions'] as const,
  preview: (theme: ThemeSettings | null) => ['vendor', 'store', 'design', 'preview', theme] as const,
};

type DesignReply = { design: StoreDesign };

export function useStoreDesign({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.design,
    queryFn: ({ signal }) => api.get<{ design: StoreDesign; themes: ThemeChoice[] }>(ENDPOINTS.vendor.store.design.root, { signal }),
    enabled,
    staleTime: 0,
    retry: (count, error: { status?: number }) => error?.status !== 403 && count < 2,
  });
}

/** What a theme would look like, from the server's own arithmetic, without saving it. */
export function useThemePreview(theme: ThemeSettings | null, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.preview(theme),
    queryFn: async () => (await api.post<{ preview: ThemePreview }>(ENDPOINTS.vendor.store.design.preview, theme)).preview,
    enabled: enabled && Boolean(theme?.preset),
    staleTime: 60_000,
    placeholderData: (previous) => previous,
    retry: false,
  });
}

function useDesignWrite<TInput>(mutationFn: (input: TInput) => Promise<DesignReply>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: (data) => {
      queryClient.setQueryData(storeDesignKeys.design, (current: { themes?: ThemeChoice[] } | undefined) => ({
        ...(current ?? {}),
        design: data.design,
      }));
      void queryClient.invalidateQueries({ queryKey: storeDesignKeys.revisions });
    },
  });
}

export const useSaveStoreTheme = () =>
  useDesignWrite((theme: ThemeSettings) => api.put<DesignReply>(ENDPOINTS.vendor.store.design.theme, theme));
export const usePublishStoreDesign = () =>
  useDesignWrite((_: void) => api.post<DesignReply>(ENDPOINTS.vendor.store.design.publish, {}));
export const useDiscardStoreDesign = () =>
  useDesignWrite((_: void) => api.post<DesignReply>(ENDPOINTS.vendor.store.design.discard, {}));
export const useRestoreStoreRevision = () =>
  useDesignWrite((version: number) => api.post<DesignReply>(ENDPOINTS.vendor.store.design.restore(version), {}));

export function useStoreRevisions({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.revisions,
    queryFn: async ({ signal }) =>
      (await api.get<{ revisions: StoreRevision[] }>(ENDPOINTS.vendor.store.design.revisions, { signal })).revisions,
    enabled,
    staleTime: 0,
    retry: false,
  });
}
