import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';

/**
 * ==========================================================================
 *  PRODUCT REVIEWS
 * ==========================================================================
 *
 * Reading is public, like the product: `GET /catalog/products/:id/reviews`
 * answers a page of reviews and, beside it, the rating summary. Writing is the
 * buyer's: `POST /customer/reviews/products/:id`.
 *
 * WHO MAY REVIEW IS THE SERVER'S DECISION. A review is for somebody who has
 * RECEIVED the product, once. `eligibility` asks the server which of those is
 * true for the signed-in account, and the form is offered only on its answer;
 * the server checks again when the review is sent, so a form shown in error
 * still cannot post one.
 *
 * A review names its author as the server chose to — first name and an initial
 * — and nothing here can show more than that.
 */

/** `ProductReview.toPublicJSON()`. */
export interface Review {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  verifiedPurchase: boolean;
  createdAt: string;
}

/** `review.service.js` `summarise`. `average` is null until there is a review. */
export interface RatingSummary {
  count: number;
  average: number | null;
  distribution: Record<'1' | '2' | '3' | '4' | '5', number>;
}

/** `review.service.js` `eligibility`. */
export interface ReviewEligibility {
  canReview: boolean;
  reason: 'ELIGIBLE' | 'ALREADY_REVIEWED' | 'NOT_RECEIVED' | string;
  review: Review | null;
}

/** The server's own limits (`REVIEW_LIMITS`), so the form can say them before it is sent. */
export const REVIEW_LIMITS = { TITLE_MAX: 120, BODY_MIN: 10, BODY_MAX: 2000 } as const;

export const reviewKeys = {
  all: ['reviews'] as const,
  list: (productId: string) => [...reviewKeys.all, 'list', productId] as const,
  eligibility: (productId: string) => [...reviewKeys.all, 'eligibility', productId] as const,
};

/** A product's reviews, five at a time, with its rating summary. */
export function useProductReviews(productId: string | undefined) {
  return useInfiniteQuery({
    queryKey: reviewKeys.list(productId ?? ''),
    enabled: Boolean(productId),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<Review[]>(ENDPOINTS.catalog.reviews(productId!), {
        params: { page: pageParam, limit: 5 },
        signal,
        // Public, like the product itself.
      });
      return {
        items: envelope.data ?? [],
        summary: (envelope.meta?.summary as RatingSummary | undefined) ?? null,
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 60_000,
  });
}

/** Whether the signed-in account may review this product. Not asked when signed out. */
export function useReviewEligibility(productId: string | undefined) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: reviewKeys.eligibility(productId ?? ''),
    enabled: isAuthenticated && Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<ReviewEligibility>(ENDPOINTS.customer.reviews.eligibility(productId!), { signal }),
    staleTime: 60_000,
    retry: false,
  });
}

export function useCreateReview(productId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { rating: number; title?: string; body: string }) =>
      api.post<{ review: Review }>(ENDPOINTS.customer.reviews.create(productId), input),
    // One review per buyer per product: a repeat is refused by the server, and
    // is never sent on our own initiative.
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: reviewKeys.list(productId) });
      queryClient.invalidateQueries({ queryKey: reviewKeys.eligibility(productId) });
    },
  });
}
