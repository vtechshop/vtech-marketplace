import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * A seller's Billing & Invoice Details — what their invoices print.
 *
 * `GET /vendor/billing` answers with the details, whether they are complete,
 * and the registration's GSTIN and PAN, which are read-only here: they change
 * only through the business details and their verification.
 */

export const sellerBillingKeys = {
  mine: ['vendor', 'billing'],
  admin: (sellerId) => ['admin', 'sellers', sellerId, 'billing'],
};

export function useSellerBilling() {
  return useQuery({
    queryKey: sellerBillingKeys.mine,
    queryFn: () => api.get(ENDPOINTS.vendor.billing),
    // A seller's own form: always the latest, and a signature preview link that is still fresh.
    staleTime: 0,
  });
}

function useBillingWrite(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    retry: 0,
    onSuccess: (billing) => queryClient.setQueryData(sellerBillingKeys.mine, billing),
  });
}

export const useSaveBilling = () => useBillingWrite((details) => api.put(ENDPOINTS.vendor.billing, details));

const IMAGE_PATHS = {
  logo: ENDPOINTS.vendor.billingLogo,
  signature: ENDPOINTS.vendor.billingSignature,
};

export const useReplaceBillingImage = () =>
  useBillingWrite(async ({ kind, file }) => {
    const form = new FormData();
    form.append('file', file);
    const response = await apiClient.put(IMAGE_PATHS[kind], form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data?.data;
  });

export const useRemoveBillingImage = () => useBillingWrite((kind) => api.delete(IMAGE_PATHS[kind]));

/** Admin, read-only: no admin route can change these. */
export function useAdminSellerBilling(sellerId, { enabled = true } = {}) {
  return useQuery({
    queryKey: sellerBillingKeys.admin(sellerId),
    queryFn: () => api.get(ENDPOINTS.admin.sellerBilling(sellerId)),
    enabled: Boolean(sellerId) && enabled,
    staleTime: 0,
  });
}
