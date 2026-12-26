import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthProvider';
import type { Channel } from '../../api/types';

/**
 * ==========================================================================
 *  THE SELLER'S OWN ACCOUNT — `client/src/features/vendor/useVendor.js`
 * ==========================================================================
 *
 * Registration, onboarding, verification documents and the dashboard. The same
 * routes the website calls (`server/src/modules/vendor/vendor.routes.js`), with
 * the same bodies; nothing here is a mobile-only endpoint.
 *
 * `useMySeller` is the one every seller screen keys off. It answers three
 * things at once — is this account a seller, what is its status, and what is it
 * being asked to do — and it is enabled for ANY signed-in account, because
 * "isSeller: false" is exactly what the apply-to-sell form needs to know.
 *
 * WHAT A SELLER CAN NEVER SEND: `status`, `approvedAt`, `statusReason`. Those
 * are an administrator's decisions and appear in no request below.
 */

/* ========================================================================== *
 * Paths — relative to `/api/v1`
 * ========================================================================== */

const PATHS = {
  me: '/vendor/me',
  register: '/vendor/register',
  channels: '/vendor/channels',
  documents: '/vendor/documents',
  documentById: (documentId: string) => `/vendor/documents/${documentId}`,
  documentLink: (documentId: string) => `/vendor/documents/${documentId}/link`,
  submitVerification: '/vendor/verification/submit',
  dashboard: '/vendor/dashboard',
  unreadCount: '/vendor/notifications/unread-count',
  rfqSummary: '/vendor/b2b/rfqs/summary',
} as const;

/* ========================================================================== *
 * Shapes — what the server sends
 * ========================================================================== */

export type SellerStatus =
  | 'PENDING'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'CHANGES_REQUIRED'
  | 'SUSPENDED';

/** `seller.service.js` `toOwnerProfile`. */
export interface SellerProfile {
  id: string;
  businessName: string;
  slug: string | null;
  sellerType: string;
  businessType: string | null;
  about: string | null;
  contactPerson: string | null;
  businessEmail: string | null;
  businessPhone: string | null;
  gstNumber: string | null;
  businessRegistrationNumber: string | null;
  address: {
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    country?: string | null;
    pincode?: string | null;
  } | null;
  sellingChannels: Channel[];
  status: SellerStatus;
  statusReason: string | null;
  approvedAt: string | null;
  suspendedAt: string | null;
  /** APPROVED. Every live-business endpoint refuses anything else. */
  canSell: boolean;
  createdAt: string | null;
}

/** `SellerDocument.toSellerJSON()`. Carries no URL — see `useDocumentLink`. */
export interface SellerDocument {
  id: string;
  type: string;
  label: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
  reviewNote: string | null;
  originalFilename: string | null;
  format: string | null;
  bytes: number | null;
  uploadedAt: string;
}

/** `SellerVerification.toJSONSafe()` — one round of review. */
export interface SellerVerification {
  id: string;
  round: number;
  decision: string;
  submittedAt: string;
  reviewedAt: string | null;
  reviewNote: string | null;
  changesRequested: string[];
  documentCount: number;
}

/** `GET /vendor/me`. A non-seller gets `{ seller: null, isSeller: false }`. */
export interface MySeller {
  isSeller: boolean;
  seller: SellerProfile | null;
  verifications?: SellerVerification[];
  documents?: SellerDocument[];
}

/** `GET /vendor/dashboard` — APPROVED sellers only. */
export interface SellerDashboard {
  seller: SellerProfile;
  onboarding: {
    profileComplete: boolean;
    channelsChosen: boolean;
    documentsUploaded: boolean;
    verified: boolean;
  };
  actionRequired: { key: string; label: string; href: string }[];
}

/** The body of `POST /vendor/register`, as the website's form builds it. */
export interface RegisterSellerInput {
  businessName: string;
  sellerType: string;
  contactPerson: string;
  businessEmail: string;
  businessPhone: string;
  gstNumber?: string;
  address: { line1: string; city: string; state: string; pincode: string };
}

