import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { ProductDTO } from '../../api/types';

/**
 * ==========================================================================
 *  SPONSORED SPACES, AS A SHOPPER SEES THEM — `features/spaces/useSpaces.js`
 * ==========================================================================
 *
 * The fixed monthly placements a seller wins at auction, pays for and supplies
 * artwork for: one on Home, one on each category's listing. This is the half
 * of that product the shopper sees.
 *
 *   GET /spaces/home
 *   GET /spaces/category/:categoryId
 *
 * PUBLIC and unauthenticated — a shopper browses before signing in. Nothing is
 * reported back: the placement was paid for months ago, so there is no
 * impression to bill and no beacon to fire. (That is the difference from the
 * pay-per-click cards in `features/catalog/useCatalog.ts`, which do report.)
 */

const PATHS = {
  home: '/spaces/home',
  category: (categoryId: string) => `/spaces/category/${categoryId}`,
};

/** What is running in a space — `spaceServing.service.js`. */
export interface SpaceContent {
  headline?: string | null;
  subtext?: string | null;
  imageUrl?: string | null;
  product?: ProductDTO | null;
}

export interface SpacePlacement {
  space: { id: string; key?: string; name?: string; placement?: string };
  /** `null` when the month did not sell, or its artwork is not approved. */
  sponsored: SpaceContent | null;
}

interface SpacePlacements {
  spaces: SpacePlacement[];
  /** The server states the label too: "Sponsored". */
  disclosure?: string;
}

export const placementKeys = {
  all: ['space-placements'] as const,
  page: (placement: 'HOME' | 'CATEGORY', categoryId?: string) =>
    ['space-placements', placement, categoryId ?? 'root'] as const,
};

/**
 * What is running in this screen's reserved spaces.
 *
 * `retry: false` because an advertisement is decoration. If it fails the
 * screen is a storefront without a banner, which is a perfectly good screen;
 * retrying would cost the shopper latency for something they did not ask for.
 */
export function useSpacePlacements({
  placement,
  categoryId,
}: {
  placement: 'HOME' | 'CATEGORY';
  categoryId?: string;
}) {
  const enabled = placement === 'HOME' || Boolean(categoryId);

  return useQuery({
    queryKey: placementKeys.page(placement, categoryId),
    queryFn: ({ signal }) =>
      api.get<SpacePlacements>(
        placement === 'HOME' ? PATHS.home : PATHS.category(categoryId as string),
        // Public: no token is needed, and none is sent.
        { anonymous: true, signal },
      ),
    enabled,
    retry: false,
    // A monthly placement does not change between visits.
    staleTime: 5 * 60_000,
  });
}
