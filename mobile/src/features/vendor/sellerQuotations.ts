import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { vendorKeys } from './useVendor';
import type { Page } from './sellerFormat';

/**
 * ==========================================================================
 *  THE SUPPLIER'S SIDE OF A REQUEST — `features/b2b/useB2B.js`, supplier half
 * ==========================================================================
 *
 * Reading a request, asking about it, quoting it, negotiating it and talking
 * in its thread — through the same `/vendor/b2b` routes the website's seller
 * pages use, so a quotation written on a phone is the same quotation.
 *
 * NOTHING HERE COMPUTES MONEY. A price is typed in rupees, converted to paise
 * once (`sellerFormat.toMinor`) and sent as an integer; tax, every line total
 * and the grand total come back from the server, worked out from the product's
 * own tax rate. There is no multiplication in this file.
 *
 * NOTHING HERE DECIDES WHAT IS ALLOWED. Where a request stands and whose move
 * it is arrive as `progress` (`rfqThread.service.js`); whether a counter may be
 * answered, revised or made final is the server's decision when the request is
 * sent, and its refusal is shown in its own words.
 *
 * MUTATIONS DO NOT RETRY. A retried "send quotation" the server did receive is
 * a second act; the screen shows the failure and the person decides.
 */

/* ========================================================================== *
 * Routes — `client/src/api/endpoints.js` `vendor.b2b`
 * ========================================================================== */

const ROUTES = {
  rfqs: '/vendor/b2b/rfqs',
  rfqSummary: '/vendor/b2b/rfqs/summary',
  rfqById: (id: string) => `/vendor/b2b/rfqs/${id}`,
  clarify: (id: string) => `/vendor/b2b/rfqs/${id}/clarifications`,
  rejectRfq: (id: string) => `/vendor/b2b/rfqs/${id}/reject`,
  createQuotation: (rfqId: string) => `/vendor/b2b/rfqs/${rfqId}/quotations`,
  submitQuotation: (id: string) => `/vendor/b2b/quotations/${id}/submit`,
  reviseQuotation: (id: string) => `/vendor/b2b/quotations/${id}/revise`,
  withdrawQuotation: (id: string) => `/vendor/b2b/quotations/${id}/withdraw`,
  acceptCounter: (id: string) => `/vendor/b2b/quotations/${id}/accept-counter`,
  declineQuotation: (id: string) => `/vendor/b2b/quotations/${id}/decline`,
  messages: (id: string) => `/vendor/b2b/conversations/${id}/messages`,
  readConversation: (id: string) => `/vendor/b2b/conversations/${id}/read`,
} as const;

/* ========================================================================== *
 * Shapes — the server's serialisers, named beside each
 * ========================================================================== */

/** `RFQ.js` `baseJSON` line. */
export interface RfqLine {
  id: string;
  productId: string;
  quantity: number;
  /** What the buyer hopes to pay. An input to the negotiation, never a price. */
  targetUnitPrice: number | null;
  name: string | null;
  sku: string | null;
  image: string | null;
  moqAtRequest: number | null;
  moqUnit: string | null;
  notes: string | null;
}

/** `RFQ.toSellerJSON()`. */
export interface SellerRfq {
  id: string;
  rfqNumber: string;
  status: string;
  lines: RfqLine[];
  requirements: string | null;
  notes: string | null;
  delivery: {
    city: string | null;
    state: string | null;
    pincode: string | null;
    country: string | null;
    expectedBy: string | null;
    incoterms: string | null;
  } | null;
  expiresAt: string | null;
  submittedAt: string | null;
  quotationCount: number;
  isTerminal: boolean;
  createdAt: string;
  updatedAt: string;
}

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info';

/** Where a request stands and whose move it is — `rfqThread.service.js` `describeStage`. */
export interface RfqProgress {
  key: string;
  label: string;
  attention: 'REQUIRED' | 'WAITING' | 'DONE';
  waitingFor: 'BUYER' | 'SUPPLIER' | null;
  message: string;
  tone: BadgeTone | null;
}

/** One row of the supplier's list — `rfqThread.service.js` `describeRow`. */
export interface SellerRfqRow extends SellerRfq {
  progress: RfqProgress;
  /** The terms on the table, or null before any quotation. */
  latest: {
    quotationId: string;
    quotationNumber: string;
    authorType: 'BUYER' | 'SELLER';
    kind: string;
    version: number;
    unitPrice: number | null;
    quantity: number;
    lineCount: number;
    grandTotal: number | null;
    validUntil: string | null;
  } | null;
  unreadMessages: number;
  orderId: string | null;
  lastActivityAt: string | null;
}