/** A file chosen on the phone, in the shape React Native's FormData takes. */
export interface PickedFile {
  uri: string;
  name: string;
  type: string;
  /** Bytes, when the picker reported it. */
  size?: number;
}

/* ========================================================================== *
 * Words — `constants/seller.js` and `pages/vendor/VendorOnboarding.jsx`
 * ========================================================================== */

/** Mirror of `SELLER_TYPES` in `server/src/models/SellerProfile.js`. */
export const SELLER_TYPES = [
  { value: 'MANUFACTURER', label: 'Manufacturer' },
  { value: 'SUPPLIER', label: 'Supplier' },
  { value: 'WHOLESALER', label: 'Wholesaler' },
  { value: 'DISTRIBUTOR', label: 'Distributor' },
  { value: 'RETAILER', label: 'Retailer' },
  { value: 'BRAND', label: 'Brand' },
  { value: 'BUSINESS_SELLER', label: 'Business seller' },
  { value: 'OTHER', label: 'Other' },
];

export const DEFAULT_SELLER_TYPE = 'RETAILER';

/** Mirror of `DOCUMENT_TYPES` in `server/src/models/SellerDocument.js`. */
export const DOCUMENT_TYPES = [
  { value: 'GST_CERTIFICATE', label: 'GST certificate' },
  { value: 'PAN_CARD', label: 'PAN card' },
  { value: 'BUSINESS_REGISTRATION', label: 'Business registration' },
  { value: 'BANK_PROOF', label: 'Bank proof' },
  { value: 'ADDRESS_PROOF', label: 'Address proof' },
  { value: 'IDENTITY_PROOF', label: 'Identity proof' },
  { value: 'CERTIFICATION', label: 'Certification' },
  { value: 'OTHER', label: 'Other' },
];

export const CHANNEL_LABEL: Record<string, string> = { B2C: 'Retail', B2B: 'Wholesale' };

export const CHANNEL_OPTIONS: { value: Channel[]; label: string; hint: string }[] = [
  { value: ['B2C'], label: 'Retail only', hint: 'Storefront buyers, single units' },
  { value: ['B2B'], label: 'Wholesale only', hint: 'Business buyers, quotations' },
  { value: ['B2C', 'B2B'], label: 'Both', hint: 'Retail and wholesale together' },
];

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

/** The seller's standing, in the website's colours. */
export const SELLER_STATUS_TONE: Record<string, Tone> = {
  PENDING: 'warning',
  UNDER_REVIEW: 'brand',
  APPROVED: 'success',
  REJECTED: 'danger',
  CHANGES_REQUIRED: 'warning',
  SUSPENDED: 'danger',
};

/** "Under review", "Changes required" — the website's sentence case. */
export function statusText(status: string | null | undefined): string {
  return String(status ?? '')
    .toLowerCase()
    .split('_')
    .map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ');
}

/** "Approved seller" for APPROVED; otherwise the state's own name. */
export function sellerStatusLabel(status: string | null | undefined): string {
  if (status === 'APPROVED') return 'Approved seller';
  if (!status) return 'Status unavailable';
  return statusText(status);
}

/* ========================================================================== *
 * Errors
 * ========================================================================== */

/**
 * The server's field errors, keyed by field with the `body.` prefix removed —
 * `ApiRequestError.fieldErrors` on the website.
 */
export function fieldErrorMap(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(
    error.fieldErrors.map((entry) => [entry.field.replace(/^body\./, ''), entry.message]),
  );
}

/* ========================================================================== *
 * What this account may open
 * ========================================================================== */

/** `client/src/constants/roles.js` `PERMISSIONS` — the ones the seller wing is gated on. */
export const SELLER_PERMISSIONS = {
  CATALOG_MANAGE: 'catalog:manage',
  INVENTORY_READ: 'inventory:read',
  INVENTORY_MANAGE: 'inventory:manage',
  B2B_RFQ_READ: 'b2b:rfq:read',
  B2B_ORDER_MANAGE: 'b2b:order:manage',
  SETTLEMENT_READ_OWN: 'settlement:read:own',
  SPONSORSHIP_MANAGE: 'sponsorship:manage',
  /** Retail replacement requests on the seller's own lines. */
  RETURN_MANAGE: 'return:manage',
  /** SaaS S3. The seller's own store settings. */
  STORE_MANAGE: 'store:manage',
  /** SaaS S4a. Open the store to shoppers, or pause it. */
  STORE_PUBLISH: 'store:publish',
} as const;

