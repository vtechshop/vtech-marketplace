import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';

/**
 * Vendor account hooks. Person 2 (supply side).
 *
 * `useMySeller` is the one every vendor screen keys off. It answers three
 * things at once — am I a seller, what is my status, and what am I being asked
 * to do — so the portal can route a PENDING seller to onboarding and an
 * APPROVED one to the dashboard without a second round trip.
 *
 * It is enabled for any signed-in user, not just vendors: answering
 * "isSeller: false" is exactly what the Become-a-seller page needs.
 */

export const vendorKeys = {
  me: ['vendor', 'me'],
  dashboard: ['vendor', 'dashboard'],
  documents: ['vendor', 'documents'],
  queue: (params) => ['admin', 'verification-queue', params],
  verification: (id) => ['admin', 'verification', id],
  sellers: (params) => ['admin', 'sellers', params],
};

export function useMySeller() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorKeys.me,
    queryFn: () => api.get(ENDPOINTS.vendor.me),
    enabled: isAuthenticated,
  });
}

/**
 * Whether this account IS a seller: a SellerProfile exists, in any status.
 *
 * Seller identity, the thing the server's `requireSellerIdentity` checks — and
 * not the VENDOR role, which an account can hold with no profile behind it.
 * False while `/vendor/me` is still on its way, so nothing seller-only is asked
 * for on a guess. Shares `useMySeller`'s cache: no extra request.
 */
export function useIsSeller() {
  const { data } = useMySeller();
  return data?.isSeller ?? Boolean(data?.seller);
}

export function useVendorDashboard() {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: vendorKeys.dashboard,
    queryFn: () => api.get(ENDPOINTS.vendor.dashboard),
    enabled: isAuthenticated,
    retry: false,
  });
}

function useVendorMutation(mutationFn, { afterSuccess } = {}) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onSuccess: async () => {
      // Status, channels and documents all feed the same onboarding view.
      queryClient.invalidateQueries({ queryKey: vendorKeys.me });
      queryClient.invalidateQueries({ queryKey: vendorKeys.dashboard });
      await afterSuccess?.();
    },
  });
}

/**
 * Registering to sell grants VENDOR on the server, so the signed-in user held in
 * AuthProvider is stale the moment this succeeds — see `refreshUser`.
 *
 * A failed re-read is caught deliberately and only here: the registration itself
 * SUCCEEDED, and reporting it as failed would invite a second attempt that the
 * server refuses with 409. The cost of a failed re-read is exactly the old
 * behaviour — the workspace opens after a reload.
 */
export function useRegisterSeller() {
  const { refreshUser } = useAuth();
  return useVendorMutation((payload) => api.post(ENDPOINTS.vendor.register, payload), {
    afterSuccess: () => refreshUser().catch(() => null),
  });
}

export const useUpdateSellerProfile = () =>
  useVendorMutation((payload) => api.patch(ENDPOINTS.vendor.profile, payload));

export const useSetChannels = () =>
  useVendorMutation((sellingChannels) => api.put(ENDPOINTS.vendor.channels, { sellingChannels }));

export const useSubmitVerification = () =>
  useVendorMutation((payload) => api.post(ENDPOINTS.vendor.submitVerification, payload ?? {}));

export const useDeleteDocument = () =>
  useVendorMutation((documentId) => api.delete(ENDPOINTS.vendor.documentById(documentId)));

/**
 * Upload a verification document.
 *
 * Multipart, so it bypasses the JSON default on the shared axios instance. The
 * response carries no URL by design — the file lives in private storage and is
 * opened through a short-lived signed link minted on demand.
 */
export function useUploadDocument() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ file, type, label }) => {
      const form = new FormData();
      form.append('file', file);
      form.append('type', type);
      if (label) form.append('label', label);

      const response = await apiClient.post(ENDPOINTS.vendor.documents, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return response.data?.data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.me }),
  });
}

/** Mint a temporary link, then open it. Never stored, never rendered as href. */
export function useDocumentLink() {
  return useMutation({
    mutationFn: (documentId) => api.get(ENDPOINTS.vendor.documentLink(documentId)),
  });
}

/* -------------------------------------------------------------------------- *
 * Admin review
 * -------------------------------------------------------------------------- */

export function useVerificationQueue(params = { page: 1, limit: 20 }) {
  return useQuery({
    queryKey: vendorKeys.queue(params),
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.verificationQueue, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
  });
}

export function useVerification(verificationId) {
  return useQuery({
    queryKey: vendorKeys.verification(verificationId),
    queryFn: () => api.get(ENDPOINTS.admin.verificationById(verificationId)),
    enabled: Boolean(verificationId),
  });
}

export function useReviewVerification() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ verificationId, decision, reviewNote, changesRequested }) =>
      api.post(ENDPOINTS.admin.reviewVerification(verificationId), {
        decision,
        reviewNote,
        changesRequested,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    },
  });
}