/** One line of one round — `QuotationVersion.toJSONShape()`. */
export interface VersionLine {
  id: string;
  productId: string;
  name: string | null;
  sku: string | null;
  image: string | null;
  unit: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  taxRateBasisPoints: number;
  taxAmount: number;
  lineTotal: number;
  notes: string | null;
}

export interface VersionTerms {
  validUntil: string | null;
  deliveryTerms: string | null;
  deliveryDays: number | null;
  paymentTerms: string | null;
  advancePercentBasisPoints: number;
  packaging: string | null;
  warranty: string | null;
  notes: string | null;
}

export interface VersionTotals {
  subtotal: number;
  taxTotal: number;
  deliveryTotal: number;
  discountTotal: number;
  grandTotal: number;
}

/** One round of the negotiation — a quote, a revision, a counter or a final. */
export interface QuotationVersion {
  id: string;
  quotationId: string;
  version: number;
  authorType: 'BUYER' | 'SELLER';
  kind: string;
  lines: VersionLine[];
  totals: VersionTotals;
  terms: VersionTerms;
  message: string | null;
  createdAt: string;
}

/** `Quotation.toSellerJSON()` — the header; what was quoted lives on its versions. */
export interface SellerQuotation {
  id: string;
  quotationNumber: string;
  rfqId: string;
  status: string;
  versionCount: number;
  orderId: string | null;
  validUntil: string | null;
  grandTotal: number;
  /** The supplier has said this is the last offer; it cannot be countered or revised. */
  isFinal: boolean;
  isTerminal: boolean;
}

/** One move in the negotiation — `rfqThread.service.js` `buildEvents`. */
export interface ThreadEvent {
  id: string;
  kind: string;
  actor: 'BUYER' | 'SUPPLIER' | 'SYSTEM';
  at: string;
  text?: string | null;
  draft?: boolean;
  version?: QuotationVersion;
  orderId?: string;
  orderNumber?: string;
}

/** The supplier's published wholesale terms for a product, for reference beside a quote. */
export interface PublishedTerms {
  moq: number | null;
  moqUnit: string | null;
  leadTimeDays: number | null;
  tierPrices: { minQuantity: number; maxQuantity: number | null; unitPrice: number }[];
}

/** `rfqThread.service.js` `thread`. */
export interface RfqThread {
  progress: RfqProgress;
  primaryQuotationId: string | null;
  quotations: { quotation: SellerQuotation; versions: QuotationVersion[] }[];
  events: ThreadEvent[];
  order: { id: string; orderNumber: string } | null;
  publishedTerms: Record<string, PublishedTerms>;
}

/** `GET /vendor/b2b/rfqs/:rfqId`. */
export interface SellerRfqDetail {
  rfq: SellerRfq;
  conversationId: string | null;
  thread: RfqThread;
}

/** `Message.toJSONFor()`. */
export interface ThreadMessage {
  id: string;
  conversationId: string;
  senderType: string;
  mine: boolean;
  body: string | null;
  attachments: { id: string; filename: string | null }[];
  createdAt: string;
}

/** The list filters. Values are the server's `view` parameter (`RFQ_VIEW_VALUES`). */
export const RFQ_VIEWS = [
  { value: 'all', label: 'All' },
  { value: 'action', label: 'Action required' },
  { value: 'waiting', label: 'Waiting' },
  { value: 'negotiating', label: 'Negotiating' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'completed', label: 'Completed' },
] as const;

export type RfqView = (typeof RFQ_VIEWS)[number]['value'];

/* ========================================================================== *
 * Words — `features/b2b/rfq/rfqDisplay.js`, read from the supplier's side
 * ========================================================================== */

/** "Your action required" / "Waiting for buyer" / "Completed". Always words. */
export function attentionLabel(progress: RfqProgress | null | undefined): string {
  if (!progress) return '';
  if (progress.attention === 'REQUIRED') return 'Your action required';
  if (progress.attention === 'WAITING') {
    return progress.waitingFor === 'BUYER' ? 'Waiting for buyer' : 'Waiting for supplier';
  }
  return 'Completed';
}

/** Who did something, from the supplier's side. */
export function actorLabel(actor: ThreadEvent['actor']): string {
  if (actor === 'SYSTEM') return 'Marketplace';
  return actor === 'BUYER' ? 'Buyer' : 'You';
}

