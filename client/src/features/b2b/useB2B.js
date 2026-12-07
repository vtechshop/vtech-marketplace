import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiClient, { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';
import { useAuth } from '@/features/auth/useAuth';
import { orderKeys } from '@/features/orders/useOrders';

/**
 * B2B procurement hooks.
 *
 * ONE FILE, TWO AUDIENCES
 * -----------------------
 * Buyer hooks call `/customer/b2b`, supplier hooks call `/vendor/b2b`, and both
 * reach the same core services on the server. Keeping them together mirrors
 * that: a change to the quotation shape has one place to land on the client, so
 * the two sides cannot drift into rendering different ideas of the same object.
 *
 * NOTHING HERE COMPUTES MONEY
 * ---------------------------
 * Quoted prices are entered by the seller in paise and sent as integers; every
 * total arrives already computed from the server. There is no multiplication
 * anywhere in this file, which is the property that keeps a screen from
 * disagreeing with an invoice.
 *
 * MUTATIONS DO NOT RETRY
 * ----------------------
 * `retry: false` on everything that changes state. React Query's automatic
 * retry is right for reads and wrong for accepting a quotation: a retried
 * accept that the server did receive would be a second acceptance were the
 * server not idempotent, and leaning on that is the wrong way round.
 */

export const b2bKeys = {
  all: ['b2b'],
  products: (params) => ['b2b', 'products', params],
  product: (id) => ['b2b', 'product', id],
  rfqs: (params) => ['b2b', 'rfqs', params],
  rfq: (id) => ['b2b', 'rfq', id],
  quotations: (params) => ['b2b', 'quotations', params],
  quotation: (id) => ['b2b', 'quotation', id],
  compare: (rfqId) => ['b2b', 'compare', rfqId],
  summary: (scope) => ['b2b', 'summary', scope],
  conversations: (scope, params) => ['b2b', 'conversations', scope, params],
  conversation: (scope, id) => ['b2b', 'conversation', scope, id],
  messages: (scope, id) => ['b2b', 'messages', scope, id],
};

function usePaginated(queryKey, url, params, enabled = true) {
  return useQuery({
    queryKey,
    queryFn: async () => {
      const response = await apiClient.get(url, { params });
      return {
        items: response.data?.data ?? [],
        pagination: response.data?.meta?.pagination ?? null,
      };
    },
    enabled,
  });
}

/* ========================================================================== *
 * Buyer
 * ========================================================================== */

/** Only the params that were actually given — an empty `q` is refused, not ignored. */
function compactParams(params) {
  return Object.fromEntries(
    Object.entries(params ?? {}).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );
}

/**
 * The wholesale catalogue.
 *
 * B2B-visible listings only — B2B-only or both channels, published, from a
 * seller still allowed to sell — and the server withholds the retail
 * configuration, so `product.b2c` is always null here. Discovery and the RFQ
 * product picker both read this one query.
 */
export function useWholesaleProducts(params = { page: 1, limit: 24 }, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  const query = compactParams(params);
  return usePaginated(
    b2bKeys.products(query),
    ENDPOINTS.customer.b2b.products,
    query,
    isAuthenticated && enabled,
  );
}

/**
 * One wholesale listing. A 404 is an answer, not a blip — a B2C-only, unpublished
 * or withdrawn listing looks exactly like a missing one — so it is not retried.
 */
export function useWholesaleProduct(productId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: b2bKeys.product(productId),
    queryFn: async () => (await api.get(ENDPOINTS.customer.b2b.productById(productId))).product,
    enabled: isAuthenticated && Boolean(productId),
    retry: (failureCount, error) => error?.status !== 404 && failureCount < 2,
  });
}

/**
 * The buyer's own requests.
 *
 * `enabled` exists because `/b2b` is open to every signed-in account while
 * this endpoint still requires `b2b:quote:request`. A browse-only visitor must
 * not fire it: the answer would be a 403 they can do nothing about, drawn as a
 * broken panel and logged as a failed request on every page load.
 */
