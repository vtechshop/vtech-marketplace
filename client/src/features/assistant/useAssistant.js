import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import * as assistantApi from './assistant.api';

/**
 * "Ask AI" is for signed-in shoppers: an account that holds ORDER_READ_OWN,
 * the same permission the server checks. Nobody else is offered it.
 */
export function useCanAskAssistant() {
  const { isAuthenticated, hasPermission } = useAuth();
  return isAuthenticated && hasPermission(PERMISSIONS.ORDER_READ_OWN);
}

export const assistantKeys = { status: ['assistant', 'status'] };

export function useAssistantStatus() {
  const { user } = useAuth();
  return useQuery({
    // Per account: today's count is that person's.
    queryKey: [...assistantKeys.status, user?.id ?? null],
    queryFn: assistantApi.getAssistantStatus,
    staleTime: 60_000,
  });
}

/** The most messages sent with a question — the server's own bound. */
export const HISTORY_LIMIT = 12;
/** The longest question — the server's own bound. */
export const QUESTION_LIMIT = 1_000;

/**
 * One conversation: its messages, and asking the next question.
 *
 * Each message is `{ id, role, text, products?, orders? }`. Only `role` and
 * `text` are sent back to the server; the cards are for showing.
 */
export function useAssistantChat() {
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState([]);

  const mutation = useMutation({
    // A question is never retried by itself: each one uses up a question.
    retry: false,
    mutationFn: assistantApi.askAssistant,
    onSuccess: (data) => {
      setMessages((current) => [
        ...current,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.reply.text,
          products: data.reply.products ?? [],
          orders: data.reply.orders ?? [],
        },
      ]);
      queryClient.setQueriesData({ queryKey: assistantKeys.status }, (status) =>
        status ? { ...status, remainingToday: data.remainingToday } : status,
      );
    },
  });

  const ask = useCallback(
    (raw) => {
      const text = raw.trim().slice(0, QUESTION_LIMIT);
      if (!text || mutation.isPending) return;
      const question = { id: `u-${Date.now()}`, role: 'user', text };
      const next = [...messages, question];
      setMessages(next);
      mutation.mutate(next.slice(-HISTORY_LIMIT).map(({ role, text: body }) => ({ role, text: body })));
    },
    [messages, mutation],
  );

  /** Ask the last question again, after a failure. */
  const retry = useCallback(() => {
    if (mutation.isPending || messages.length === 0) return;
    mutation.mutate(messages.slice(-HISTORY_LIMIT).map(({ role, text }) => ({ role, text })));
  }, [messages, mutation]);

  const reset = useCallback(() => {
    setMessages([]);
    mutation.reset();
  }, [mutation]);

  return {
    messages,
    ask,
    retry,
    reset,
    isAsking: mutation.isPending,
    error: mutation.error ?? null,
  };
}