/** A timeline event's headline, as the supplier reads it. */
export function eventTitle(event: ThreadEvent): string {
  const mine = event.actor === 'SUPPLIER';

  switch (event.kind) {
    case 'REQUESTED':
      return 'Quotation requested';
    case 'QUESTION':
      return mine ? 'You asked a question' : 'Buyer asked a question';
    case 'ANSWER':
      return mine ? 'You answered' : 'Buyer answered';
    case 'QUOTE':
      return event.draft ? 'Quotation drafted (not sent)' : mine ? 'You sent a quotation' : 'Quotation received';
    case 'COUNTER':
      return mine ? 'You sent a counter-offer' : 'Buyer sent a counter-offer';
    case 'FINAL':
      return mine ? 'You sent your final offer' : 'Supplier sent a final offer';
    case 'COUNTER_ACCEPTED':
      return mine ? 'You accepted the buyer’s counter-offer' : 'Supplier accepted your counter-offer';
    case 'ACCEPTED':
      return 'Buyer accepted the quotation';
    case 'REJECTED':
      return 'Buyer rejected the quotation';
    case 'QUOTE_WITHDRAWN':
      return mine ? 'You withdrew the quotation' : 'Supplier withdrew the quotation';
    case 'QUOTE_EXPIRED':
      return 'Quotation expired';
    case 'DECLINED':
      return mine ? 'You declined the request' : 'Supplier declined the request';
    case 'WITHDRAWN':
      return 'Buyer withdrew the request';
    case 'EXPIRED':
      return 'Request expired';
    case 'ORDER_CREATED':
      return 'Order created';
    default:
      return 'Update';
  }
}

/** The kinds that carry a set of terms. */
export const TERMS_EVENTS = ['QUOTE', 'COUNTER', 'FINAL', 'COUNTER_ACCEPTED'];

/** What a request is about: "CutMaster Grinder" or "CutMaster Grinder + 2 more". */
export function requestTitle(lines: { name: string | null }[] = []): string {
  if (lines.length === 0) return 'Request';
  const first = lines[0].name ?? 'Product';
  return lines.length > 1 ? `${first} + ${lines.length - 1} more` : first;
}

/** Total units across a set of lines — a count for a label, never a price. */
export const totalQuantity = (lines: { quantity: number }[] = []): number =>
  lines.reduce((sum, line) => sum + (line.quantity ?? 0), 0);

/** The unit name, pluralised the way the listing is. */
export function unitWord(unit: string | null | undefined, count: number): string {
  const word = unit || 'unit';
  return count === 1 || word.endsWith('s') ? word : `${word}s`;
}

