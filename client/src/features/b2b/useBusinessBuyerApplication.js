import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

/**
 * Phase 3 — business buyer verification.
 *
 * The applicant's own application (account page) and the administrators'
 * review queue. Whether an account may buy wholesale is decided on the
 * server; these hooks only show and send.
 */

export const buyerApplicationKeys = {
  mine: ['b2b', 'application', 'mine'],
  adminList: (params) => ['admin', 'business-buyers', params],
  adminDetail: (id) => ['admin', 'business-buyers', 'detail', id],
};

/** The caller's latest application, its documents and what is required. */
export function useMyBuyerApplication({ enabled = true } = {}) {
  return useQuery({
    queryKey: buyerApplicationKeys.mine,
    queryFn: () => api.get(ENDPOINTS.customer.b2b.application),
    enabled,
  });
}

/**
 * May this account see its wholesale HISTORY (orders, disputes, past requests)?
 * The server's rule (middleware/b2bHistoryAccess.js): an account that may
 * request quotes, or one holding `B2B_HISTORY_READ_OWN` that has a business
 * buyer application on file. Every customer holds that permission, so the
 * application is what separates a buyer under review from a shopper who never
 * applied. `alsoAllow` adds permissions that open the page on their own
 * (conversations: CHAT_READ, as before Phase 3).
 */
export function useB2BHistoryAccess({ alsoAllow = [] } = {}) {
  const { isAuthenticated, isLoading, hasPermission, hasAnyPermission } = useAuth();
  const direct =
    hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST) || (alsoAllow.length > 0 && hasAnyPermission(alsoAllow));
  const needsApplication = Boolean(isAuthenticated) && !direct && hasPermission(PERMISSIONS.B2B_HISTORY_READ_OWN);
  const mine = useMyBuyerApplication({ enabled: needsApplication });
  return {
    allowed: Boolean(isAuthenticated) && (direct || (needsApplication && Boolean(mine.data?.application))),
    isLoading: Boolean(isLoading) || (needsApplication && mine.isPending),
  };
}

function useApplicationMutation(mutationFn) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn,
    onSuccess: (data) => {
      if (data?.requirements) queryClient.setQueryData(buyerApplicationKeys.mine, data);
      return queryClient.invalidateQueries({ queryKey: buyerApplicationKeys.mine });
    },
  });
}

export function useStartBuyerApplication() {
  return useApplicationMutation((details) => api.post(ENDPOINTS.customer.b2b.application, details ?? {}));
}

export function useUpdateBuyerApplication() {
  return useApplicationMutation((details) => api.put(ENDPOINTS.customer.b2b.application, details));
}

export function useSubmitBuyerApplication() {
  return useApplicationMutation(() => api.post(ENDPOINTS.customer.b2b.submitApplication, {}));
}

/** Multipart. The response carries no URL: the file is private. */
export function useUploadBuyerDocument() {
  return useApplicationMutation(async ({ file, type, maskedConfirmed }) => {
    const form = new FormData();
    form.append('file', file);
    form.append('type', type);
    if (maskedConfirmed) form.append('maskedConfirmed', 'true');
    const response = await apiClient.post(ENDPOINTS.customer.b2b.applicationDocuments, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return response.data?.data;
  });
}

export function useDeleteBuyerDocument() {
  return useApplicationMutation((documentId) =>
    api.delete(ENDPOINTS.customer.b2b.applicationDocument(documentId)),
  );
}

/** A five-minute link, minted on demand and never stored. */
export function useBuyerDocumentLink() {
  return useMutation({
    retry: false,
    mutationFn: (documentId) => api.get(ENDPOINTS.customer.b2b.applicationDocumentLink(documentId)),
  });
}

/* ---------------------------------- admin --------------------------------- */

export function useAdminBusinessBuyers(params) {
  return useQuery({
    queryKey: buyerApplicationKeys.adminList(params),
    // The list endpoint is paginated: the rows ARE the data.
    queryFn: async () => {
      const response = await apiClient.get(ENDPOINTS.admin.businessBuyers, { params });
      return { items: response.data?.data ?? [], pagination: response.data?.meta?.pagination ?? null };
    },
  });
}

export function useAdminBusinessBuyer(id) {
  return useQuery({
    queryKey: buyerApplicationKeys.adminDetail(id),
    queryFn: () => api.get(ENDPOINTS.admin.businessBuyerById(id)),
    enabled: Boolean(id),
  });
}

export function useAdminBuyerDocumentLink() {
  return useMutation({
    retry: false,
    mutationFn: ({ id, documentId }) => api.get(ENDPOINTS.admin.businessBuyerDocumentLink(id, documentId)),
  });
}

export function useReviewBusinessBuyer() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ id, ...body }) => api.post(ENDPOINTS.admin.reviewBusinessBuyer(id), body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'business-buyers'] }),
  });
}

/**
 * After an approval the applicant's permissions change on the server; this
 * re-reads the signed-in account so the wholesale screens open without a
 * reload. Used by the account page when it sees APPROVED.
 */
export function useRefreshAfterApproval() {
  const { refreshUser } = useAuth();
  return () => refreshUser().catch(() => null);
}