export function useMyRfqs(params = { page: 1, limit: 20 }, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    b2bKeys.rfqs(params),
    ENDPOINTS.customer.b2b.rfqs,
    params,
    isAuthenticated && enabled,
  );
}

/**
 * How many requests sit in each filter, and so how many are waiting on this
 * person — the chips' counts and the navigation badges.
 *
 * `scope` is 'customer' or 'vendor'. Counted by the server over the same rows
 * the filtered list shows, never here. Refreshed on focus and every couple of
 * minutes, like the bell, so a badge does not go stale on an open tab.
 */
export function useRfqSummary(scope = 'customer', { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  const url = scope === 'vendor' ? ENDPOINTS.vendor.b2b.rfqSummary : ENDPOINTS.customer.b2b.rfqSummary;
  return useQuery({
    queryKey: b2bKeys.summary(scope),
    queryFn: async () => (await api.get(url)).counts,
    enabled: isAuthenticated && enabled,
    refetchInterval: 120_000,
    refetchOnWindowFocus: true,
    placeholderData: (previous) => previous,
  });
}

export function useRfq(rfqId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: b2bKeys.rfq(rfqId),
    queryFn: () => api.get(ENDPOINTS.customer.b2b.rfqById(rfqId)),
    enabled: isAuthenticated && Boolean(rfqId),
  });
}

/**
 * Become a business buyer, on the account already signed in.
 *
 * NOTHING IS SENT. The server adds the role to whoever the session belongs to;
 * there is no user, role or permission for this to name, so it names none.
 *
 * The server grants the role, so the signed-in user held in AuthProvider is
 * stale the moment this succeeds — it is re-read from the server (`refreshUser`),
 * never edited here. What the buyer may now do is whatever that answer says.
 *
 * A failed re-read is caught, as in `useRegisterSeller`, and only here: the
 * upgrade itself SUCCEEDED, and reporting it as failed would be untrue. The
 * mutation resolves with `refreshed: false` so the screen can say that a reload
 * is needed, rather than pretending either way.
 */
export function useBecomeBusinessBuyer() {
  const queryClient = useQueryClient();
  const { refreshUser } = useAuth();

  return useMutation({
    mutationFn: async () => {
      const result = await api.post(ENDPOINTS.customer.b2b.register);
      const fresh = await refreshUser().catch(() => null);
      return { ...result, refreshed: Boolean(fresh) };
    },
    // Everything wholesale was fetched — or refused — as a browse-only account.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
    retry: false,
  });
}

export function useCreateRfq() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (payload) => api.post(ENDPOINTS.customer.b2b.rfqs, payload),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/**
 * Send a saved draft to its supplier. Until this, the supplier cannot see it,
 * quote it or message about it — the server treats it as not there.
 */
export function useSubmitRfq() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (rfqId) => api.post(ENDPOINTS.customer.b2b.submitRfq(rfqId), {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

export function useWithdrawRfq() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ rfqId, reason }) =>
      api.post(ENDPOINTS.customer.b2b.withdrawRfq(rfqId), { reason }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

export function useAnswerClarification() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ rfqId, clarificationId, answer }) =>
      api.post(ENDPOINTS.customer.b2b.answerClarification(rfqId), { clarificationId, answer }),
    // Everything procurement: the request, the list rows and the counts all move.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/** Quotations received. `enabled` for the same reason as `useMyRfqs` above. */
export function useMyQuotations(params = { page: 1, limit: 20 }, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    b2bKeys.quotations(params),
    ENDPOINTS.customer.b2b.quotations,
    params,
    isAuthenticated && enabled,
  );
}

/** One quotation WITH its full negotiation history. */
export function useQuotation(quotationId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: b2bKeys.quotation(quotationId),
    queryFn: () => api.get(ENDPOINTS.customer.b2b.quotationById(quotationId)),
    enabled: isAuthenticated && Boolean(quotationId),
  });
}

