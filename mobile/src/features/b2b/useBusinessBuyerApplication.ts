import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { ADMIN_ENDPOINTS } from '../admin/core/endpoints';
import type { PickedFile } from '../vendor/sellerProfile';
import { fetchPage } from '../admin/finance/shared';

/**
 * Phase 3 — business buyer verification. The same API as the website
 * (`client/src/features/b2b/useBusinessBuyerApplication.js`).
 *
 * The applicant's own application (account screen) and the administrators'
 * review queue. Whether an account may buy wholesale is the server's decision.
 */

export type BuyerApplicationStatus =
  | 'DRAFT'
  | 'PENDING'
  | 'CHANGES_REQUESTED'
  | 'APPROVED'
  | 'REJECTED'
  | 'REVOKED';

export interface BuyerAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
}

export interface BuyerApplication {
  id: string;
  status: BuyerApplicationStatus;
  legalName: string | null;
  gstin: string | null;
  pan: string | null;
  address: BuyerAddress;
  contactPerson: string | null;
  source: string;
  round: number;
  submittedAt: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  isLegacy: boolean;
  updatedAt: string;
}

export interface BuyerDocument {
  id: string;
  type: string;
  status: 'SUBMITTED' | 'ACCEPTED' | 'NEEDS_CORRECTION';
  reviewNote: string | null;
  originalFilename: string | null;
  purged: boolean;
  deleted?: boolean;
}

export interface BuyerRequirements {
  enforced: boolean;
  requiredDocumentTypes: string[];
  optionalDocumentTypes: string[];
  acceptMaskedAadhaar: boolean;
  documentLabels: Record<string, string>;
}

export interface MyBuyerApplication {
  application: BuyerApplication | null;
  documents: BuyerDocument[];
  requirements: BuyerRequirements;
  canStartNew: boolean;
}

export interface BuyerApplicationInput {
  legalName: string;
  gstin: string;
  pan: string;
  contactPerson: string | null;
  address: { line1: string; line2: string | null; city: string; state: string; pincode: string };
}

export const buyerApplicationKeys = {
  mine: ['b2b', 'application', 'mine'] as const,
  admin: ['admin', 'business-buyers'] as const,
  adminList: (params: object) => ['admin', 'business-buyers', params] as const,
  adminDetail: (id: string) => ['admin', 'business-buyers', 'detail', id] as const,
};

const PATHS = ENDPOINTS.customer.b2b;

export function useMyBuyerApplication({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: buyerApplicationKeys.mine,
    queryFn: ({ signal }) => api.get<MyBuyerApplication>(PATHS.application, { signal }),
    enabled,
  });
}

function useApplicationMutation<TInput>(fn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation<unknown, ApiError, TInput>({
    mutationFn: fn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: buyerApplicationKeys.mine }),
  });
}

export const useStartBuyerApplication = () =>
  useApplicationMutation((input: BuyerApplicationInput) => api.post(PATHS.application, input));

export const useUpdateBuyerApplication = () =>
  useApplicationMutation((input: BuyerApplicationInput) => api.put(PATHS.application, input));

export const useSubmitBuyerApplication = () =>
  useApplicationMutation((_: void) => api.post(PATHS.submitApplication, {}));

export const useDeleteBuyerDocument = () =>
  useApplicationMutation((documentId: string) => api.delete(PATHS.applicationDocument(documentId)));

/** Multipart, as the website sends it. The response carries no URL: the file is private. */
export const useUploadBuyerDocument = () =>
  useApplicationMutation((input: { file: PickedFile; type: string; maskedConfirmed?: boolean }) => {
    const form = new FormData();
    // React Native's FormData takes a file as `{ uri, name, type }`.
    form.append('file', { uri: input.file.uri, name: input.file.name, type: input.file.type } as unknown as Blob);
    form.append('type', input.type);
    if (input.maskedConfirmed) form.append('maskedConfirmed', 'true');
    return api.post(PATHS.applicationDocuments, undefined, { formData: form, timeout: 60_000 });
  });

/** A five-minute link, minted on demand and never stored. */
export function useBuyerDocumentLink() {
  return useMutation<{ url: string; expiresInSeconds: number }, ApiError, string>({
    mutationFn: (documentId) => api.get(PATHS.applicationDocumentLink(documentId)),
    retry: 0,
  });
}

/* ---------------------------------- admin --------------------------------- */

export interface AdminBuyerRow {
  id: string;
  status: BuyerApplicationStatus;
  legalName: string | null;
  gstin: string | null;
  pan: string | null;
  isLegacy: boolean;
  hasDuplicates: boolean;
  submittedAt: string | null;
  createdAt: string;
}

export interface AdminBuyerDetail {
  application: BuyerApplication & {
    duplicateFlags: { field: string; otherStatus: string }[];
    reapplyBlocked: boolean;
    reapplyBlockReason: string | null;
    legacy: { payableOrders: string[] };
  };
  applicant: { id: string; name: string; email: string } | null;
  earlierApplications: number;
  documents: BuyerDocument[];
  rounds: { round: number; submittedAt: string; decision: string | null; decidedAt: string | null; reason: string | null }[];
}

export function useAdminBusinessBuyers(params: { status?: string; page?: number }) {
  return useQuery({
    queryKey: buyerApplicationKeys.adminList(params),
    // Paginated: the rows ARE the data, the pages are in meta.
    queryFn: ({ signal }) => fetchPage<AdminBuyerRow>(ADMIN_ENDPOINTS.businessBuyers, { limit: 50, ...params }, signal),
  });
}

export function useAdminBusinessBuyer(id: string) {
  return useQuery({
    queryKey: buyerApplicationKeys.adminDetail(id),
    queryFn: ({ signal }) => api.get<AdminBuyerDetail>(ADMIN_ENDPOINTS.businessBuyerById(id), { signal }),
    enabled: Boolean(id),
  });
}

export function useAdminBuyerDocumentLink() {
  return useMutation<{ url: string }, ApiError, { id: string; documentId: string }>({
    mutationFn: ({ id, documentId }) => api.get(ADMIN_ENDPOINTS.businessBuyerDocumentLink(id, documentId)),
    retry: 0,
  });
}

export type BuyerDecision = 'APPROVE' | 'REQUEST_CHANGES' | 'REJECT' | 'REVOKE' | 'BLOCK_REAPPLY';

export function useReviewBusinessBuyer() {
  const queryClient = useQueryClient();
  return useMutation<
    unknown,
    ApiError,
    {
      id: string;
      decision: BuyerDecision;
      reason?: string;
      documentNotes?: { documentId: string; note: string }[];
      maskedAadhaarChecked?: boolean;
    }
  >({
    mutationFn: ({ id, ...body }) => api.post(ADMIN_ENDPOINTS.reviewBusinessBuyer(id), body),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: buyerApplicationKeys.admin }),
  });
}
