import env from '../../config/env.js';
import logger from '../../config/logger.js';
import { GEMINI_ENDPOINT } from '../aiReview/gemini.provider.js';

/**
 * ==========================================================================
 *  THE MODELS BEHIND "ASK AI"
 * ==========================================================================
 *
 * A provider takes one step of a conversation and answers with either the
 * lookups it wants made (`calls`) or its reply (`text`):
 *
 *   generate({ systemInstruction, contents, tools, allowTools, timeoutMs })
 *     -> { ok: true, content, calls: [{ id, name, args }], text }
 *      | { ok: false, code, retryable }
 *
 * `contents` is Gemini's own conversation format; `content` is the model's turn
 * exactly as it came back, to be appended unchanged (it can carry signatures
 * the next request must return).
 *
 * WHAT IS NEVER WRITTEN ANYWHERE: the question, the tool results, the model's
 * answer and the key. A failure is logged as a code and at most an HTTP status.
 */

export const ASSISTANT_ERRORS = Object.freeze({
  NOT_AVAILABLE: 'ASSISTANT_PROVIDER_NOT_AVAILABLE',
  TIMEOUT: 'ASSISTANT_TIMEOUT',
  UNAVAILABLE: 'ASSISTANT_PROVIDER_UNAVAILABLE',
  RATE_LIMITED: 'ASSISTANT_PROVIDER_RATE_LIMITED',
  AUTH_FAILED: 'ASSISTANT_PROVIDER_AUTH_FAILED',
  BAD_REQUEST: 'ASSISTANT_PROVIDER_BAD_REQUEST',
  BLOCKED: 'ASSISTANT_PROVIDER_BLOCKED',
  MALFORMED: 'ASSISTANT_MALFORMED_RESPONSE',
});

/** Gemini's own safety filter declined to answer. */
const BLOCKED_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'OTHER']);

const failure = (code, retryable) => ({ ok: false, code, retryable });

function classifyStatus(status) {
  if (status === 429) return failure(ASSISTANT_ERRORS.RATE_LIMITED, true);
  if (status === 401 || status === 403) return failure(ASSISTANT_ERRORS.AUTH_FAILED, false);
  if (status >= 500 || status === 408) return failure(ASSISTANT_ERRORS.UNAVAILABLE, true);
  return failure(ASSISTANT_ERRORS.BAD_REQUEST, false);
}

/** Read one `generateContent` answer down to its calls and its text. */
export function parseTurn(body) {
  if (!body || typeof body !== 'object') return failure(ASSISTANT_ERRORS.MALFORMED, true);
  if (body.promptFeedback?.blockReason) return failure(ASSISTANT_ERRORS.BLOCKED, false);

  const candidate = Array.isArray(body.candidates) ? body.candidates[0] : null;
  if (!candidate) return failure(ASSISTANT_ERRORS.MALFORMED, true);
  if (BLOCKED_REASONS.has(candidate.finishReason)) return failure(ASSISTANT_ERRORS.BLOCKED, false);

  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : null;
  if (!parts) return failure(ASSISTANT_ERRORS.MALFORMED, true);

  const calls = parts
    .filter((part) => part?.functionCall && typeof part.functionCall.name === 'string')
    .map((part) => ({
      id: part.functionCall.id ?? null,
      name: part.functionCall.name,
      args: part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
    }));
  // Thoughts, where a model sends them, are its working — never the reply.
  const text = parts
    .filter((part) => typeof part?.text === 'string' && !part.thought)
    .map((part) => part.text)
    .join('')
    .trim();

  if (calls.length === 0 && !text) return failure(ASSISTANT_ERRORS.MALFORMED, true);
  return { ok: true, content: { role: 'model', parts }, calls, text };
}

