import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api, ApiError, type ApiEnvelope } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import { commerceKeys } from '../commerce/useCommerce';
import type {
  AcceptResult,
  B2BOrder,
  B2BOrderDetail,
  Conversation,
  Dispute,
  FlatCategory,
  Message,
  Pagination,
  Quotation,
  QuotationComparison,
  QuotationVersion,
  Rfq,
  RfqDetail,
  RfqRow,
  RfqSummary,
  WholesaleProduct,
} from './types';

/**
 * ==========================================================================
 *  B2B BUYER QUERIES
 * ==========================================================================
 *
 * Procurement, end to end: the wholesale catalogue, RFQ, quotation,
 * negotiation, order, dispute — the phone's `features/b2b/useB2B.js` and
 * `useFulfillment.js`, calling the same `/customer/b2b` routes.
 *
 * ---------------------------------------------------------------------------
 * THE NEGOTIATION IS THE SERVER'S
 * ---------------------------------------------------------------------------
 * A quotation has VERSIONS, and which one is current, whether it may still be
 * accepted, and whether a counter is allowed are all decisions the server
 * makes. This layer fetches the chain and posts an intent.
 *
 * It matters more here than anywhere else in the app: an accepted quotation
 * becomes an order at a negotiated price, and a client that decided "this
 * version looks acceptable" could accept a superseded one. The server refuses
 * that; the app does not test the refusal in production.
 *
 * NOTHING HERE COMPUTES MONEY. Prices are sent as integer paise and every
 * total arrives already computed.
 *
 * MUTATIONS DO NOT RETRY. `retry: 0` on everything that changes state, and —
 * as on the website — everything wholesale is read again afterwards: a request,
 * its row in the list and the counts on the chips all move together.
 *
 * PRIVACY: every read is scoped by the authenticated buyer on the server, and
 * another buyer's RFQ answers 404 rather than 403 — the platform's rule since
 * Phase A. Nothing here needs to enforce it, which is the point.
 */

/**
 * Paths the shared endpoint map does not carry yet. Read from
 * `server/src/modules/customer/b2b/buyerB2B.routes.js`, relative to `/api/v1`.
 */
const B2B = {
  register: '/customer/b2b/register',
  products: '/customer/b2b/products',
  productById: (productId: string) => `/customer/b2b/products/${productId}`,
  rfqSummary: '/customer/b2b/rfqs/summary',
} as const;

export const b2bKeys = {
  all: ['b2b'] as const,
  products: (params: object) => [...b2bKeys.all, 'products', params] as const,
  product: (id: string) => [...b2bKeys.all, 'product', id] as const,
  categories: () => [...b2bKeys.all, 'categories'] as const,
  rfqs: (params: object) => [...b2bKeys.all, 'rfqs', params] as const,
  rfqPage: (params: object) => [...b2bKeys.all, 'rfqs', 'page', params] as const,
  summary: () => [...b2bKeys.all, 'summary'] as const,
  rfq: (id: string) => [...b2bKeys.all, 'rfq', id] as const,
  quotations: (status?: string) => [...b2bKeys.all, 'quotations', status ?? 'all'] as const,
  quotation: (id: string) => [...b2bKeys.all, 'quotation', id] as const,
  compare: (rfqId: string) => [...b2bKeys.all, 'compare', rfqId] as const,
  orders: (status?: string) => [...b2bKeys.all, 'orders', status ?? 'all'] as const,
  order: (id: string) => [...b2bKeys.all, 'order', id] as const,
  conversations: () => [...b2bKeys.all, 'conversations'] as const,
  messages: (id: string) => [...b2bKeys.all, 'messages', id] as const,
  disputes: () => [...b2bKeys.all, 'disputes'] as const,
  dispute: (id: string) => [...b2bKeys.all, 'dispute', id] as const,
};

/** One page of a server-paginated list, with the server's own count of all of them. */
interface Page<T> {
  items: T[];
  page: number;
  hasNextPage: boolean;
  total: number;
}

function toPage<T>(envelope: ApiEnvelope<T[]>, requested: number): Page<T> {
  const items = envelope.data ?? [];
  return {
    items,
    page: envelope.meta?.pagination?.page ?? requested,
    hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
    // The server's count of ALL of them, not of this page.
    total: envelope.meta?.pagination?.total ?? items.length,
  };
}

