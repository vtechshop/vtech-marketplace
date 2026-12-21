import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { ADMIN_ENDPOINTS } from '../admin/core/endpoints';
import { commerceKeys } from '../commerce/useCommerce';
import { vendorKeys } from '../vendor/useVendor';
import type { PickedFile } from '../vendor/sellerProfile';
import type { Page } from '../vendor/sellerFormat';
import type { PagerInfo } from '../../components/admin';

/**
 * ==========================================================================
 *  RETAIL REPLACEMENT REQUESTS — the data, for all three audiences
 * ==========================================================================
 *
 * The contract is docs/REPLACEMENTS_API.md. The customer asks; the seller who
 * owns the line moves it on; an administrator can do what the seller can and
 * override a decision.
 *
 * THE SERVER DECIDES EVERYTHING. Eligibility and the window come with the
 * order; the next statuses come with each request as `allowedTransitions`.
 * Nothing here works either out.
 *
 * NO WRITE IS RETRIED ON ITS OWN. A request is one per order line, ever, and a
 * status change is compare-and-set: a second send is never what was meant.
 */

export interface ReplacementHistoryEntry {
  status: string;
  at: string;
  byType: 'CUSTOMER' | 'SELLER' | 'ADMIN' | string;
  note: string | null;
  reason: string | null;
  /** Admin view only. */
  by?: string | null;
}

/** `replacementService.toView`. */
export interface Replacement {
  id: string;
  requestNumber: string;
  orderId: string;
  orderNumber: string;
  itemId: string;
  product: { id: string | null; name: string | null; sku: string | null; image: string | null };
  quantity: number;
  reason: string;
  description: string;
  /** `url` is a five-minute signed link, on the detail reads only. */
  evidence: { publicId: string; url: string | null }[];
  status: string;
  isActive: boolean;
  rejectionReason: string | null;
  deliveredAt: string | null;
  windowEndsAt: string | null;
  history: ReplacementHistoryEntry[];
  /** The statuses THIS caller may move it to now. Always empty for a customer. */
  allowedTransitions: string[];
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Admin view only. */
  buyerId?: string;
  sellerId?: string;
}

export interface UploadedEvidence {
  publicId: string;
  url: string | null;
  originalFilename?: string | null;
}

export const replacementKeys = {
  mine: ['replacements', 'mine'] as const,
  mineList: () => [...replacementKeys.mine, 'list'] as const,
  mineDetail: (id: string) => [...replacementKeys.mine, 'detail', id] as const,
  seller: [...vendorKeys.all, 'replacements'] as const,
  sellerList: (status: string) => [...replacementKeys.seller, 'list', status || 'all'] as const,
  sellerDetail: (id: string) => [...replacementKeys.seller, 'detail', id] as const,
  admin: ['admin', 'replacements'] as const,
  adminList: (params: object) => [...replacementKeys.admin, 'list', params] as const,
  adminDetail: (id: string) => [...replacementKeys.admin, 'detail', id] as const,
};

const PAGE_SIZE = 20;

async function infinitePage(path: string, page: number, status: string | undefined, signal?: AbortSignal) {
  const envelope = await api.envelope<Replacement[]>(path, {
    params: { page, limit: PAGE_SIZE, status: status || undefined },
    signal,
  });
  const items = envelope.data ?? [];
  return {
    items,
    page: envelope.meta?.pagination?.page ?? page,
    hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
    total: envelope.meta?.pagination?.total ?? items.length,
  } satisfies Page<Replacement>;
}

/* ========================================================================== *
 * Customer
 * ========================================================================== */

