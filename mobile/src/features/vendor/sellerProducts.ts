import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { Channel, ProductMedia } from '../../api/types';
import type { PickedFile } from './sellerProfile';

/**
 * ==========================================================================
 *  THE SELLER'S CATALOGUE — `client/src/features/vendor/useVendorProducts.js`
 * ==========================================================================
 *
 * Create, edit, configure a channel, add images, submit for review. Every call
 * is a route in `server/src/modules/vendor/products/vendorProducts.routes.js`
 * and sends what the website sends.
 *
 * PRICES TRAVEL AS INTEGER PAISE. A form collects rupees and `toMinor` converts
 * once, at the input; nothing between the field and the API sees a decimal.
 *
 * CHANNEL CONFIGURATION IS ITS OWN MUTATION, mirroring the API. Bundling it
 * into the general product update would let a retail edit carry a wholesale
 * field along with it, which is the invariant the backend refuses.
 *
 * `status`, `publishedAt` and `seller` appear in no request body. A seller
 * cannot propose their own approval because there is no field to propose it in.
 */

const PATHS = {
  products: '/vendor/products',
  productById: (id: string) => `/vendor/products/${id}`,
  productChannel: (id: string, channel: Channel) => `/vendor/products/${id}/channels/${channel}`,
  productSubmit: (id: string) => `/vendor/products/${id}/submit`,
  productStatus: (id: string) => `/vendor/products/${id}/status`,
  productMedia: (id: string) => `/vendor/products/${id}/media`,
  categories: '/catalog/categories',
  /** A seller asks for a new category; an administrator approves it first. */
  requestCategory: '/vendor/categories',
  categoryRequests: '/vendor/categories/requests',
} as const;

/* ========================================================================== *
 * Shapes — `product.service.js` `toContractShape`, unscoped (the seller's own)
 * ========================================================================== */

export interface SellerB2CConfig {
  mrp: number | null;
  retailPrice: number | null;
  offerPrice: number | null;
  taxRateBasisPoints: number;
  minimumOrderQuantity: number;
  deliveryChargeMinor: number;
  returnWindowDays: number;
}

export interface SellerTier {
  minQuantity: number;
  maxQuantity: number | null;
  unitPrice: number;
}

export interface SellerB2BConfig {
  wholesalePrice: number | null;
  moq: number | null;
  tierPrices: SellerTier[];
  leadTimeDays: number | null;
  paymentTerms: string | null;
  rfqEnabled: boolean;
  negotiationEnabled: boolean;
  chatEnabled: boolean;
}

export interface SellerProduct {
  id: string;
  name: string;
  sku: string;
  brand: string | null;
  category: string | null;
  description: string | null;
  shortDescription: string | null;
  warranty: { months: number; provider: string | null; coverage: string | null } | null;
  media: ProductMedia[];
  channels: Channel[];
  b2c: SellerB2CConfig | null;
  b2b: SellerB2BConfig | null;
  status: string;
  updatedAt: string | null;
}

/**
 * Why the platform team took a listing down — `GET /vendor/products/:id`,
 * present only while it is SUSPENDED. Who did it is not sent to the seller.
 */
export interface SellerProductSuspension {
  reason: string | null;
  at: string;
}

/**
 * A product waiting for review (`reviewHold` on the product detail): still
 * being checked automatically, or waiting for an administrator, with the
 * server's plain-words reasons — the same wording the website shows.
 */
export interface SellerProductReviewHold {
  status: 'CHECKING' | 'WAITING_FOR_ADMIN';
  reasons: { code: string; label: string }[];
  checkedAt: string | null;
}

/** One thing standing between a product and review — `validateForSubmission`. */
export interface ReadinessIssue {
  field: string;
  message: string;
}

/** `Category.toPublicJSON()`. */
export interface SellerCategory {
  id: string;
  name: string;
  depth: number;
}

/** What the website's "New product" form sends. Always starts retail-only. */
export interface CreateProductInput {
  name: string;
  sku: string;
  brand?: string;
  category: string;
  description?: string;
  channels: ['B2C'];
  b2c: { mrp?: number; retailPrice?: number; offerPrice?: number };
}

/** The "Product details" form. `warranty: null` removes it. */
export interface UpdateProductPatch {
  name: string;
  brand: string;
  category: string;
  description: string;
  shortDescription: string;
  warranty: { months: number; provider: string; coverage?: string } | null;
}

export interface B2CConfigInput {
  mrp?: number;
  retailPrice?: number;
  offerPrice?: number;
  taxRateBasisPoints: number;
  minimumOrderQuantity: number;
  deliveryChargeMinor: number;
  returnWindowDays: number;
}

