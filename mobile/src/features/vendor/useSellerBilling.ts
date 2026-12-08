import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { ADMIN_ENDPOINTS } from '../admin/core/endpoints';
import type { PickedFile } from './sellerProfile';

/**
 * A seller's Billing & Invoice Details — the website's `useSellerBilling`,
 * against the same endpoints.
 *
 * GSTIN and PAN come back under `registration` and are read-only: they change
 * only through the business details and their verification, never here.
 */

export interface BillingAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  pincode: string | null;
}

export interface SellerBilling {
  billingDetails: {
    legalBusinessName: string | null;
    address: BillingAddress | null;
    invoiceEmail: string | null;
    invoicePhone: string | null;
    authorizedSignatoryName: string | null;
    logo: { url: string | null; width: number | null; height: number | null } | null;
    /** Private: only ever a link that works for a few minutes. */
    signature: { present: true; previewUrl: string | null; previewExpiresInSeconds: number } | null;
    updatedAt: string | null;
  } | null;
  complete: boolean;
  registration: { businessName: string; gstNumber: string | null; panNumber: string | null; status: string };
}

export interface BillingInput {
  legalBusinessName: string;
  address: { line1: string; line2: string; city: string; state: string; pincode: string; country: string };
  invoiceEmail: string;
  invoicePhone: string;
  authorizedSignatoryName: string;
}

export type BillingImageKind = 'logo' | 'signature';

/** PNG/JPEG only, as the server and the invoice PDF require; each with its own limit. */
export const BILLING_IMAGE_RULES: Record<BillingImageKind, { label: string; maxBytes: number; limitLabel: string }> = {
  logo: { label: 'Logo', maxBytes: 2 * 1024 * 1024, limitLabel: '2 MB' },
  signature: { label: 'Signature', maxBytes: 1 * 1024 * 1024, limitLabel: '1 MB' },
};
export const BILLING_IMAGE_TYPES = ['image/png', 'image/jpeg'] as const;

export const sellerBillingKeys = {
  mine: ['vendor', 'billing'] as const,
  admin: (sellerId: string) => ['admin', 'sellers', sellerId, 'billing'] as const,
};

export function useSellerBilling() {
  return useQuery({
    queryKey: sellerBillingKeys.mine,
    queryFn: ({ signal }) => api.get<SellerBilling>(ENDPOINTS.vendor.billing, { signal }),
    staleTime: 0,
  });
}

function useBillingWrite<TInput>(mutationFn: (input: TInput) => Promise<SellerBilling>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // Never re-sent on its own: an upload the server did store would be stored twice.
    retry: 0,
    onSuccess: (billing) => queryClient.setQueryData(sellerBillingKeys.mine, billing),
  });
}

export function useSaveBilling() {
  return useBillingWrite((input: BillingInput) => api.put<SellerBilling>(ENDPOINTS.vendor.billing, input));
}

const IMAGE_PATHS: Record<BillingImageKind, string> = {
  logo: ENDPOINTS.vendor.billingLogo,
  signature: ENDPOINTS.vendor.billingSignature,
};

export function useReplaceBillingImage() {
  return useBillingWrite(({ kind, file }: { kind: BillingImageKind; file: PickedFile }) => {
    const form = new FormData();
    // React Native's FormData takes a file as `{ uri, name, type }`.
    form.append('file', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
    return api.put<SellerBilling>(IMAGE_PATHS[kind], undefined, { formData: form, timeout: 60_000 });
  });
}

export function useRemoveBillingImage() {
  return useBillingWrite((kind: BillingImageKind) => api.delete<SellerBilling>(IMAGE_PATHS[kind]));
}

/** Admin, read-only: no admin route can change these. */
export function useAdminSellerBilling(sellerId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: sellerBillingKeys.admin(sellerId ?? ''),
    queryFn: ({ signal }) => api.get<SellerBilling>(ADMIN_ENDPOINTS.sellerBilling(sellerId as string), { signal }),
    enabled: Boolean(sellerId) && enabled,
    staleTime: 0,
  });
}
