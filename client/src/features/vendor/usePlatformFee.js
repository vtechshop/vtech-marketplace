import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { vendorKeys } from '@/features/vendor/useVendor';

/**
 * The annual vendor platform fee, seller side and admin side.
 *
 * Nothing here sends an amount, a period or a split: the server decides all
 * three. Paying sends only that the seller accepts the current Seller Terms.
 */

export const platformFeeKeys = {
  all: ['platform-fee'],
  mine: ['platform-fee', 'mine'],
  admin: ['platform-fee', 'admin'],
  settings: ['platform-fee', 'admin', 'settings'],
  sellers: (params) => ['platform-fee', 'admin', 'sellers', params],
  seller: (id) => ['platform-fee', 'admin', 'seller', id],
  payments: (params) => ['platform-fee', 'admin', 'payments', params],
  revenue: ['platform-fee', 'admin', 'revenue'],
};

/** The seller's own fee: `{ fee, openPayment, payments, checkout }`. */
export function useMyPlatformFee() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: platformFeeKeys.mine,
    queryFn: () => api.get(ENDPOINTS.vendor.platformFee),
    enabled: isAuthenticated,
    retry: false,
  });
}

function useFeeMutation(mutationFn, { invalidateSeller = false } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: platformFeeKeys.all });
      // `/vendor/me` carries the fee block (`platformFee.sellable`) the banner reads.
      if (invalidateSeller) queryClient.invalidateQueries({ queryKey: vendorKeys.me });
    },
  });
}

/** Open (or reuse) the attempt. Returns `{ payment, checkout, reused }`. */
export const usePayPlatformFee = () =>
  useFeeMutation(({ termsVersion }) =>
    api.post(ENDPOINTS.vendor.payPlatformFee, { acceptTerms: true, termsVersion }),
  );

/** Ask the server to confirm with the gateway. Returns `{ payment, changed, fee }`. */
export const useVerifyPlatformFee = () =>
  useFeeMutation(
    ({ paymentId, providerPayload }) =>
      api.post(ENDPOINTS.vendor.verifyPlatformFeePayment(paymentId), providerPayload ? { providerPayload } : {}),
    { invalidateSeller: true },
  );

/* --- Admin ----------------------------------------------------------------- */

export function useAdminFeeSettings() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: platformFeeKeys.settings,
    queryFn: () => api.get(ENDPOINTS.admin.platformFee.settings),
    enabled: isAuthenticated,
  });
}

export function useAdminFeeSellers(params) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: platformFeeKeys.sellers(params),
    queryFn: () => api.get(ENDPOINTS.admin.platformFee.sellers, { params }),
    enabled: isAuthenticated,
  });
}

export function useAdminFeeSeller(sellerId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: platformFeeKeys.seller(sellerId),
    queryFn: () => api.get(ENDPOINTS.admin.platformFee.seller(sellerId)),
    enabled: isAuthenticated && Boolean(sellerId),
  });
}

export function useAdminFeePayments(params) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: platformFeeKeys.payments(params),
    queryFn: () => api.get(ENDPOINTS.admin.platformFee.payments, { params }),
    enabled: isAuthenticated,
  });
}

export function useAdminFeeRevenue() {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: platformFeeKeys.revenue,
    queryFn: () => api.get(ENDPOINTS.admin.platformFee.revenue),
    enabled: isAuthenticated,
  });
}

export const useUpdateFeeSettings = () =>
  useFeeMutation((patch) => api.patch(ENDPOINTS.admin.platformFee.settings, patch));
export const useWaiveFee = () =>
  useFeeMutation(({ sellerId, ...body }) => api.post(ENDPOINTS.admin.platformFee.waive(sellerId), body));
export const useExtendFee = () =>
  useFeeMutation(({ sellerId, ...body }) => api.post(ENDPOINTS.admin.platformFee.extend(sellerId), body));
export const useSetFirstDue = () =>
  useFeeMutation(({ sellerId, ...body }) => api.post(ENDPOINTS.admin.platformFee.firstDue(sellerId), body));
export const useRefundFee = () =>
  useFeeMutation(({ paymentId, reason }) => api.post(ENDPOINTS.admin.platformFee.refund(paymentId), { reason }));

/* --- Display ----------------------------------------------------------------- */

export const FEE_STATE_LABEL = Object.freeze({
  NOT_REQUIRED: 'Not required',
  WAIVED: 'Waived',
  DUE: 'Due',
  ACTIVE: 'Active',
  RENEWAL_DUE: 'Renewal due',
  GRACE: 'Overdue (grace period)',
  LAPSED: 'Selling paused',
});

export const FEE_STATE_TONE = Object.freeze({
  NOT_REQUIRED: 'neutral',
  WAIVED: 'brand',
  DUE: 'warning',
  ACTIVE: 'success',
  RENEWAL_DUE: 'warning',
  GRACE: 'danger',
  LAPSED: 'danger',
});

/** "30 Dec 2027", in India's timezone. */
export function feeDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' });
  } catch {
    return '—';
  }
}