export function useMyReplacements() {
  return useInfiniteQuery({
    queryKey: replacementKeys.mineList(),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      infinitePage(ENDPOINTS.customer.replacements.base, pageParam, undefined, signal),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** One of the caller's own requests. Anybody else's answers 404. */
export function useMyReplacement(id: string | undefined) {
  return useQuery({
    queryKey: replacementKeys.mineDetail(id ?? ''),
    enabled: Boolean(id),
    queryFn: async ({ signal }) =>
      (await api.get<{ replacement: Replacement }>(ENDPOINTS.customer.replacements.byId(id!), { signal }))
        .replacement,
  });
}

export interface CreateReplacementInput {
  orderId: string;
  itemId: string;
  quantity: number;
  reason: string;
  description: string;
  evidence: string[];
}

export function useCreateReplacement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, ...body }: CreateReplacementInput) =>
      api.post<{ replacement: Replacement }>(ENDPOINTS.customer.orders.replacements(orderId), body),
    retry: 0,
    // The order's `replacement` block now shows this line's request. Only on
    // success: a refusal stays on the form, beside the field it is about.
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: commerceKeys.order(variables.orderId) });
      queryClient.invalidateQueries({ queryKey: replacementKeys.mine });
    },
  });
}

/** One photo per call, into the customer's own private folder. Field `photos`. */
export function useUploadReplacementPhoto() {
  return useMutation({
    mutationFn: async (file: PickedFile) => {
      const form = new FormData();
      // React Native's FormData takes a file as `{ uri, name, type }`.
      form.append('photos', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
      const result = await api.post<{ evidence: UploadedEvidence[] }>(
        ENDPOINTS.customer.replacements.evidence,
        undefined,
        { formData: form, timeout: 60_000 },
      );
      return result.evidence ?? [];
    },
    retry: 0,
  });
}

/* ========================================================================== *
 * Seller
 * ========================================================================== */

export function useSellerReplacements(status = '') {
  return useInfiniteQuery({
    queryKey: replacementKeys.sellerList(status),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => infinitePage(ENDPOINTS.vendor.replacements, pageParam, status, signal),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** One of this seller's own requests. Another seller's answers 404. */
export function useSellerReplacement(id: string | undefined) {
  return useQuery({
    queryKey: replacementKeys.sellerDetail(id ?? ''),
    enabled: Boolean(id),
    queryFn: async ({ signal }) =>
      (await api.get<{ replacement: Replacement }>(ENDPOINTS.vendor.replacementById(id!), { signal })).replacement,
  });
}

export interface StatusChangeInput {
  id: string;
  status: string;
  reason?: string;
  note?: string;
}

const statusBody = ({ status, reason, note }: StatusChangeInput) => ({
  status,
  ...(status === 'REJECTED' && reason?.trim() ? { reason: reason.trim() } : {}),
  ...(note?.trim() ? { note: note.trim() } : {}),
});

export function useSellerReplacementStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: StatusChangeInput) =>
      api.post<{ replacement: Replacement }>(ENDPOINTS.vendor.replacementStatus(input.id), statusBody(input)),
    retry: 0,
    // Changed, or refused because somebody else changed it first: read it again either way.
    onSettled: () => queryClient.invalidateQueries({ queryKey: replacementKeys.seller }),
  });
}

/* ========================================================================== *
 * Administrator
 * ========================================================================== */

export function useAdminReplacements(params: { page: number; status?: string }, enabled = true) {
  const query = { page: params.page, limit: PAGE_SIZE, ...(params.status ? { status: params.status } : {}) };
  return useQuery({
    queryKey: replacementKeys.adminList(query),
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<Replacement[]>(ADMIN_ENDPOINTS.replacements, { params: query, signal });
      return {
        items: envelope.data ?? [],
        pagination: (envelope.meta?.pagination ?? null) as PagerInfo | null,
      };
    },
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useAdminReplacement(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: replacementKeys.adminDetail(id ?? ''),
    enabled: enabled && Boolean(id),
    queryFn: async ({ signal }) =>
      (await api.get<{ replacement: Replacement }>(ADMIN_ENDPOINTS.replacementById(id!), { signal })).replacement,
  });
}

/** Every change here is an override, and the server requires a note on each. */
export function useAdminReplacementStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: StatusChangeInput) =>
      api.post<{ replacement: Replacement }>(ADMIN_ENDPOINTS.replacementStatus(input.id), statusBody(input)),
    retry: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: replacementKeys.admin }),
  });
}