export interface B2BConfigInput {
  wholesalePrice?: number;
  moq: number;
  leadTimeDays?: number;
  paymentTerms?: string;
  rfqEnabled: boolean;
  chatEnabled: boolean;
  negotiationEnabled: boolean;
  tierPrices: { minQuantity: number; maxQuantity: number | null; unitPrice?: number }[];
}

/* ========================================================================== *
 * Statuses — `pages/vendor/VendorProducts.jsx`, `VendorProductEditor.jsx`
 * ========================================================================== */

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

export const PRODUCT_STATUS_TONE: Record<string, Tone> = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warning',
  APPROVED: 'brand',
  PUBLISHED: 'success',
  REJECTED: 'danger',
  SUSPENDED: 'danger',
  ARCHIVED: 'neutral',
};

export const PRODUCT_STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'DRAFT', label: 'Draft' },
  { value: 'PENDING_REVIEW', label: 'Under review' },
  { value: 'PUBLISHED', label: 'Published' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'ARCHIVED', label: 'Archived' },
];

/**
 * The two statuses a seller may NOT edit, mirroring `assertEditable` on the
 * server: an archived product is finished with, and one in the review queue
 * must be withdrawn before it changes under the reviewer.
 */
export const LOCKED_STATUSES = ['ARCHIVED', 'PENDING_REVIEW'];

/** Editing one of these returns it to DRAFT and pulls it from sale until it is approved again. */
export const LIVE_STATUSES = ['PUBLISHED', 'APPROVED'];

/**
 * Who gets "Submit for review". The state machine has no PUBLISHED →
 * PENDING_REVIEW edge: a live product reaches review by being edited, which
 * demotes it to DRAFT.
 */
export const SUBMITTABLE_STATUSES = ['DRAFT', 'REJECTED'];

/* ========================================================================== *
 * Unpublish and Delete — `client/src/features/vendor/productActions.js`
 * ========================================================================== */

/**
 * Neither is a new operation. Both are the seller status change the API
 * already has, `PATCH /vendor/products/:id/status`, and the server's product
 * state machine decides whether it is allowed:
 *
 *   Unpublish  { status: 'DRAFT' }     PUBLISHED -> DRAFT
 *   Delete     { status: 'ARCHIVED' }  -> ARCHIVED, which is final. The product
 *                                       is kept, never erased.
 *
 * The lists only decide which buttons to SHOW. They copy the server's table,
 * enforce nothing, and a refusal from the server is shown as it is. Same lists
 * and same words as the website.
 */

/** Only a product on sale can be taken off sale. */
export const UNPUBLISHABLE_STATUSES = ['PUBLISHED'];

/**
 * Every status with an edge to ARCHIVED. Not PENDING_REVIEW (withdraw it from
 * review first) and not ARCHIVED (already deleted). SUSPENDED is included:
 * archiving is final, so it can never put a suspended product back on sale.
 */
export const DELETABLE_STATUSES = ['DRAFT', 'APPROVED', 'PUBLISHED', 'REJECTED', 'SUSPENDED'];

export type ProductAction = 'unpublish' | 'delete';

interface NamedProduct {
  name: string;
  sku: string;
}

export const PRODUCT_ACTIONS: Record<
  ProductAction,
  {
    status: 'DRAFT' | 'ARCHIVED';
    title: string;
    confirmLabel: string;
    explain: (product: NamedProduct) => string;
    done: (product: NamedProduct) => string;
  }
> = {
  unpublish: {
    status: 'DRAFT',
    title: 'Unpublish this product?',
    confirmLabel: 'Unpublish',
    explain: (product) =>
      `“${product.name}” comes off sale straight away on the retail and wholesale storefronts, and anyone who already has it in their cart can no longer buy it. It moves to Draft. To sell it again, submit it for review: it goes live only once it is approved. Orders already placed, your stock and the product’s history are kept.`,
    done: (product) => `“${product.name}” is unpublished and back in Draft. Submit it for review when you want to sell it again.`,
  },
  delete: {
    status: 'ARCHIVED',
    title: 'Delete this product?',
    confirmLabel: 'Delete product',
    explain: (product) =>
      `“${product.name}” is archived: it comes off sale everywhere and can no longer be edited, submitted or put back on sale. This cannot be undone. It is not erased: it stays in your list under Archived, and the orders, invoices, payments, stock records and history that refer to it are all kept. Its SKU, ${product.sku}, stays with the archived product.`,
    done: (product) => `“${product.name}” is deleted. It is archived and kept for your records under Archived.`,
  },
};

/** Which of the two actions this product's status allows. */
export function availableProductActions(status: string): Record<ProductAction, boolean> {
  return {
    unpublish: UNPUBLISHABLE_STATUSES.includes(status),
    delete: DELETABLE_STATUSES.includes(status),
  };
}

/* ========================================================================== *
 * Money at the input — `client/src/lib/money.js` `toMinor` / `fromMinor`
 * ========================================================================== */

