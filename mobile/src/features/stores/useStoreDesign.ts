import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { HeadingFont, RadiusName, ResolvedTheme, StoreTheme, ThemePreset } from './storeTheme';
import type { CollectionKind, DraftSection, SectionLink } from './sectionCatalog';
import type { PublicStore, RenderedSection, StoreNavigation } from './usePublicStore';
import type { PickedFile } from '../vendor/sellerProfile';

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

/** S6c. A menu item as the seller sets it: words, and a link by id. */
export interface DraftNavItem {
  label: string;
  link: SectionLink;
}
export interface DraftNavigation {
  header: DraftNavItem[];
  footer: DraftNavItem[];
}
export interface DraftPages {
  about: { heading: string | null; body: string } | null;
}

/** S6b. The home page's sections are part of the draft and of what is published. S6c: menus and pages too. */
export interface DesignConfig {
  theme: ThemeSettings;
  homepage?: { sections: DraftSection[] };
  navigation?: DraftNavigation;
  pages?: DraftPages;
}

export interface StoreDesign {
  draft: DesignConfig;
  published: DesignConfig | null;
  version: number;
  publishedAt: string | null;
  draftUpdatedAt: string | null;
  restoredFrom: number | null;
  hasUnpublishedChanges: boolean;
  resolved: { draft: ResolvedTheme; published: ResolvedTheme | null };
  canPublish: boolean;
  /** S6d. An administrator took the published design down; cleared by publishing again. */
  removal?: { reason: string; at: string; version: number | null; by?: string | null } | null;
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
  // S6b.
  draftPreview: ['vendor', 'store', 'design', 'draft-preview'] as const,
  collections: ['vendor', 'store', 'design', 'collections'] as const,
  collection: (id: string) => ['vendor', 'store', 'design', 'collections', id] as const,
};

/** S6b. Names of the products the draft's sections pick, so the editor can show them. */
export type DesignReferences = { products: Record<string, { name: string; sku: string | null; status: string }> };

type DesignReply = { design: StoreDesign; references?: DesignReferences };

export function useStoreDesign({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.design,
    queryFn: ({ signal }) =>
      api.get<{ design: StoreDesign; themes: ThemeChoice[]; references?: DesignReferences }>(
        ENDPOINTS.vendor.store.design.root,
        { signal },
      ),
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
        ...(data.references && { references: data.references }),
      }));
      void queryClient.invalidateQueries({ queryKey: storeDesignKeys.revisions });
      void queryClient.invalidateQueries({ queryKey: storeDesignKeys.draftPreview });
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

/* ========================================================================== *
 * SaaS S6b: home page sections, their pictures, the draft preview, collections
 * ========================================================================== */

/** Save the whole list of sections as the draft. 422 SECTIONS_INVALID names each problem by `sections.N.…`. */
export const useSaveStoreSections = () =>
  useDesignWrite((sections: DraftSection[]) => api.put<DesignReply>(ENDPOINTS.vendor.store.design.sections, { sections }));

/** S6c. Save the draft's header and footer menus. 422 NAVIGATION_INVALID names each problem by `header.N…` / `footer.N…`. */
export const useSaveStoreNavigation = () =>
  useDesignWrite((navigation: DraftNavigation) => api.put<DesignReply>(ENDPOINTS.vendor.store.design.navigation, navigation));

/** S6c. Save the draft's About page (`{ about: null }` removes it). */
export const useSaveStorePages = () =>
  useDesignWrite((pages: DraftPages) => api.put<DesignReply>(ENDPOINTS.vendor.store.design.pages, pages));

/** Upload a picture for a section: answers `{ publicId, url }`, which the section then names. */
export function useUploadSectionImage() {
  return useMutation({
    retry: 0,
    mutationFn: async (file: PickedFile) => {
      const form = new FormData();
      // React Native's FormData takes a file as `{ uri, name, type }`.
      form.append('file', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      return (
        await api.post<{ image: { publicId: string; url: string } }>(ENDPOINTS.vendor.store.design.images, undefined, {
          formData: form,
          timeout: 60_000,
        })
      ).image;
    },
  });
}

/** The owner's draft, drawn as shoppers would see it. Never cached by the server. */
export interface DraftPreview {
  store: PublicStore & { theme: StoreTheme | null; navigation?: StoreNavigation | null };
  sections: RenderedSection[];
  /** S6c. The draft About page, as its page would show it. */
  about?: { heading: string | null; body: string } | null;
  status: string;
  hasUnpublishedChanges: boolean;
}

export function useStoreDraftPreview({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.draftPreview,
    queryFn: async ({ signal }) =>
      (await api.get<{ preview: DraftPreview }>(ENDPOINTS.vendor.store.design.draftPreview, { signal })).preview,
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: (count, error: { status?: number }) => error?.status !== 403 && count < 2,
  });
}

export interface StoreCollection {
  id: string;
  /** S6c. Its web address (null before migration 040), and what a link uses. */
  handle?: string | null;
  ref?: string;
  kind?: CollectionKind;
  category?: { id: string; name: string; active: boolean } | null;
  visible?: boolean;
  title: string;
  description: string | null;
  productCount: number;
  products?: { id: string; name: string; status: string; image: string | null }[];
  updatedAt: string;
}

export function useStoreCollections({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: storeDesignKeys.collections,
    queryFn: async ({ signal }) =>
      (await api.get<{ collections: StoreCollection[] }>(ENDPOINTS.vendor.store.design.collections, { signal }))
        .collections,
    enabled,
    staleTime: 0,
    retry: (count, error: { status?: number }) => error?.status !== 403 && count < 2,
  });
}

export function useStoreCollection(id: string | null) {
  return useQuery({
    queryKey: storeDesignKeys.collection(id ?? ''),
    queryFn: async ({ signal }) =>
      (await api.get<{ collection: StoreCollection }>(ENDPOINTS.vendor.store.design.collection(id as string), { signal }))
        .collection,
    enabled: Boolean(id),
    staleTime: 0,
    retry: false,
  });
}

export interface CollectionInput {
  title: string;
  description?: string | null;
  productIds: string[];
  /** S6c. */
  handle?: string;
  kind?: CollectionKind;
  categoryId?: string;
  visible?: boolean;
}

function useCollectionWrite<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: storeDesignKeys.collections });
      void queryClient.invalidateQueries({ queryKey: storeDesignKeys.draftPreview });
    },
  });
}

export const useCreateStoreCollection = () =>
  useCollectionWrite((input: CollectionInput) => api.post(ENDPOINTS.vendor.store.design.collections, input));
export const useUpdateStoreCollection = () =>
  useCollectionWrite(({ id, ...input }: CollectionInput & { id: string }) =>
    api.patch(ENDPOINTS.vendor.store.design.collection(id), input),
  );
/** 409 COLLECTION_IN_USE while a section or a menu link (draft or published) uses it. */
export const useDeleteStoreCollection = () =>
  useCollectionWrite((id: string) => api.delete(ENDPOINTS.vendor.store.design.collection(id)));
