import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';

/**
 * The Home banners — exactly what the server says a shopper sees, in its
 * order, from the endpoint the website uses. Which are live (switched on,
 * inside their window, linking only a product the storefront shows) is decided
 * there; nothing here filters, reorders or keeps a list of its own.
 */

export interface StorefrontBanner {
  id: string;
  imageUrl: string;
  width: number | null;
  height: number | null;
  altText: string;
  productId: string | null;
}

export const bannerKeys = { live: ['catalog', 'banners'] as const };

export function useStorefrontBanners() {
  return useQuery({
    queryKey: bannerKeys.live,
    queryFn: async ({ signal }) =>
      (await api.get<{ banners: StorefrontBanner[] }>(ENDPOINTS.catalog.banners, { signal })).banners,
    staleTime: 60_000,
  });
}
