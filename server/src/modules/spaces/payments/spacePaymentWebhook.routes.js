import { Router } from 'express';
import { webhookLimiter } from '../../../middleware/rateLimiter.js';
import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import adPaymentService from '../../../services/adPayment.service.js';
import logger from '../../../config/logger.js';

/**
 * /api/v1/ad-space/payments/webhook/:provider
 *
 * UNAUTHENTICATED, AND AUTHENTICATED BY SIGNATURE INSTEAD — the same trade the
 * order webhook makes next door, for the same reason: the caller is a payment
 * gateway, not a user. `handleWebhook` verifies the signature over the RAW
 * bytes before reading a single field for meaning.
 *
 * WHY THE PATH LOOKS LIKE THIS
 * ----------------------------
 * `app.js` captures `req.rawBody` only for URLs matching `/payments/webhook/`,
 * and deliberately so — retaining a copy of every request body would double the
 * memory cost of every upload. Mounting at `/ad-space/payments/webhook/` puts
 * this route inside that existing rule rather than widening it, so no shared
 * middleware changed to add a second webhook.
 *
 * SEPARATE FROM THE ORDER WEBHOOK, DELIBERATELY
 * ---------------------------------------------
 * The two resolve different collections. Sharing one endpoint would mean every
 * callback searching both, and an ambiguous provider id settling the wrong
 * thing. A gateway is configured with one URL per product.
 *
 * RETURNS 200 for anything it successfully decided about, including a duplicate
 * delivery and an event for a payment this system does not know — gateways
 * retry non-2xx for days, and answering 500 to a callback that can never
 * succeed turns one bad event into sustained load. A bad signature is still a
 * 401, with no detail about which half of a forgery was wrong.
 */

const router = Router();

router.post(
  '/webhook/:provider',
  webhookLimiter,
  asyncHandler(async (req, res) => {
    const result = await adPaymentService.handleWebhook({
      providerName: req.params.provider,
      rawBody: req.rawBody,
      headers: req.headers,
      body: req.body,
    });

    if (!result.processed) {
      logger.info('Placement payment webhook acknowledged without action', {
        provider: req.params.provider,
        reason: result.reason,
      });
    }

    return sendSuccess(res, { message: 'Webhook received', data: result });
  }),
);

export default router;
