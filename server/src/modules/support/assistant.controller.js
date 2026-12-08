import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import assistantService from '../../services/assistant/assistant.service.js';

/**
 * GET /support/assistant
 *
 * Whether "Ask AI" is switched on, how many questions the person has left
 * today, and the questions to offer someone who has not asked yet.
 */
export const getStatus = asyncHandler(async (req, res) => {
  const status = await assistantService.getStatus(req.auth.userId);
  return sendSuccess(res, { message: 'Assistant status', data: status });
});

/**
 * POST /support/assistant/messages
 *
 * Answer the person's question. The reply comes with the products and orders
 * it is about, as cards.
 */
export const ask = asyncHandler(async (req, res) => {
  const answer = await assistantService.ask(req.auth.userId, req.validated.body.messages);
  return sendSuccess(res, { message: 'Assistant reply', data: answer });
});
