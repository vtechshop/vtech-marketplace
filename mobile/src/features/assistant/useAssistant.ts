import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';

/**
 * ==========================================================================
 *  "ASK AI" — the server's support assistant, as the website uses it
 * ==========================================================================
 *
 * The same endpoints and the same rules as `client/src/features/assistant`:
 * for signed-in shoppers (an account holding `order:read:own`, which the server
 * checks), the conversation kept HERE and sent with each question — the
 * server keeps none of it — and a question never retried by itself, because
 * each one uses up one of the day's.
 */

const ORDER_READ_OWN = 'order:read:own';

/** The server's own bounds. */
export const HISTORY_LIMIT = 12;
export const QUESTION_LIMIT = 1_000;
/** A question can take the model several lookups. */
export const ASK_TIMEOUT_MS = 90_000;

export interface AssistantStatus {
  enabled: boolean;
  dailyLimit: number;
  remainingToday: number;
  suggestions: string[];
}

export interface AssistantProductCard {
  id: string;
  name: string;
  brand: string | null;
  image: string | null;
  price: number | null;
  mrp: number | null;
  currency: string;
}

export interface AssistantOrderCard {
  id: string;
  orderNumber: string;
  channel: string;
  status: string;
  placedAt: string | null;
  grandTotal: number | null;
  currency: string;
  itemCount: number;
}

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  products?: AssistantProductCard[];
  orders?: AssistantOrderCard[];
}

interface AskAnswer {
  reply: { text: string; products: AssistantProductCard[]; orders: AssistantOrderCard[] };
  remainingToday: number;
}

/** Only signed-in shoppers are offered it — the permission the server checks. */
export function useCanAskAssistant(): boolean {
  const { isAuthenticated, user } = useAuth();
  return Boolean(isAuthenticated && user?.permissions?.includes(ORDER_READ_OWN));
}

export const assistantKeys = { status: ['assistant', 'status'] as const };

export function useAssistantStatus(enabled = true) {
  const { user } = useAuth();
  return useQuery({
    // Per account: today's count is that person's.
    queryKey: [...assistantKeys.status, user?.id ?? null],
    queryFn: ({ signal }) => api.get<AssistantStatus>(ENDPOINTS.support.assistant, { signal }),
    enabled,
    staleTime: 60_000,
  });
}

const toWire = (messages: AssistantMessage[]) =>
  messages.slice(-HISTORY_LIMIT).map(({ role, text }) => ({ role, text }));

const NO_MESSAGES: AssistantMessage[] = [];

/**
 * One conversation: its messages, and asking the next question.
 *
 * It belongs to ONE account (`ownerId`): when somebody else is signed in, it is
 * empty for them, and their first question starts a new one.
 */
export function useAssistantChat(ownerId: string | null) {
  const queryClient = useQueryClient();
  const [conversation, setConversation] = useState<{ owner: string | null; messages: AssistantMessage[] }>({
    owner: ownerId,
    messages: [],
  });
  const messages = useMemo(
    () => (conversation.owner === ownerId ? conversation.messages : NO_MESSAGES),
    [conversation, ownerId],
  );

  const mutation = useMutation({
    retry: 0,
    mutationFn: (wire: { role: string; text: string }[]) =>
      api.post<AskAnswer>(ENDPOINTS.support.assistantMessages, { messages: wire }, { timeout: ASK_TIMEOUT_MS }),
    onSuccess: (data, _wire, context: { owner: string | null } | undefined) => {
      setConversation((current) =>
        // An answer that arrives after the account changed belongs to nobody here.
        current.owner !== context?.owner
          ? current
          : {
              owner: current.owner,
              messages: [
                ...current.messages,
                {
                  id: `a-${Date.now()}`,
                  role: 'assistant',
                  text: data.reply.text,
                  products: data.reply.products ?? [],
                  orders: data.reply.orders ?? [],
                },
              ],
            },
      );
      queryClient.setQueriesData<AssistantStatus>({ queryKey: assistantKeys.status }, (status) =>
        status ? { ...status, remainingToday: data.remainingToday } : status,
      );
    },
    onMutate: () => ({ owner: ownerId }),
  });

  const ask = useCallback(
    (raw: string) => {
      const text = raw.trim().slice(0, QUESTION_LIMIT);
      if (!text || mutation.isPending) return;
      const next: AssistantMessage[] = [...messages, { id: `u-${Date.now()}`, role: 'user', text }];
      setConversation({ owner: ownerId, messages: next });
      mutation.mutate(toWire(next));
    },
    [messages, mutation, ownerId],
  );

  /** Ask the last question again, after a failure. */
  const retry = useCallback(() => {
    if (mutation.isPending || messages.length === 0) return;
    mutation.mutate(toWire(messages));
  }, [messages, mutation]);

  const reset = useCallback(() => {
    setConversation({ owner: ownerId, messages: [] });
    mutation.reset();
  }, [mutation, ownerId]);

  return {
    messages,
    ask,
    retry,
    reset,
    isAsking: mutation.isPending,
    // A failure belongs to the conversation it happened in.
    error: conversation.owner === ownerId ? (mutation.error ?? null) : null,
  };
}

export type AssistantChat = ReturnType<typeof useAssistantChat>;
