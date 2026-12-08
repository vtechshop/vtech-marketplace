import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../api/client';
import { ADMIN_ENDPOINTS } from '../core/endpoints';
import { bannerKeys, type BannerChannel } from '../../banners/useBanners';
import type { PickedFile } from '../../vendor/sellerProfile';

/**
 * The administrators' Home banners — the website's `useAdminBanners`, against
 * the same endpoints. Two lists, one per Home: B2C (the retail Home) and B2B
 * (the Wholesale Home). Every write refreshes these lists and both Homes'.
 */

export type BannerStatus = 'LIVE' | 'OFF' | 'SCHEDULED' | 'EXPIRED' | 'PRODUCT_UNAVAILABLE';

export interface AdminBanner {
  id: string;
  name: string;
  altText: string;
  image: { url: string; width: number | null; height: number | null };
  product: { id: string; name: string | null; sku: string | null; visible: boolean } | null;
  /** Which Home shows it. */
  channel: BannerChannel;
  isActive: boolean;
  position: number;
  startAt: string | null;
  endAt: string | null;
  status: BannerStatus;
}

export interface BannerFields {
  name?: string;
  channel?: BannerChannel;
  altText?: string;
  productId?: string | null;
  isActive?: boolean;
  startAt?: string | null;
  endAt?: string | null;
}

export const adminBannerKeys = { all: ['admin', 'banners'] as const };

/** One Home's banners: B2C (retail) or B2B (wholesale). */
export function useAdminBanners(channel: BannerChannel = 'B2C') {
  return useQuery({
    queryKey: [...adminBannerKeys.all, channel],
    queryFn: async ({ signal }) =>
      (await api.get<{ banners: AdminBanner[] }>(ADMIN_ENDPOINTS.banners, { params: { channel }, signal })).banners,
    staleTime: 0,
  });
}

function useBannerWrite<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // A write is never re-sent on its own: a banner the server did create would be made twice.
    retry: 0,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminBannerKeys.all });
      void queryClient.invalidateQueries({ queryKey: bannerKeys.live });
    },
  });
}

function imagePart(file: PickedFile) {
  // React Native's FormData takes a file as `{ uri, name, type }`.
  return { uri: file.uri, name: file.name, type: file.type } as unknown as Blob;
}

export function useCreateBanner() {
  return useBannerWrite(({ file, fields }: { file: PickedFile; fields: BannerFields }) => {
    const form = new FormData();
    form.append('file', imagePart(file));
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      form.append(key, value === null ? '' : String(value));
    }
    return api.post<{ banner: AdminBanner }>(ADMIN_ENDPOINTS.banners, undefined, { formData: form, timeout: 60_000 });
  });
}

export function useUpdateBanner() {
  return useBannerWrite(({ bannerId, patch }: { bannerId: string; patch: BannerFields }) =>
    api.patch<{ banner: AdminBanner }>(ADMIN_ENDPOINTS.bannerById(bannerId), patch),
  );
}

export function useReplaceBannerImage() {
  return useBannerWrite(({ bannerId, file }: { bannerId: string; file: PickedFile }) => {
    const form = new FormData();
    form.append('file', imagePart(file));
    return api.put<{ banner: AdminBanner }>(ADMIN_ENDPOINTS.bannerImage(bannerId), undefined, { formData: form, timeout: 60_000 });
  });
}

export function useSetBannerActive() {
  return useBannerWrite(({ bannerId, isActive }: { bannerId: string; isActive: boolean }) =>
    api.patch<{ banner: AdminBanner }>(ADMIN_ENDPOINTS.bannerActive(bannerId), { isActive }),
  );
}

/** Every banner of one Home, in the new order. */
export function useReorderBanners() {
  return useBannerWrite(({ channel, bannerIds }: { channel: BannerChannel; bannerIds: string[] }) =>
    api.put<{ banners: AdminBanner[] }>(ADMIN_ENDPOINTS.bannerOrder, { channel, bannerIds }),
  );
}

export function useDeleteBanner() {
  return useBannerWrite((bannerId: string) => api.delete(ADMIN_ENDPOINTS.bannerById(bannerId)));
}