/** Every wholesale mutation: never retried, and everything wholesale is read again. */
function useB2BMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation<TResult, ApiError, TInput>({
    mutationFn,
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/* ========================================================================== *
 * Becoming a business buyer
 * ========================================================================== */

/**
 * Become a business buyer, on the account already signed in.
 *
 * NOTHING IS SENT. The server adds the role to whoever the session belongs to;
 * there is no user, role or permission for this to name, so it names none.
 *
 * The signed-in user held by the app is stale the moment this succeeds, so it
 * is re-read from the server — never edited here. A failed re-read is caught,
 * and only here: the upgrade itself SUCCEEDED, and reporting it as failed would
 * be untrue. The mutation resolves with `refreshed: false` so the screen can
 * say that signing in again will show it.
 */
export function useBecomeBusinessBuyer() {
  const queryClient = useQueryClient();
  const { refreshProfile } = useAuth();

  return useMutation<{ changed: boolean; refreshed: boolean }, ApiError, void>({
    mutationFn: async () => {
      const result = await api.post<{ changed: boolean }>(B2B.register);
      const refreshed = await refreshProfile().then(
        () => true,
        () => false,
      );
      return { changed: result.changed, refreshed };
    },
    retry: 0,
    // Everything wholesale was fetched — or refused — as a browse-only account.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/* ========================================================================== *
 * Wholesale catalogue
 * ========================================================================== */

export interface WholesaleProductParams {
  q?: string;
  category?: string;
  seller?: string;
  /** Only listings open to quote requests — the RFQ product picker. */
  rfqEnabled?: boolean;
  page?: number;
  limit?: number;
}

/**
 * The wholesale catalogue.
 *
 * B2B-visible listings only — offered wholesale, published, from a seller still
 * allowed to sell — and the server withholds the retail configuration.
 * Discovery and the RFQ product picker both read this one query. An empty `q`
 * is refused by the server, not ignored; the client drops empty params.
 */
export function useWholesaleProducts(params: WholesaleProductParams = {}, enabled = true) {
  const query = {
    q: params.q?.trim() || undefined,
    category: params.category || undefined,
    seller: params.seller || undefined,
    rfqEnabled: params.rfqEnabled ? 'true' : undefined,
    page: params.page ?? 1,
    limit: params.limit ?? 24,
  };

  return useQuery({
    queryKey: b2bKeys.products(query),
    enabled,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<WholesaleProduct[]>(B2B.products, { params: query, signal });
      return {
        items: envelope.data ?? [],
        pagination: (envelope.meta?.pagination ?? null) as Pagination | null,
      };
    },
    // The page already on screen stays while the next one loads.
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/**
 * One wholesale listing. A 404 is an answer, not a blip — a B2C-only,
 * unpublished or withdrawn listing looks exactly like a missing one — so it is
 * not retried.
 */
export function useWholesaleProduct(productId: string | null | undefined) {
  return useQuery<WholesaleProduct, ApiError>({
    queryKey: b2bKeys.product(productId ?? ''),
    enabled: Boolean(productId),
    queryFn: async ({ signal }) =>
      (await api.get<{ product: WholesaleProduct }>(B2B.productById(productId!), { signal })).product,
    retry: (failureCount, error) => error?.status !== 404 && failureCount < 2,
    staleTime: 60_000,
  });
}

/** The flat category list — names and parents, for grouping wholesale listings. */
export function useWholesaleCategories() {
  return useQuery({
    queryKey: b2bKeys.categories(),
    queryFn: async ({ signal }) =>
      (await api.get<{ categories: FlatCategory[] }>(ENDPOINTS.catalog.categories, { signal })).categories,
    staleTime: 10 * 60_000,
  });
}

/* ========================================================================== *
 * RFQ
 * ========================================================================== */

/**
 * The buyer's requests, a page at a time, each carrying where it stands and
 * whether it is waiting on this buyer. `view` is the server's filter.
 */
export function useRfqs({ view, limit = 20 }: { view?: string; limit?: number } = {}, enabled = true) {
  const filter = view && view !== 'all' ? view : undefined;

  return useInfiniteQuery({
    queryKey: b2bKeys.rfqs({ view: filter ?? 'all', limit }),
    enabled,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      toPage(
        await api.envelope<RfqRow[]>(ENDPOINTS.customer.b2b.rfqs, {
          params: { page: pageParam, limit, view: filter },
          signal,
        }),
        pageParam,
      ),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

/**
 * One fixed page of requests — the wholesale home's latest three, and the
 * fifty the Compare list looks through.
 *
 * `enabled` exists because the wholesale home is open to every signed-in
 * account while this endpoint requires `b2b:quote:request`. A browse-only
 * visitor must not fire it: the answer would be a 403 they can do nothing about.
 */
export function useRfqPage(limit: number, enabled = true) {
  return useQuery({
    queryKey: b2bKeys.rfqPage({ limit }),
    enabled,
    queryFn: async ({ signal }) => {
      const envelope = await api.envelope<RfqRow[]>(ENDPOINTS.customer.b2b.rfqs, {
        params: { page: 1, limit },
        signal,
      });
      return {
        items: envelope.data ?? [],
        pagination: (envelope.meta?.pagination ?? null) as Pagination | null,
      };
    },
    staleTime: 30_000,
  });
}

/**
 * How many requests sit in each filter — the chips' counts.
 *
 * Counted by the server over the same rows the filtered list shows, never here.
 * Refreshed every couple of minutes, like the website's, so a count does not go
 * stale on an open screen.
 */
export function useRfqSummary(enabled = true) {
  return useQuery({
    queryKey: b2bKeys.summary(),
    enabled,
    queryFn: async ({ signal }) =>
      (await api.get<{ counts: RfqSummary }>(B2B.rfqSummary, { signal })).counts,
    refetchInterval: 120_000,
    placeholderData: keepPreviousData,
  });
}

export function useRfq(rfqId: string | undefined) {
  return useQuery<RfqDetail, ApiError>({
    queryKey: b2bKeys.rfq(rfqId ?? ''),
    enabled: Boolean(rfqId),
    // `buyerB2B.controller.js` `getRfq`. The quotations are inside `thread`.
    queryFn: ({ signal }) => api.get<RfqDetail>(ENDPOINTS.customer.b2b.rfqById(rfqId!), { signal }),
  });
}

/** `createRfqSchema`. The supplier is never named: the server derives it from the products. */
export interface CreateRfqInput {
  lines: { productId: string; quantity: number; targetUnitPrice?: number; notes?: string }[];
  requirements?: string;
  /** Required on a new request: city, a state from the list, the PIN code; country defaults to India. */
  delivery: { city: string; state: string; pincode: string; country?: string };
  submit: boolean;
}

export function useCreateRfq() {
  // A retried RFQ is a second request to the same supplier for the same goods.
  return useB2BMutation((input: CreateRfqInput) =>
    api.post<{ rfq: Rfq }>(ENDPOINTS.customer.b2b.rfqs, input),
  );
}

export function useSubmitRfq() {
  return useB2BMutation((rfqId: string) =>
    api.post<{ rfq: Rfq }>(ENDPOINTS.customer.b2b.submitRfq(rfqId), {}),
  );
}

export function useWithdrawRfq() {
  return useB2BMutation((input: { rfqId: string; reason?: string }) =>
    // An object even with no reason: the route validates the body as one.
    api.post<{ rfq: Rfq }>(ENDPOINTS.customer.b2b.withdrawRfq(input.rfqId), { reason: input.reason }),
  );
}

export function useAnswerClarification() {
  return useB2BMutation((input: { rfqId: string; clarificationId: string; answer: string }) =>
    api.post<{ rfq: Rfq }>(ENDPOINTS.customer.b2b.answerClarification(input.rfqId), {
      clarificationId: input.clarificationId,
      answer: input.answer,
    }),
  );
}

/* ========================================================================== *
 * Quotations and negotiation
 * ========================================================================== */

export function useQuotations(status?: string) {
  return useInfiniteQuery({
    queryKey: b2bKeys.quotations(status),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      toPage(
        await api.envelope<Quotation[]>(ENDPOINTS.customer.b2b.quotations, {
          params: { page: pageParam, limit: 20, status },
          signal,
        }),
        pageParam,
      ),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

/**
 * One quotation, with its rounds — `buyerB2B.controller.js` `getQuotation`.
 *
 * Read for its `rfqId`: a quotation is one part of a request's negotiation, and
 * the request screen shows all of it.
 */
export function useQuotation(quotationId: string | undefined) {
  return useQuery<
    { quotation: Quotation; versions: QuotationVersion[]; conversationId: string | null },
    ApiError
  >({
    queryKey: b2bKeys.quotation(quotationId ?? ''),
    enabled: Boolean(quotationId),
    queryFn: ({ signal }) => api.get(ENDPOINTS.customer.b2b.quotationById(quotationId!), { signal }),
    staleTime: 10_000,
  });
}

/** Every quotation against one RFQ, with current terms resolved, side by side. */
export function useCompareQuotations(rfqId: string | undefined) {
  return useQuery<QuotationComparison, ApiError>({
    queryKey: b2bKeys.compare(rfqId ?? ''),
    enabled: Boolean(rfqId),
    queryFn: ({ signal }) => api.get(ENDPOINTS.customer.b2b.compareQuotations(rfqId!), { signal }),
  });
}

/**
 * Accept a quotation. This CREATES AN ORDER at the quoted price.
 *
 * It carries an address id and nothing else — not a price, not a quantity, not
 * a version number: the terms accepted are whatever is current on the server.
 *
 * NEVER RETRIED, and the caller disables its button on the first tap. The
 * server reports `alreadyAccepted` rather than erroring on a repeat, and the
 * screen says so.
 */
export function useAcceptQuotation() {
  const queryClient = useQueryClient();

  return useMutation<AcceptResult, ApiError, { quotationId: string; shippingAddressId: string }>({
    mutationFn: (input) =>
      api.post<AcceptResult>(ENDPOINTS.customer.b2b.acceptQuotation(input.quotationId), {
        shippingAddressId: input.shippingAddressId,
      }),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.all });
      // The new order is in the shopper's order history too.
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/** `counterQuotationSchema`. Prices in paise; totals and tax are the server's. */
export interface CounterInput {
  quotationId: string;
  lines: { productId: string; rfqLine?: string; quantity: number; unitPrice: number }[];
  message?: string;
}

export function useCounterQuotation() {
  return useB2BMutation(({ quotationId, ...payload }: CounterInput) =>
    api.post<{ quotation: Quotation }>(ENDPOINTS.customer.b2b.counterQuotation(quotationId), payload),
  );
}

export function useRejectQuotation() {
  return useB2BMutation((input: { quotationId: string; reason?: string }) =>
    api.post<{ quotation: Quotation }>(ENDPOINTS.customer.b2b.rejectQuotation(input.quotationId), {
      reason: input.reason,
    }),
  );
}

/* ========================================================================== *
 * Orders
 * ========================================================================== */

export function useB2BOrders(status?: string) {
  return useInfiniteQuery({
    queryKey: b2bKeys.orders(status),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      toPage(
        await api.envelope<B2BOrder[]>(ENDPOINTS.customer.b2b.orders, {
          params: { page: pageParam, limit: 20, status: status || undefined },
          signal,
        }),
        pageParam,
      ),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** Nothing further changes on its own once an order is here. */
const SETTLED_ORDER = ['DELIVERED', 'COMPLETED', 'CANCELLED', 'REFUNDED', 'DISPUTED'];

/**
 * One order with its consignments and the actions currently open.
 *
 * Read again every fifteen seconds while the order is still moving — the
 * website's rule: a buyer watching for a dispatch wants the page to catch up
 * without pulling. It stops once the order reaches a state nothing else will
 * change on its own.
 */
export function useB2BOrder(orderId: string | undefined) {
  return useQuery<B2BOrderDetail, ApiError>({
    queryKey: b2bKeys.order(orderId ?? ''),
    enabled: Boolean(orderId),
    // `buyerOrders.controller.js` `getOrder`. All four flags are the server's.
    queryFn: ({ signal }) => api.get<B2BOrderDetail>(ENDPOINTS.customer.b2b.orderById(orderId!), { signal }),
    refetchInterval: (query) =>
      SETTLED_ORDER.includes(query.state.data?.order?.status ?? '') || query.state.error ? false : 15_000,
    staleTime: 10_000,
  });
}

/** After anything that changes an order: wholesale is re-read, and so is the order history. */
function useOrderMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation<TResult, ApiError, TInput>({
    mutationFn,
    // Cancelling a paid order refunds it. Never sent twice on our own initiative.
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.all });
      queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    },
  });
}

/**
 * Cancel a WHOLESALE order — through the wholesale route.
 *
 * The retail cancel route does not know wholesale orders and answers "not
 * found" for one. The server decides whether this order may still be cancelled,
 * refunds it if it was paid, and puts the stock back.
 */
export function useCancelB2BOrder() {
  return useOrderMutation((input: { orderId: string; reason?: string }) =>
    api.post<{ order: B2BOrder; refunded: boolean }>(ENDPOINTS.customer.b2b.cancelOrder(input.orderId), {
      reason: input.reason,
    }),
  );
}

export function useConfirmB2BDelivery() {
  return useOrderMutation((orderId: string) =>
    // An empty object, not no body: the route validates the body as an object.
    api.post<{ order: B2BOrder }>(ENDPOINTS.customer.b2b.confirmDelivery(orderId), {}),
  );
}

/** Records a request. Moves no money — an administrator settles it. */
export function useRequestRefund() {
  return useOrderMutation((input: { orderId: string; reason: string }) =>
    api.post<{ order: B2BOrder }>(ENDPOINTS.customer.b2b.requestRefund(input.orderId), {
      reason: input.reason,
    }),
  );
}

/* ========================================================================== *
 * Conversations
 * ========================================================================== */

export function useConversations(enabled = true) {
  return useInfiniteQuery({
    queryKey: b2bKeys.conversations(),
    enabled,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      toPage(
        await api.envelope<Conversation[]>(ENDPOINTS.customer.b2b.conversations, {
          params: { page: pageParam, limit: 20 },
          signal,
        }),
        pageParam,
      ),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/**
 * A thread's messages, oldest first — the server's order.
 *
 * Fifty to a page (the server's default), and every page is kept: "Load more"
 * fetches the next fifty, so a long thread is never cut off at the first page.
 * A procurement thread is not live chat, so it is not polled. As on the
 * website (`refetchOnWindowFocus: true`), it is read again when the buyer COMES
 * BACK to it — the app returning to the foreground — which is when a
 * supplier's reply is wanted. See `lib/appFocus.ts`.
 */
export function useMessages(conversationId: string | null | undefined) {
  return useInfiniteQuery({
    queryKey: b2bKeys.messages(conversationId ?? ''),
    enabled: Boolean(conversationId),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      toPage(
        await api.envelope<Message[]>(ENDPOINTS.customer.b2b.conversationMessages(conversationId!), {
          params: { page: pageParam, limit: 50 },
          signal,
        }),
        pageParam,
      ),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 5_000,
    refetchOnWindowFocus: true,
  });
}

export function useSendMessage() {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, { conversationId: string; body: string }>({
    // Text only. The server accepts no attachment by reference (`sendMessageSchema`).
    mutationFn: (input) =>
      api.post(ENDPOINTS.customer.b2b.conversationMessages(input.conversationId), { body: input.body }),
    // A retried message is a duplicate in somebody's thread.
    retry: 0,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.messages(variables.conversationId) });
      queryClient.invalidateQueries({ queryKey: b2bKeys.conversations() });
    },
  });
}

/** Clears only the caller's unread count; the other party learns nothing. */
export function useMarkConversationRead() {
  const queryClient = useQueryClient();

  return useMutation<unknown, ApiError, string>({
    mutationFn: (conversationId) =>
      api.post(ENDPOINTS.customer.b2b.markConversationRead(conversationId), {}),
    retry: 0,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.conversations() });
      // The unread dot on the request's row is this same count.
      queryClient.invalidateQueries({ queryKey: [...b2bKeys.all, 'rfqs'] });
    },
  });
}

/* ========================================================================== *
 * Disputes
 * ========================================================================== */

export function useDisputes(enabled = true) {
  return useInfiniteQuery({
    queryKey: b2bKeys.disputes(),
    enabled,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      toPage(
        await api.envelope<Dispute[]>(ENDPOINTS.customer.b2b.disputes, {
          params: { page: pageParam, limit: 20 },
          signal,
        }),
        pageParam,
      ),
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

export function useDispute(disputeId: string | undefined) {
  return useQuery<{ dispute: Dispute }, ApiError>({
    queryKey: b2bKeys.dispute(disputeId ?? ''),
    enabled: Boolean(disputeId),
    queryFn: ({ signal }) => api.get(ENDPOINTS.customer.b2b.disputeById(disputeId!), { signal }),
  });
}

/**
 * Open a dispute — `openDisputeSchema`.
 *
 * Words only. The server accepts no evidence by reference: there is no evidence
 * upload route, so a dispute and its responses carry text and nothing else.
 */
export function useOpenDispute() {
  return useOrderMutation((input: { orderId: string; reason: string; description: string }) =>
    api.post<{ dispute: Dispute }>(ENDPOINTS.customer.b2b.disputes, input),
  );
}

export function useRespondToDispute() {
  return useB2BMutation((input: { disputeId: string; body: string }) =>
    // The server's field is `body` (`fulfillment.validation.js`), not `message`.
    api.post<{ dispute: Dispute }>(ENDPOINTS.customer.b2b.disputeResponses(input.disputeId), {
      body: input.body,
    }),
  );
}

export function useWithdrawDispute() {
  return useOrderMutation((input: { disputeId: string; reason?: string }) =>
    api.post<{ dispute: Dispute }>(ENDPOINTS.customer.b2b.withdrawDispute(input.disputeId), {
      reason: input.reason,
    }),
  );
}
