import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Vendor inventory hooks. Person 2.
 *
 * Quantities move only through `adjust`, mirroring the API. There is no
 * "save the whole inventory record" mutation, because a form that PUTs a
 * quantity would silently overwrite whatever changed while it was open — and
 * with reservations in play, what changed may be a real customer's order.
 */

export const inventoryKeys = {
  all: ['vendor', 'inventory'],
  list: (params) => ['vendor', 'inventory', 'list', params],
  detail: (productId) => ['vendor', 'inventory', 'detail', productId],
};

export function useInventoryList(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: inventoryKeys.list(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.vendor.inventory, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
  });
}

export function useInventory(productId) {
  return useQuery({
    queryKey: inventoryKeys.detail(productId),
    queryFn: () => api.get(ENDPOINTS.vendor.inventoryByProduct(productId)),
    enabled: Boolean(productId),
  });
}

function useInventoryMutation(mutationFn) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    // Reserved counts change under the seller's feet as orders arrive, so the
    // whole list is refetched rather than patched from the response.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: inventoryKeys.all }),
  });
}

export const useAdjustStock = () =>
  useInventoryMutation(({ productId, delta, setTo, channel, reason }) =>
    api.post(ENDPOINTS.vendor.inventoryAdjust(productId), { delta, setTo, channel, reason }),
  );

export const useUpdateInventorySettings = () =>
  useInventoryMutation(({ productId, patch }) =>
    api.patch(ENDPOINTS.vendor.inventorySettings(productId), patch),
  );