/** Every quotation against one RFQ, side by side. */
export function useQuotationComparison(rfqId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: b2bKeys.compare(rfqId),
    queryFn: () => api.get(ENDPOINTS.customer.b2b.compare(rfqId)),
    enabled: isAuthenticated && Boolean(rfqId),
  });
}

export function useCounterQuotation() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ quotationId, ...payload }) =>
      api.post(ENDPOINTS.customer.b2b.counter(quotationId), payload),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

export function useRejectQuotation() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ quotationId, reason }) =>
      api.post(ENDPOINTS.customer.b2b.reject(quotationId), { reason }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/**
 * Accept, and convert to an order.
 *
 * The response carries `alreadyAccepted`, which the UI shows rather than
 * hiding: a buyer whose double click resolved to the existing order should be
 * told that is what happened, not shown a second confirmation.
 */
export function useAcceptQuotation() {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ quotationId, shippingAddressId }) =>
      api.post(ENDPOINTS.customer.b2b.accept(quotationId), { shippingAddressId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.all });
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
    },
  });
}

/* ========================================================================== *
 * Supplier
 * ========================================================================== */

export function useVendorRfqs(params = { page: 1, limit: 20 }, { enabled = true } = {}) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    ['b2b', 'vendor', 'rfqs', params],
    ENDPOINTS.vendor.b2b.rfqs,
    params,
    isAuthenticated && enabled,
  );
}

export function useVendorRfq(rfqId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['b2b', 'vendor', 'rfq', rfqId],
    queryFn: () => api.get(ENDPOINTS.vendor.b2b.rfqById(rfqId)),
    enabled: isAuthenticated && Boolean(rfqId),
  });
}

function useVendorRfqMutation(fn) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

export const useRequestClarification = () =>
  useVendorRfqMutation(({ rfqId, question }) =>
    api.post(ENDPOINTS.vendor.b2b.clarify(rfqId), { question }),
  );

export const useRejectRfq = () =>
  useVendorRfqMutation(({ rfqId, reason }) =>
    api.post(ENDPOINTS.vendor.b2b.rejectRfq(rfqId), { reason }),
  );

export const useCreateQuotation = () =>
  useVendorRfqMutation(({ rfqId, ...payload }) =>
    api.post(ENDPOINTS.vendor.b2b.createQuotation(rfqId), payload),
  );

export const useSubmitQuotation = () =>
  useVendorRfqMutation(({ quotationId }) =>
    api.post(ENDPOINTS.vendor.b2b.submitQuotation(quotationId), {}),
  );

/** Revise, counter, or issue a final — one endpoint, `final` decides which. */
export const useReviseQuotation = () =>
  useVendorRfqMutation(({ quotationId, ...payload }) =>
    api.post(ENDPOINTS.vendor.b2b.reviseQuotation(quotationId), payload),
  );

/** The supplier agrees to the buyer's counter-offer; it becomes their final offer. */
export const useAcceptCounter = () =>
  useVendorRfqMutation(({ quotationId, message }) =>
    api.post(ENDPOINTS.vendor.b2b.acceptCounter(quotationId), { message }),
  );

/** The supplier ends the negotiation: quotation withdrawn, request closed. */
export const useDeclineQuotation = () =>
  useVendorRfqMutation(({ quotationId, reason }) =>
    api.post(ENDPOINTS.vendor.b2b.declineQuotation(quotationId), { reason }),
  );

export const useWithdrawQuotation = () =>
  useVendorRfqMutation(({ quotationId, reason }) =>
    api.post(ENDPOINTS.vendor.b2b.withdrawQuotation(quotationId), { reason }),
  );

export function useVendorQuotations(params = { page: 1, limit: 20 }) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    ['b2b', 'vendor', 'quotations', params],
    ENDPOINTS.vendor.b2b.quotations,
    params,
    isAuthenticated,
  );
}

