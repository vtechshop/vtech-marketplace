import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * "Ask AI" — the server's support assistant.
 *
 * The conversation is kept HERE, in the page, and sent with each question; the
 * server keeps none of it. A question can take the model several lookups, so
 * it is given longer than an ordinary request.
 */
export const ASK_TIMEOUT_MS = 90_000;

export function getAssistantStatus() {
  return api.get(ENDPOINTS.support.assistant);
}

/** @param {{ role: 'user'|'assistant', text: string }[]} messages ending with the question */
export function askAssistant(messages) {
  return api.post(ENDPOINTS.support.assistantMessages, { messages }, { timeout: ASK_TIMEOUT_MS });
}
