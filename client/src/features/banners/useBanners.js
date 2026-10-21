import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * The Home banners — exactly the list the server says a shopper sees, in its
 * order. Which banners are live (switched on, inside their window, linking only
 * a product the storefront shows) is decided there, for the website and the app
 * alike; nothing here filters or reorders them.
 */
export const bannerKeys = { live: ['catalog', 'banners'] };

export function useStorefrontBanners() {
  return useQuery({
    queryKey: bannerKeys.live,
    queryFn: async () => (await api.get(ENDPOINTS.catalog.banners)).banners,
    staleTime: 60_000,
  });
}