export function useVendorQuotation(quotationId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['b2b', 'vendor', 'quotation', quotationId],
    queryFn: () => api.get(ENDPOINTS.vendor.b2b.quotationById(quotationId)),
    enabled: isAuthenticated && Boolean(quotationId),
  });
}

/* ========================================================================== *
 * Conversations — same hooks, both audiences
 * ========================================================================== */

/**
 * `scope` picks the URL prefix, and nothing else differs.
 *
 * The server scopes a thread by MEMBERSHIP, not by audience, so a buyer and a
 * supplier reading the same conversation get the same messages through
 * different prefixes. The prefix exists because the audience of a request is
 * decided by the URL it chose — an account can hold both roles.
 */
const conversationRoutes = (scope) =>
  scope === 'vendor' ? ENDPOINTS.vendor.b2b : ENDPOINTS.customer.b2b;

/**
 * The caller's threads. `enabled: false` keeps the request unsent — the header
 * inbox is closed most of the time and should not poll on every page.
 *
 * Returns `{ items, pagination }` through `usePaginated`, NOT a bare array.
 */
export function useConversations(
  scope = 'customer',
  params = { page: 1, limit: 20 },
  { enabled = true } = {},
) {
  const { isAuthenticated } = useAuth();
  return usePaginated(
    b2bKeys.conversations(scope, params),
    conversationRoutes(scope).conversations,
    params,
    isAuthenticated && enabled,
  );
}

/**
 * Open — or re-open — the thread for a context, then hand back its id.
 *
 * `POST /conversations` is idempotent on the server against a unique index, so
 * calling this twice returns the SAME conversation rather than making a second.
 * That is what lets the product page treat the button as "take me to the
 * thread": there is no need to look first and create only if absent, and no
 * window in which two clicks produce two threads.
 */
export function useOpenConversation(scope = 'customer') {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: (context) => api.post(conversationRoutes(scope).conversations, context),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['b2b', 'conversations', scope] }),
  });
}

/**
 * One thread's own record — subject, status, and which context it belongs to.
 *
 * UNWRAPS `.conversation`, like `useWholesaleProduct` unwraps `.product`.
 *
 * `api.get` strips the `{ success, message, data }` envelope down to `data`,
 * and `data` here is `{ conversation }` — so without this the hook returned the
 * WRAPPER. Every field read off it was `undefined`, which is not an error in
 * JavaScript: the page rendered, the thread worked, and the product context was
 * simply gated behind `undefined &&` and never drawn. Nothing threw, so nothing
 * said so.
 */
export function useConversation(scope, conversationId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: b2bKeys.conversation(scope, conversationId),
    queryFn: async () =>
      (await api.get(conversationRoutes(scope).conversationById(conversationId))).conversation,
    enabled: isAuthenticated && Boolean(conversationId),
  });
}

export function useMessages(scope, conversationId) {
  const { isAuthenticated } = useAuth();
  return useQuery({
    queryKey: b2bKeys.messages(scope, conversationId),
    queryFn: async () => {
      const response = await apiClient.get(conversationRoutes(scope).messages(conversationId));
      return response.data?.data ?? [];
    },
    enabled: isAuthenticated && Boolean(conversationId),
    // A procurement thread is not live chat; polling every few seconds would
    // cost far more than it is worth. Refetching on focus covers the real case:
    // the user comes back to the tab.
    refetchOnWindowFocus: true,
  });
}

export function useSendMessage(scope) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ conversationId, body }) =>
      api.post(conversationRoutes(scope).messages(conversationId), { body }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.messages(scope, variables.conversationId) });
      queryClient.invalidateQueries({ queryKey: ['b2b', 'conversations', scope] });
    },
  });
}

export function useMarkConversationRead(scope) {
  const queryClient = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: ({ conversationId }) =>
      api.post(conversationRoutes(scope).readConversation(conversationId), {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['b2b', 'conversations', scope] }),
  });
}
