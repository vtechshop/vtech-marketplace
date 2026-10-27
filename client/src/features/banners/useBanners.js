import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * A Home's banners — exactly the list the server says a buyer sees, in its
 * order. Which banners are live (switched on, inside their window, linking only
 * a product visible in their channel) is decided there; nothing here filters or
 * reorders them.
 *
 * Two lists: B2C, the retail Home's (the website and the app alike, public);
 * B2B, the Wholesale Home's (signed in, like the wholesale catalogue).
 */
export const bannerKeys = {
  live: ['catalog', 'banners'],
  channel: (channel) => ['catalog', 'banners', channel],
};

export function useStorefrontBanners(channel = 'B2C') {
  return useQuery({
    queryKey: bannerKeys.channel(channel),
    queryFn: async () =>
      (await api.get(channel === 'B2B' ? ENDPOINTS.customer.b2b.banners : ENDPOINTS.catalog.banners)).banners,
    staleTime: 60_000,
  });
}
