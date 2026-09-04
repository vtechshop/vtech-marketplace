import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import type { OrderDTO, QuotationDTO, RFQDTO } from '../../api/types';

/**
 * ==========================================================================
 *  B2B BUYER QUERIES  (Phase P C3)
 * ==========================================================================
 *
 * Procurement: RFQ, quotation, negotiation, order, dispute.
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
 * PRIVACY: every read is scoped by the authenticated buyer on the server, and
 * another buyer's RFQ answers 404 rather than 403 — the platform's rule since
 * Phase A. Nothing here needs to enforce it, which is the point.
 */

export const b2bKeys = {
  all: ['b2b'] as const,
  rfqs: (status?: string) => [...b2bKeys.all, 'rfqs', status ?? 'all'] as const,
  rfq: (id: string) => [...b2bKeys.all, 'rfq', id] as const,
  quotations: (status?: string) => [...b2bKeys.all, 'quotations', status ?? 'all'] as const,
  quotation: (id: string) => [...b2bKeys.all, 'quotation', id] as const,
  compare: (rfqId: string) => [...b2bKeys.all, 'compare', rfqId] as const,
  orders: () => [...b2bKeys.all, 'orders'] as const,
  order: (id: string) => [...b2bKeys.all, 'order', id] as const,
  conversations: () => [...b2bKeys.all, 'conversations'] as const,
  conversation: (id: string) => [...b2bKeys.all, 'conversation', id] as const,
  disputes: () => [...b2bKeys.all, 'disputes'] as const,
  dispute: (id: string) => [...b2bKeys.all, 'dispute', id] as const,
};

/* ========================================================================== *
 * RFQ
 * ========================================================================== */

export function useRfqs(status?: string) {
  return useInfiniteQuery({
    queryKey: b2bKeys.rfqs(status),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<RFQDTO[]>(ENDPOINTS.customer.b2b.rfqs, {
        params: { page: pageParam, limit: 20, status },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 30_000,
  });
}

export function useRfq(rfqId: string | undefined) {
  return useQuery({
    queryKey: b2bKeys.rfq(rfqId ?? ''),
    enabled: Boolean(rfqId),
    queryFn: ({ signal }) =>
      api.get<{ rfq: RFQDTO; quotations?: QuotationDTO[] }>(
        ENDPOINTS.customer.b2b.rfqById(rfqId!),
        { signal },
      ),
  });
}

export function useCreateRfq() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      lines: { productId: string; quantity: number }[];
      notes?: string;
      submit?: boolean;
    }) => api.post<{ rfq: RFQDTO }>(ENDPOINTS.customer.b2b.rfqs, input),
    // A retried RFQ is a second request to the same supplier for the same
    // goods, which is confusing rather than dangerous — but still not
    // something to do automatically.
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

export function useSubmitRfq() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (rfqId: string) => api.post(ENDPOINTS.customer.b2b.submitRfq(rfqId)),
    retry: 0,
    onSuccess: (_d, rfqId) => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.rfq(rfqId) });
      queryClient.invalidateQueries({ queryKey: b2bKeys.all });
    },
  });
}

export function useWithdrawRfq() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (rfqId: string) => api.post(ENDPOINTS.customer.b2b.withdrawRfq(rfqId)),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/* ========================================================================== *
 * Quotations and negotiation
 * ========================================================================== */

export function useQuotations(status?: string) {
  return useQuery({
    queryKey: b2bKeys.quotations(status),
    queryFn: ({ signal }) =>
      api.envelope<QuotationDTO[]>(ENDPOINTS.customer.b2b.quotations, {
        params: { limit: 20, status },
        signal,
      }),
    staleTime: 30_000,
  });
}

/**
 * One quotation, with its version chain.
 *
 * The server returns which version is CURRENT and whether it is still
 * acceptable. The app renders that; it does not pick a version by comparing
 * numbers, because a superseded version accepted by mistake becomes an order
 * at the wrong price.
 */
export function useQuotation(quotationId: string | undefined) {
  return useQuery({
    queryKey: b2bKeys.quotation(quotationId ?? ''),
    enabled: Boolean(quotationId),
    queryFn: ({ signal }) =>
      api.get<{
        quotation: QuotationDTO;
        versions?: QuotationDTO[];
        canAccept?: boolean;
        canCounter?: boolean;
        canReject?: boolean;
      }>(ENDPOINTS.customer.b2b.quotationById(quotationId!), { signal }),
    staleTime: 10_000,
  });
}

/** Side-by-side comparison of every supplier's answer to one RFQ. */
export function useCompareQuotations(rfqId: string | undefined) {
  return useQuery({
    queryKey: b2bKeys.compare(rfqId ?? ''),
    enabled: Boolean(rfqId),
    queryFn: ({ signal }) =>
      api.get<{ quotations: QuotationDTO[] }>(
        ENDPOINTS.customer.b2b.compareQuotations(rfqId!),
        { signal },
      ),
  });
}

/**
 * Accept a quotation. This CREATES AN ORDER at the quoted price.
 *
 * NEVER RETRIED, and the caller disables its button on the first tap. A
 * retried acceptance is a second wholesale order — a second stock hold and a
 * second thing to pay for. The server deduplicates (Phase O proved accepting
 * twice yields one order); this is the client not relying on it.
 */
