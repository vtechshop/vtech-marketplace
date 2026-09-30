import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

/**
 * A product's reviews: read by anyone, written by a customer who has received
 * the product. The rating summary arrives WITH every page (it is the server's
 * computation over the stored reviews), so the page never works one out.
 */

export const reviewKeys = {
  all: ['reviews'],
  list: (productId) => ['reviews', 'list', productId],
  eligibility: (productId) => ['reviews', 'eligibility', productId],
};

/** How many reviews one "Load more" fetches. */
export const REVIEWS_PAGE_SIZE = 5;

export function useProductReviews(productId) {
  return useInfiniteQuery({
    queryKey: reviewKeys.list(productId),
    enabled: Boolean(productId),
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      // The raw envelope: the summary and the pagination ride in `meta`.
      const response = await apiClient.get(ENDPOINTS.catalog.productReviews(productId), {
        params: { page: pageParam, limit: REVIEWS_PAGE_SIZE },
      });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
        summary: response.data?.meta?.summary ?? null,
      };
    },
    getNextPageParam: (last) => (last.pagination?.hasNextPage ? last.pagination.page + 1 : undefined),
  });
}

/**
 * Whether the signed-in customer may review this product. Asked only of an
 * account that can hold orders — anyone else could never qualify, and asking
 * would only earn a refusal.
 */
export function useReviewEligibility(productId) {
  const { isAuthenticated, hasPermission } = useAuth();
  return useQuery({
    queryKey: reviewKeys.eligibility(productId),
    queryFn: () => api.get(ENDPOINTS.customer.reviews.eligibility(productId)),
    enabled: Boolean(productId) && isAuthenticated && hasPermission(PERMISSIONS.ORDER_READ_OWN),
  });
}

export function useCreateReview(productId) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (review) => api.post(ENDPOINTS.customer.reviews.create(productId), review),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: reviewKeys.list(productId) });
      queryClient.invalidateQueries({ queryKey: reviewKeys.eligibility(productId) });
    },
  });
}