/** What a person typed, in rupees → integer paise. Null for empty or unreadable input. */
export function toMinor(input: string | null | undefined): number | null {
  if (input === null || input === undefined || input === '') return null;

  const cleaned = String(input).trim().replace(/,/g, '').replace(/\s/g, '');
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (!match[2] && !match[3])) return null;

  const [, sign, whole = '', fraction = ''] = match;
  if (fraction.length > 2) return null;

  const value = Number(`${whole || '0'}${fraction.padEnd(2, '0')}`);
  if (!Number.isSafeInteger(value)) return null;

  return sign === '-' ? -value : value;
}

/** Integer paise → a plain editable string: 24950 → '249.50'. */
export function fromMinor(minor: number | null | undefined): string {
  if (minor === null || minor === undefined || !Number.isInteger(minor)) return '';

  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');

  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Rupees from a form field → integer paise, or undefined when blank. */
export function moneyField(value: string): number | undefined {
  const minor = toMinor(value);
  return minor === null ? undefined : minor;
}

/* ========================================================================== *
 * Queries
 * ========================================================================== */

export const sellerProductKeys = {
  /** Also the prefix of `vendorKeys.products(...)` in useVendor.ts, so one invalidation reaches both. */
  all: ['vendor', 'products'] as const,
  list: (filters: object) => ['vendor', 'products', 'list', filters] as const,
  count: (status: string) => ['vendor', 'products', 'count', status] as const,
  recent: ['vendor', 'products', 'recent'] as const,
  detail: (id: string) => ['vendor', 'products', 'detail', id] as const,
  categories: ['categories', 'seller-form'] as const,
};

interface ProductPage {
  items: SellerProduct[];
  page: number;
  hasNextPage: boolean;
  total: number;
}

/** The seller's listings, a page of twenty at a time, newest change first. */
export function useSellerProducts(filters: { search?: string; status?: string } = {}) {
  return useInfiniteQuery({
    queryKey: sellerProductKeys.list(filters),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<ProductPage> => {
      const envelope = await api.envelope<SellerProduct[]>(PATHS.products, {
        params: { page: pageParam, limit: 20, status: filters.status, search: filters.search },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        // The server's count of ALL of them, not of this page.
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

/**
 * How many products the seller has, in one status or in all.
 *
 * The count rides on the list's own pagination total: one row fetched, the real
 * total returned. Nothing is counted on the phone.
 */
export function useSellerProductCount(status?: string, enabled = true) {
  return useQuery({
    queryKey: sellerProductKeys.count(status ?? 'ALL'),
    enabled,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<SellerProduct[]>(PATHS.products, {
        params: { page: 1, limit: 1, status },
        signal,
      });
      return envelope.meta?.pagination?.total ?? 0;
    },
    staleTime: 30_000,
  });
}

/** The four most recently changed listings, for the dashboard. */
export function useRecentSellerProducts() {
  return useQuery({
    queryKey: sellerProductKeys.recent,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<SellerProduct[]>(PATHS.products, {
        params: { page: 1, limit: 4 },
        signal,
      });
      return envelope.data ?? [];
    },
    staleTime: 30_000,
  });
}

/** One product, with what still stands between it and review. */
export function useSellerProduct(productId: string | undefined) {
  return useQuery({
    queryKey: sellerProductKeys.detail(productId ?? ''),
    enabled: Boolean(productId),
    queryFn: ({ signal }) =>
      api.get<{
        product: SellerProduct;
        readiness: ReadinessIssue[];
        suspension?: SellerProductSuspension | null;
        reviewHold?: SellerProductReviewHold | null;
      }>(
        PATHS.productById(productId!),
        { signal },
      ),
  });
}

/**
 * Categories a seller files a product under.
 *
 * Read from the PUBLIC catalogue endpoint, as on the website: a seller is not an
 * administrator, and the reference data a listing form needs is not behind an
 * admin permission. No category is ever supplied from here.
 */
export function useSellerCategories() {
  return useQuery({
    queryKey: sellerProductKeys.categories,
    queryFn: ({ signal }) =>
      api.get<{ categories: SellerCategory[] }>(PATHS.categories, { signal }),
    select: (data) => data.categories ?? [],
    staleTime: 5 * 60_000,
  });
}

/* ========================================================================== *
 * Mutations — never retried; each one invalidates the whole catalogue
 * ========================================================================== */

function useInvalidateCatalogue() {
  const queryClient = useQueryClient();

  return () => {
    void queryClient.invalidateQueries({ queryKey: sellerProductKeys.all });
    // The detail key `useVendorProduct` in useVendor.ts reads under.
    void queryClient.invalidateQueries({ queryKey: ['vendor', 'product'] });
    // A new product has a stock record, and a product's name and image show on the stock list.
    void queryClient.invalidateQueries({ queryKey: ['vendor', 'inventory'] });
  };
}

export function useCreateProduct() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: CreateProductInput) =>
      api.post<{ product: SellerProduct }>(PATHS.products, input),
    // A retried create is a second listing under a SKU the first one already took.
    retry: 0,
    onSuccess: invalidate,
  });
}

export function useUpdateProduct() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: { productId: string; patch: UpdateProductPatch }) =>
      api.patch<{ product: SellerProduct }>(PATHS.productById(input.productId), input.patch),
    retry: 0,
    onSuccess: invalidate,
  });
}

