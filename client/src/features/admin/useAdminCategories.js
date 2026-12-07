import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { catalogKeys } from '@/features/catalog/useCatalog';

/**
 * Category curation, for an administrator.
 *
 * Three operations, because the server offers three: list (inactive ones
 * included), create and update. There is no delete endpoint — a category that
 * should stop being used is switched off with `isActive`, which keeps the
 * products already filed under it filed somewhere.
 *
 * Every write invalidates the two other readers of this tree as well: the
 * storefront's category tree, and the flat list a seller picks from in the
 * product editor. An administrator who adds a category and then finds it
 * missing from the form it was added for has been lied to by a cache.
 */

export const adminCategoryKeys = {
  all: ['admin', 'categories'],
};

export function useAdminCategories() {
  return useQuery({
    queryKey: adminCategoryKeys.all,
    queryFn: async () => (await api.get(ENDPOINTS.admin.categories)).categories ?? [],
    staleTime: 0,
  });
}

function useCategoryWrite(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    // A write is never re-sent on its own: a create the server did accept
    // would otherwise be made twice.
    retry: false,
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: adminCategoryKeys.all });
      queryClient.invalidateQueries({ queryKey: catalogKeys.all });
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });
}

export const useCreateCategory = () =>
  useCategoryWrite((payload) => api.post(ENDPOINTS.admin.categories, payload));

export const useUpdateCategory = () =>
  useCategoryWrite(({ categoryId, patch }) => api.patch(ENDPOINTS.admin.categoryById(categoryId), patch));

/** A seller's request: approved, it is switched on and the seller is told. */
export const useApproveCategory = () =>
  useCategoryWrite((categoryId) => api.post(ENDPOINTS.admin.approveCategory(categoryId)));

/** A seller's request, refused with a reason the seller is sent. The request is deleted. */
export const useRejectCategory = () =>
  useCategoryWrite(({ categoryId, reason }) => api.post(ENDPOINTS.admin.rejectCategory(categoryId), { reason }));