/** "10–49", "50+" — `features/b2b/wholesale.js` `tierRange`. */
export function tierRange(tier: { minQuantity: number; maxQuantity: number | null }): string {
  return tier.maxQuantity ? `${tier.minQuantity}–${tier.maxQuantity}` : `${tier.minQuantity}+`;
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

export const sellerRfqKeys = {
  all: [...vendorKeys.all, 'rfq-desk'] as const,
  list: (view: RfqView) => [...sellerRfqKeys.all, 'list', view] as const,
  summary: () => [...sellerRfqKeys.all, 'summary'] as const,
  detail: (id: string) => [...sellerRfqKeys.all, 'detail', id] as const,
  messages: (id: string) => [...sellerRfqKeys.all, 'messages', id] as const,
};

/**
 * Every request sent to this supplier, one row each, with where it stands.
 *
 * `view` is a question the SERVER answers over the same rows the chips count —
 * nothing is filtered on the phone.
 */
export function useSellerRfqList(view: RfqView) {
  return useInfiniteQuery({
    queryKey: sellerRfqKeys.list(view),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<Page<SellerRfqRow>> => {
      const envelope = await api.envelope<SellerRfqRow[]>(ROUTES.rfqs, {
        params: { page: pageParam, limit: 20, view: view === 'all' ? undefined : view },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

/** How many requests sit in each filter — the chips' counts. Counted by the server. */
export function useSellerRfqSummary() {
  return useQuery({
    queryKey: sellerRfqKeys.summary(),
    queryFn: async ({ signal }) =>
      (await api.get<{ counts: Partial<Record<RfqView, number>> }>(ROUTES.rfqSummary, { signal })).counts,
    staleTime: 15_000,
    placeholderData: (previous) => previous,
  });
}

/** One request with its whole negotiation. Opening it marks it viewed, on the server. */
export function useSellerRfq(rfqId: string | undefined) {
  return useQuery({
    queryKey: sellerRfqKeys.detail(rfqId ?? ''),
    enabled: Boolean(rfqId),
    queryFn: ({ signal }) => api.get<SellerRfqDetail>(ROUTES.rfqById(rfqId!), { signal }),
  });
}

/* ========================================================================== *
 * Writes
 * ========================================================================== */

/** Everything procurement moves together: the request, its row and the counts. */
function useRfqMutation<TInput>(mutationFn: (input: TInput) => Promise<unknown>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    retry: 0,
    // The whole seller branch: an accepted counter is one confirmation away
    // from an order, and the dashboard counts both.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: vendorKeys.all }),
  });
}

/** One priced line — `quotationLineSchema`. `unitPrice` is integer paise. */
export interface QuoteLineInput {
  productId: string;
  /** The request line a FIRST quotation answers. */
  rfqLine?: string;
  quantity: number;
  unitPrice: number;
}

/** The body every version-authoring call takes — `versionBody` in `b2b.validation.js`. */
export interface QuoteInput {
  lines: QuoteLineInput[];
  terms: {
    deliveryDays?: number;
    validUntil?: string;
    paymentTerms?: string;
    deliveryTerms?: string;
  };
  /** The shipping charge in paise; zero when shipping is included. */
  deliveryTotal: number;
  message?: string;
}

export const useAskClarification = () =>
  useRfqMutation((input: { rfqId: string; question: string }) =>
    api.post(ROUTES.clarify(input.rfqId), { question: input.question }),
  );

export const useRejectRfq = () =>
  useRfqMutation((input: { rfqId: string; reason?: string }) =>
    api.post(ROUTES.rejectRfq(input.rfqId), { reason: input.reason }),
  );

/** A first quotation, sent to the buyer at once (`submit: true`), as the website sends it. */
export const useCreateQuotation = () =>
  useRfqMutation((input: { rfqId: string } & QuoteInput) => {
    const { rfqId, ...body } = input;
    return api.post(ROUTES.createQuotation(rfqId), { ...body, submit: true });
  });

/** Send a draft that was saved without being sent. */
export const useSubmitQuotation = () =>
  useRfqMutation((input: { quotationId: string }) =>
    api.post(ROUTES.submitQuotation(input.quotationId), {}),
  );

/** Revise, counter, or issue a final — one endpoint, `final` decides which. */
export const useReviseQuotation = () =>
  useRfqMutation((input: { quotationId: string; final: boolean } & QuoteInput) => {
    const { quotationId, ...body } = input;
    return api.post(ROUTES.reviseQuotation(quotationId), body);
  });

/** Agree to the buyer's counter-offer; it becomes the supplier's final offer. */
export const useAcceptCounter = () =>
  useRfqMutation((input: { quotationId: string }) =>
    api.post(ROUTES.acceptCounter(input.quotationId), {}),
  );

/** End the negotiation: the quotation is withdrawn and the request closed. */
export const useDeclineQuotation = () =>
  useRfqMutation((input: { quotationId: string; reason?: string }) =>
    api.post(ROUTES.declineQuotation(input.quotationId), { reason: input.reason }),
  );

/** Discard a draft that was never sent. */
export const useWithdrawQuotation = () =>
  useRfqMutation((input: { quotationId: string; reason?: string }) =>
    api.post(ROUTES.withdrawQuotation(input.quotationId), { reason: input.reason }),
  );

/* ========================================================================== *
 * The conversation thread
 * ========================================================================== */

/**
 * The messages of one thread, oldest first, as the server sends them.
 *
 * The server pages them a hundred at a time from the START of the thread, so
 * the newest are on the last page; `ConversationPanel` asks for the next page
 * until there is none, which is what puts the latest message on screen.
 *
 * Not polled — a procurement thread is not live chat. As on the website
 * (`refetchOnWindowFocus: true`), it is read again when the seller COMES BACK
 * to it, which is when a buyer's reply is wanted. See `lib/appFocus.ts`.
 */
export function useSellerMessages(conversationId: string | null | undefined) {
  return useInfiniteQuery({
    queryKey: sellerRfqKeys.messages(conversationId ?? ''),
    enabled: Boolean(conversationId),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }): Promise<Page<ThreadMessage>> => {
      const envelope = await api.envelope<ThreadMessage[]>(ROUTES.messages(conversationId!), {
        params: { page: pageParam, limit: 100 },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
        total: envelope.meta?.pagination?.total ?? (envelope.data ?? []).length,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    refetchOnWindowFocus: true,
  });
}

/** Text only: the server accepts no attachment on a message (`sendMessageSchema`). */
export function useSendSellerMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { conversationId: string; body: string }) =>
      api.post(ROUTES.messages(input.conversationId), { body: input.body }),
    retry: 0,
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: sellerRfqKeys.messages(variables.conversationId) });
      queryClient.invalidateQueries({ queryKey: sellerRfqKeys.all });
    },
  });
}

/** Clears this reader's unread count for the thread, and nobody else's. */
export function useMarkSellerConversationRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { conversationId: string }) =>
      api.post(ROUTES.readConversation(input.conversationId), {}),
    retry: 0,
    // The rows carry the unread count; the open thread itself is untouched.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [...sellerRfqKeys.all, 'list'] }),
  });
}