export interface SellerAccess {
  catalog: boolean;
  inventory: boolean;
  orders: boolean;
  quotations: boolean;
  payments: boolean;
  ads: boolean;
  /** The replacement desk: an approved seller with `return:manage`. */
  replacements: boolean;
  /** SaaS S3. Store settings; shown only while the platform's `stores` switch is on. */
  store: boolean;
}

/**
 * Which parts of the seller wing to OFFER, each named for the gate the server
 * applies — the same table as `OnboardingStatus` on the website.
 *
 * This decides what is drawn and which queries are mounted, so an account never
 * issues a request that can only come back 403. It is not a security control:
 * every endpoint behind these screens checks the seller's status and its own
 * permission again.
 */
export function useSellerAccess(seller: SellerProfile | null | undefined): SellerAccess {
  const { user } = useAuth();
  const held = user?.permissions ?? [];
  const has = (...wanted: string[]) => wanted.every((permission) => held.includes(permission));
  const canSell = Boolean(seller?.canSell);

  return {
    catalog: canSell && has(SELLER_PERMISSIONS.CATALOG_MANAGE),
    inventory: canSell && has(SELLER_PERMISSIONS.INVENTORY_READ),
    // The order list endpoint asks for `b2b:order:manage`; the wing for `b2b:rfq:read`.
    orders: canSell && has(SELLER_PERMISSIONS.B2B_RFQ_READ, SELLER_PERMISSIONS.B2B_ORDER_MANAGE),
    quotations: canSell && has(SELLER_PERMISSIONS.B2B_RFQ_READ),
    payments: canSell && has(SELLER_PERMISSIONS.SETTLEMENT_READ_OWN),
    ads: canSell && has(SELLER_PERMISSIONS.SPONSORSHIP_MANAGE),
    replacements: canSell && has(SELLER_PERMISSIONS.RETURN_MANAGE),
    store: canSell && has(SELLER_PERMISSIONS.STORE_MANAGE),
  };
}

/* ========================================================================== *
 * Queries
 * ========================================================================== */

export const sellerKeys = {
  me: ['vendor', 'me'] as const,
  dashboard: ['vendor', 'seller-dashboard'] as const,
  unread: ['vendor', 'notifications', 'unread'] as const,
  rfqSummary: ['vendor', 'rfqs', 'summary'] as const,
};

/**
 * `enabled` lets a screen that is not the seller wing (the Profile) ask only
 * when the account can hold a seller profile at all. Default: whenever signed in.
 */
export function useMySeller(enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: sellerKeys.me,
    enabled: isAuthenticated && enabled,
    queryFn: ({ signal }) => api.get<MySeller>(PATHS.me, { signal }),
    staleTime: 30_000,
  });
}

/**
 * Setup progress and what the seller must do next.
 *
 * The server refuses this to a seller who is not APPROVED, so it is mounted
 * only for one who is, and never retried: a 403 here is an answer.
 */
export function useSellerDashboard(enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: sellerKeys.dashboard,
    enabled: isAuthenticated && enabled,
    queryFn: ({ signal }) => api.get<SellerDashboard>(PATHS.dashboard, { signal }),
    retry: false,
  });
}

/** The seller inbox's unread count — the figure the website's bell shows a seller. */
export function useSellerUnreadCount(enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: sellerKeys.unread,
    enabled: isAuthenticated && enabled,
    queryFn: ({ signal }) => api.get<{ count: number }>(PATHS.unreadCount, { signal }),
    select: (data) => data.count ?? 0,
    retry: false,
  });
}