export function useConfigureChannel() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: {
      productId: string;
      channel: Channel;
      config: B2CConfigInput | B2BConfigInput;
    }) =>
      api.put<{ product: SellerProduct }>(
        PATHS.productChannel(input.productId, input.channel),
        input.config,
      ),
    retry: 0,
    onSuccess: invalidate,
  });
}

export function useRemoveChannel() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: { productId: string; channel: Channel }) =>
      api.delete<{ product: SellerProduct }>(PATHS.productChannel(input.productId, input.channel)),
    retry: 0,
    onSuccess: invalidate,
  });
}

/** Send a draft to the review queue. The server checks readiness and answers with what is missing. */
export function useSubmitProduct() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (productId: string) =>
      api.post<{ product: SellerProduct }>(PATHS.productSubmit(productId)),
    retry: 0,
    onSuccess: invalidate,
  });
}

/**
 * Take a product back out of the review queue.
 *
 * `PATCH …/status { status: 'DRAFT' }` — the seller-side transition the server
 * allows from PENDING_REVIEW, and the one the editor tells a seller to make
 * before changing a product that is under review. The state machine on the
 * server decides whether it is legal.
 */
export function useWithdrawProduct() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (productId: string) =>
      api.patch<{ product: SellerProduct }>(PATHS.productStatus(productId), { status: 'DRAFT' }),
    retry: 0,
    onSuccess: invalidate,
  });
}

/**
 * Unpublish or Delete from the product list: the same `PATCH …/status` as
 * withdrawing, with the status the action names (`PRODUCT_ACTIONS`). The
 * server decides whether it is allowed; its refusal comes back as an ApiError.
 */
export function useSetProductStatus() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: { productId: string; status: 'DRAFT' | 'ARCHIVED' }) =>
      api.patch<{ product: SellerProduct }>(PATHS.productStatus(input.productId), { status: input.status }),
    retry: 0,
    onSuccess: invalidate,
  });
}

/**
 * Add an image. Multipart, field `file` — product media is public by design.
 *
 * The server accepts JPEG, PNG, WebP, AVIF and GIF, and checks the bytes
 * against the declared type.
 */
export function useUploadProductMedia() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: { productId: string; file: PickedFile }) => {
      const form = new FormData();
      // React Native's FormData takes a file as `{ uri, name, type }`.
      form.append('file', {
        uri: input.file.uri,
        name: input.file.name,
        type: input.file.type,
      } as unknown as Blob);

      return api.post<{ product: SellerProduct }>(PATHS.productMedia(input.productId), undefined, {
        formData: form,
        // A photo over a mobile connection takes longer than a JSON request.
        timeout: 60_000,
      });
    },
    retry: 0,
    onSuccess: invalidate,
  });
}

/** Remove an image. `publicId` travels as a query parameter: it contains slashes. */
export function useDeleteProductMedia() {
  const invalidate = useInvalidateCatalogue();

  return useMutation({
    mutationFn: (input: { productId: string; publicId: string }) =>
      api.delete<{ product: SellerProduct }>(PATHS.productMedia(input.productId), {
        params: { publicId: input.publicId },
      }),
    retry: 0,
    onSuccess: invalidate,
  });
}

/* ========================================================================== *
 * Asking for a category — the website's "+ Request New Category"
 * ========================================================================== */

const categoryRequestKey = ['vendor', 'category-requests'] as const;

/**
 * Send a request for a new category. It waits, switched off, until an
 * administrator approves it, so the form's list does not change yet; a name the
 * catalogue already has is refused (409 `CATEGORY_EXISTS`) with the existing
 * one's id as the field error `existingCategoryId`.
 */
export function useRequestCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (name: string) => api.post<{ category: SellerCategory }>(PATHS.requestCategory, { name }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: categoryRequestKey });
    },
  });
}

/** The seller's own requests still waiting for approval. */
export function useCategoryRequests(enabled = true) {
  return useQuery({
    queryKey: categoryRequestKey,
    queryFn: ({ signal }) => api.get<{ categories: SellerCategory[] }>(PATHS.categoryRequests, { signal }),
    select: (data) => data.categories ?? [],
    enabled,
  });
}