export function useAcceptQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { quotationId: string; shippingAddressId: string }) =>
      api.post<{ orderId: string }>(
        ENDPOINTS.customer.b2b.acceptQuotation(input.quotationId),
        { shippingAddressId: input.shippingAddressId },
      ),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

export function useCounterQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      quotationId: string;
      lines: { productId: string; quantity: number; unitPrice: number }[];
      message?: string;
    }) =>
      api.post(ENDPOINTS.customer.b2b.counterQuotation(input.quotationId), {
        lines: input.lines,
        message: input.message,
      }),
    retry: 0,
    onSuccess: (_d, variables) => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.quotation(variables.quotationId) });
    },
  });
}

export function useRejectQuotation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { quotationId: string; reason?: string }) =>
      api.post(ENDPOINTS.customer.b2b.rejectQuotation(input.quotationId), {
        reason: input.reason,
      }),
    retry: 0,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: b2bKeys.all }),
  });
}

/* ========================================================================== *
 * Orders
 * ========================================================================== */

export function useB2BOrders() {
  return useInfiniteQuery({
    queryKey: b2bKeys.orders(),
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) => {
      const envelope = await api.envelope<OrderDTO[]>(ENDPOINTS.customer.b2b.orders, {
        params: { page: pageParam, limit: 20 },
        signal,
      });
      return {
        items: envelope.data ?? [],
        page: envelope.meta?.pagination?.page ?? pageParam,
        hasNextPage: envelope.meta?.pagination?.hasNextPage ?? false,
      };
    },
    getNextPageParam: (last) => (last.hasNextPage ? last.page + 1 : undefined),
    staleTime: 15_000,
  });
}

export function useB2BOrder(orderId: string | undefined) {
  return useQuery({
    queryKey: b2bKeys.order(orderId ?? ''),
    enabled: Boolean(orderId),
    queryFn: ({ signal }) =>
      api.get<{
        order: OrderDTO;
        shipments?: unknown[];
        canCancel: boolean;
        canRequestRefund: boolean;
        canDispute: boolean;
      }>(ENDPOINTS.customer.b2b.orderById(orderId!), { signal }),
    staleTime: 10_000,
  });
}

export function useConfirmB2BDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (orderId: string) => api.post(ENDPOINTS.customer.b2b.confirmDelivery(orderId)),
    retry: 0,
    onSuccess: (_d, orderId) => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.order(orderId) });
      queryClient.invalidateQueries({ queryKey: b2bKeys.orders() });
    },
  });
}

/* ========================================================================== *
 * Conversations
 * ========================================================================== */

export function useConversations() {
  return useQuery({
    queryKey: b2bKeys.conversations(),
    queryFn: ({ signal }) =>
      api.envelope<Record<string, unknown>[]>(ENDPOINTS.customer.b2b.conversations, {
        params: { limit: 20 },
        signal,
      }),
    staleTime: 15_000,
  });
}

export function useConversation(conversationId: string | undefined) {
  return useQuery({
    queryKey: b2bKeys.conversation(conversationId ?? ''),
    enabled: Boolean(conversationId),
    queryFn: ({ signal }) =>
      api.envelope<Record<string, unknown>[]>(
        ENDPOINTS.customer.b2b.conversationMessages(conversationId!),
        { params: { limit: 50 }, signal },
      ),
    staleTime: 5_000,
  });
}

export function useSendMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { conversationId: string; body: string }) =>
      api.post(ENDPOINTS.customer.b2b.conversationMessages(input.conversationId), {
        body: input.body,
      }),
    // A retried message is a duplicate in somebody's thread.
    retry: 0,
    onSuccess: (_d, variables) => {
      queryClient.invalidateQueries({ queryKey: b2bKeys.conversation(variables.conversationId) });
      queryClient.invalidateQueries({ queryKey: b2bKeys.conversations() });
    },
  });
}

/* ========================================================================== *
 * Disputes
 * ========================================================================== */

export function useDisputes() {
  return useQuery({
    queryKey: b2bKeys.disputes(),
    queryFn: ({ signal }) =>
      api.envelope<Record<string, unknown>[]>(ENDPOINTS.customer.b2b.disputes, {
        params: { limit: 20 },
        signal,
      }),
    staleTime: 30_000,
  });
}

export function useDispute(disputeId: string | undefined) {
  return useQuery({
    queryKey: b2bKeys.dispute(disputeId ?? ''),
    enabled: Boolean(disputeId),
    queryFn: ({ signal }) =>
      api.get<{ dispute: Record<string, unknown> }>(
        ENDPOINTS.customer.b2b.disputeById(disputeId!),
        { signal },
      ),
  });
}

export function useRespondToDispute() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { disputeId: string; message: string }) =>
      api.post(ENDPOINTS.customer.b2b.disputeResponses(input.disputeId), {
        message: input.message,
      }),
    retry: 0,
    onSuccess: (_d, variables) =>
      queryClient.invalidateQueries({ queryKey: b2bKeys.dispute(variables.disputeId) }),
  });
}