/** How many quotation requests are waiting on this supplier (`counts.action`). */
export function useSellerRfqSummary(enabled = true) {
  const { isAuthenticated } = useAuth();

  return useQuery({
    queryKey: sellerKeys.rfqSummary,
    enabled: isAuthenticated && enabled,
    queryFn: ({ signal }) =>
      api.get<{ counts: Record<string, number> }>(PATHS.rfqSummary, { signal }),
    select: (data) => data.counts ?? {},
    retry: false,
  });
}

/* ========================================================================== *
 * Mutations
 * ========================================================================== */

/** Status, channels and documents all feed the same onboarding view. */
function useInvalidateSeller() {
  const queryClient = useQueryClient();

  return () => {
    void queryClient.invalidateQueries({ queryKey: sellerKeys.me });
    void queryClient.invalidateQueries({ queryKey: sellerKeys.dashboard });
    // `useSellerProfile` in useVendor.ts reads the same record under its own key.
    void queryClient.invalidateQueries({ queryKey: ['vendor', 'profile'] });
  };
}

/**
 * Apply to sell.
 *
 * Registering grants VENDOR on the server, so the signed-in user held by the
 * app is stale the moment this succeeds and is re-read. A failed re-read is
 * swallowed on purpose: the registration itself SUCCEEDED, and reporting it as
 * failed would invite a second attempt that the server refuses with 409.
 */
export function useRegisterSeller() {
  const invalidate = useInvalidateSeller();
  const { refreshProfile } = useAuth();

  return useMutation({
    mutationFn: (input: RegisterSellerInput) =>
      api.post<{ seller: SellerProfile }>(PATHS.register, input),
    retry: 0,
    onSuccess: async () => {
      invalidate();
      await refreshProfile().catch(() => null);
    },
  });
}

export function useSetChannels() {
  const invalidate = useInvalidateSeller();

  return useMutation({
    mutationFn: (sellingChannels: Channel[]) =>
      api.put<{ seller: SellerProfile }>(PATHS.channels, { sellingChannels }),
    retry: 0,
    onSuccess: invalidate,
  });
}

/**
 * Submit the application for review. The seller accepts the Seller Terms with
 * it: the server refuses a submission without `acceptSellerTerms: true`, and
 * records the version accepted.
 */
export function useSubmitVerification() {
  const invalidate = useInvalidateSeller();

  return useMutation({
    mutationFn: () =>
      api.post<{ seller: SellerProfile }>(PATHS.submitVerification, { acceptSellerTerms: true }),
    retry: 0,
    onSuccess: invalidate,
  });
}

export function useDeleteDocument() {
  const invalidate = useInvalidateSeller();

  return useMutation({
    mutationFn: (documentId: string) => api.delete<{ id: string }>(PATHS.documentById(documentId)),
    retry: 0,
    onSuccess: invalidate,
  });
}

/**
 * Upload a verification document.
 *
 * Multipart: `file` and `type`, as the website sends them. The response carries
 * no URL by design — the file lives in private storage and is opened through a
 * short-lived signed link minted on demand. The server checks the declared type
 * AND the bytes, and refuses anything but a PDF or a JPEG, PNG, WebP, AVIF or
 * GIF image.
 */
export function useUploadDocument() {
  const invalidate = useInvalidateSeller();

  return useMutation({
    mutationFn: (input: { file: PickedFile; type: string }) => {
      const form = new FormData();
      // React Native's FormData takes a file as `{ uri, name, type }`.
      form.append('file', {
        uri: input.file.uri,
        name: input.file.name,
        type: input.file.type,
      } as unknown as Blob);
      form.append('type', input.type);

      return api.post<{ document: SellerDocument }>(PATHS.documents, undefined, {
        formData: form,
        // A photo over a mobile connection takes longer than a JSON request.
        timeout: 60_000,
      });
    },
    retry: 0,
    onSuccess: invalidate,
  });
}

/** Mint a temporary link to one document. Never stored; valid for five minutes. */
export function useDocumentLink() {
  return useMutation({
    mutationFn: (documentId: string) =>
      api.get<{ url: string; expiresInSeconds: number }>(PATHS.documentLink(documentId)),
    retry: 0,
  });
}