export const geminiAssistant = Object.freeze({
  name: 'gemini',
  async generate({ systemInstruction, contents, tools, allowTools = true, timeoutMs = env.AI_ASSISTANT_TIMEOUT_MS }) {
    const key = env.GEMINI_API_KEY;
    if (!key) return failure(ASSISTANT_ERRORS.NOT_AVAILABLE, false);

    const model = env.GEMINI_MODEL || 'gemini-3.6-flash';
    const url = `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      tools: [{ functionDeclarations: tools }],
      // On the last step the model must answer with what it has.
      toolConfig: { functionCallingConfig: { mode: allowTools ? 'AUTO' : 'NONE' } },
      generationConfig: { maxOutputTokens: 4096 },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await globalThis.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
      });
    } catch (error) {
      const timedOut = error?.name === 'AbortError' || controller.signal.aborted;
      const code = timedOut ? ASSISTANT_ERRORS.TIMEOUT : ASSISTANT_ERRORS.UNAVAILABLE;
      logger.warn('Assistant request did not complete', { code });
      return failure(code, true);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      // Read only to release the connection; never kept or logged.
      await response.text?.().catch(() => {});
      const classified = classifyStatus(response.status);
      logger.warn('Assistant request was refused', { code: classified.code, status: response.status });
      return classified;
    }

    let json;
    try {
      json = await response.json();
    } catch {
      return failure(ASSISTANT_ERRORS.MALFORMED, true);
    }

    const turn = parseTurn(json);
    if (!turn.ok) logger.warn('Assistant answer was not usable', { code: turn.code });
    return turn;
  },
});

/* ========================================================================== *
 * The offline stand-in
 * ========================================================================== */

const lastUserText = (contents) =>
  [...contents].reverse().find((entry) => entry.role === 'user' && entry.parts.some((part) => typeof part.text === 'string'))
    ?.parts.map((part) => part.text ?? '').join('') ?? '';

const responsesSoFar = (contents) =>
  contents.flatMap((entry) => entry.parts.filter((part) => part.functionResponse).map((part) => part.functionResponse));

/** What the stand-in looks up for a question: decided by plain words, so a test can predict it. */
export function mockLookupFor(question) {
  const orderNumber = question.match(/\bORD-[A-Z0-9]+-[A-Z0-9]+\b/i)?.[0];
  if (orderNumber) return { name: 'get_my_order', args: { orderNumber } };
  if (/\border/i.test(question)) return { name: 'list_my_orders', args: {} };
  if (/\b(refund|return|cancel)/i.test(question)) return { name: 'read_policy', args: { policy: 'refund' } };
  if (/\b(deliver|shipping)/i.test(question)) return { name: 'read_policy', args: { policy: 'shipping' } };
  if (/\b(deals?|offers?|discounts?)\b/i.test(question)) return { name: 'list_products', args: { list: 'top_deals' } };
  if (/\bnew arrivals?\b/i.test(question)) return { name: 'list_products', args: { list: 'new_arrivals' } };
  const details = question.match(/^\s*(?:details|specifications|specs|warranty|features)\s+(?:of|for)\s+(.+)$/i);
  if (details) return { name: 'get_product_details', args: { name: details[1].slice(0, 60) } };
  if (/\bcategor/i.test(question)) return { name: 'list_categories', args: {} };
  return { name: 'search_products', args: { query: question.slice(0, 60) } };
}

/** The stand-in's reply, read straight off what the lookup returned. */
function mockReply(response) {
  const result = response?.response?.result ?? {};
  switch (response?.name) {
    case 'search_products':
      return result.total
        ? `I found ${result.total} matching ${result.total === 1 ? 'product' : 'products'}: ${result.products.map((product) => `${product.name} at ${product.price}`).join('; ')}.`
        : 'I could not find a product matching that. Try other words, or contact support.';
    case 'list_my_orders':
      return result.orders?.length
        ? `You have ${result.orders.length} recent ${result.orders.length === 1 ? 'order' : 'orders'}. The latest, ${result.orders[0].orderNumber}, is ${result.orders[0].status}.`
        : 'You have no orders yet.';
    case 'get_my_order':
      return result.found
        ? `Order ${result.order.orderNumber} is ${result.order.status}.`
        : 'I could not find an order with that number in your account.';
    case 'read_policy':
      return `From the ${result.title}: ${String(result.text ?? '').split('\n\n')[1] ?? ''}`.slice(0, 600);
    case 'list_products':
      return result.products?.length
        ? `${result.list === 'top_deals' ? 'Top deals' : 'Here they are'}: ${result.products.map((product) => `${product.name} at ${product.price}${product.discountPercent ? ` (${product.discountPercent}% off)` : ''}`).join('; ')}.`
        : 'There are no products in that list right now.';
    case 'get_product_details':
      return result.found
        ? `${result.product.name} is ${result.product.price}. Warranty: ${result.product.warranty}. ${result.product.specifications.join('; ')}`.trim()
        : 'I could not find that product.';
    case 'list_categories':
      return `The categories are: ${(result.categories ?? []).map((category) => category.name).join(', ')}.`;
    default:
      return 'I can help with products, your orders and our policies.';
  }
}

/**
 * Deterministic and offline: one lookup chosen by plain words, then a reply
 * built from its result. For development and tests — refused in production.
 */
export const mockAssistant = Object.freeze({
  name: 'mock',
  async generate({ contents, allowTools = true }) {
    const responses = responsesSoFar(contents);
    if (responses.length === 0 && allowTools) {
      const call = { id: 'mock-call-1', ...mockLookupFor(lastUserText(contents)) };
      return {
        ok: true,
        content: { role: 'model', parts: [{ functionCall: call }] },
        calls: [call],
        text: '',
      };
    }
    const text = mockReply(responses[responses.length - 1]);
    return { ok: true, content: { role: 'model', parts: [{ text }] }, calls: [], text };
  },
});

const PROVIDERS = Object.freeze({ mock: mockAssistant, gemini: geminiAssistant });

/** The assistant for a configured name, or null when it is off. */
export function assistantProviderFor(name) {
  return PROVIDERS[name] ?? null;
}
