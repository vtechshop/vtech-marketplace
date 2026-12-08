import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';

/**
 * A Home's banners — exactly what the server says a buyer sees, in its order,
 * from the endpoints the website uses. Which are live (switched on, inside
 * their window, linking only a product visible in their channel) is decided
 * there; nothing here filters, reorders or keeps a list of its own.
 *
 * Two lists, as on the website: B2C — the retail Home's (public,
 * `/catalog/banners`); B2B — the Wholesale Home's (signed in,
 * `/customer/b2b/banners`). A banner is in exactly one of them.
 */

export type BannerChannel = 'B2C' | 'B2B';

export interface StorefrontBanner {
  id: string;
  imageUrl: string;
  width: number | null;
  height: number | null;
  altText: string;
  productId: string | null;
}

export const bannerKeys = {
  /** Every Home's banners — what an administrator's write refreshes. */
  live: ['catalog', 'banners'] as const,
  channel: (channel: BannerChannel) => ['catalog', 'banners', channel] as const,
};

export function useStorefrontBanners(channel: BannerChannel = 'B2C') {
  return useQuery({
    queryKey: bannerKeys.channel(channel),
    queryFn: async ({ signal }) =>
      (
        await api.get<{ banners: StorefrontBanner[] }>(
          channel === 'B2B' ? ENDPOINTS.customer.b2b.banners : ENDPOINTS.catalog.banners,
          { signal },
        )
      ).banners,
    staleTime: 60_000,
  });
}
