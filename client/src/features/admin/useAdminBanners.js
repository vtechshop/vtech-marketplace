import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { bannerKeys } from '@/features/banners/useBanners';

/**
 * The administrators' Home banners. Every write refreshes both this list and
 * the storefront's, so what the shop shows follows at once.
 */

export const adminBannerKeys = { all: ['admin', 'banners'] };

export function useAdminBanners() {
  return useQuery({
    queryKey: adminBannerKeys.all,
    queryFn: async () => (await api.get(ENDPOINTS.admin.banners)).banners ?? [],
    staleTime: 0,
  });
}

function useBannerWrite(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    // A write is never re-sent on its own: a banner the server did create
    // would otherwise be made twice.
    retry: false,
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminBannerKeys.all });
      queryClient.invalidateQueries({ queryKey: bannerKeys.live });
    },
  });
}

/** The fields a banner form sends, as multipart text. */
function appendFields(form, fields) {
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    form.append(key, value === null ? '' : String(value));
  }
}

export const useCreateBanner = () =>
  useBannerWrite(async ({ file, fields }) => {
    const form = new FormData();
    form.append('file', file);
    appendFields(form, fields);
    const response = await apiClient.post(ENDPOINTS.admin.banners, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data?.data?.banner;
  });

export const useUpdateBanner = () =>
  useBannerWrite(async ({ bannerId, patch }) => (await api.patch(ENDPOINTS.admin.bannerById(bannerId), patch)).banner);

export const useReplaceBannerImage = () =>
  useBannerWrite(async ({ bannerId, file }) => {
    const form = new FormData();
    form.append('file', file);
    const response = await apiClient.put(ENDPOINTS.admin.bannerImage(bannerId), form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data?.data?.banner;
  });

export const useSetBannerActive = () =>
  useBannerWrite(async ({ bannerId, isActive }) => (await api.patch(ENDPOINTS.admin.bannerActive(bannerId), { isActive })).banner);

export const useReorderBanners = () =>
  useBannerWrite(async (bannerIds) => (await api.put(ENDPOINTS.admin.bannerOrder, { bannerIds })).banners);

export const useDeleteBanner = () =>
  useBannerWrite(async (bannerId) => api.delete(ENDPOINTS.admin.bannerById(bannerId)));
