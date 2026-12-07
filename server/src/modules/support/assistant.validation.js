import { z } from 'zod';
import { ASSISTANT_LIMITS } from '../../services/assistant/assistant.service.js';

/**
 * One question to "Ask AI": the conversation so far, ending with the question.
 *
 * The conversation is the person's own, kept by their app and sent back each
 * time — the server keeps none of it. It is bounded so a client cannot turn one
 * question into a very large (and expensive) request.
 */
const message = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(ASSISTANT_LIMITS.messageLength),
});

export const askSchema = z.object({
  messages: z
    .array(message)
    .min(1)
    .max(ASSISTANT_LIMITS.history)
    .refine((messages) => messages[messages.length - 1]?.role === 'user', {
      message: 'The last message must be the question',
    }),
});
