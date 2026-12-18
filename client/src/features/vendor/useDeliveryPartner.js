import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';

/**
 * The seller's delivery partner: one configuration for the whole account,
 * used for every retail and wholesale order. The server never sends a secret
 * back — `config.secretsSet` only names which secret fields are stored.
 */

export const deliveryPartnerKey = ['vendor', 'delivery-partner'];

export function useDeliveryPartner() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: deliveryPartnerKey,
    queryFn: () => api.get(ENDPOINTS.vendor.b2b.deliveryPartner),
    enabled: isAuthenticated,
  });
}

function usePartnerMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn,
    onSuccess: (data) => {
      queryClient.setQueryData(deliveryPartnerKey, (current) =>
        current ? { ...current, config: data.config } : current,
      );
      queryClient.invalidateQueries({ queryKey: deliveryPartnerKey });
    },
  });
}

export function useSaveDeliveryPartner() {
  return usePartnerMutation((payload) => api.put(ENDPOINTS.vendor.b2b.deliveryPartner, payload));
}

export function useTestDeliveryPartner() {
  return usePartnerMutation(() => api.post(ENDPOINTS.vendor.b2b.deliveryPartnerTest, {}));
}

/** "Ship Order": book through the partner. Not retried — see useFulfillment. */
export function useBookShipment() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ orderId, idempotencyKey }) =>
      api.post(ENDPOINTS.vendor.b2b.bookShipment(orderId), { idempotencyKey }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['b2b'] });
    },
  });
}

export const PARTNER_STATUS_LABEL = {
  CONNECTED: 'Connected',
  NOT_CONNECTED: 'Not connected',
  FAILED: 'Connection failed',
};

export const PARTNER_STATUS_TONE = {
  CONNECTED: 'success',
  NOT_CONNECTED: 'warning',
  FAILED: 'danger',
};
