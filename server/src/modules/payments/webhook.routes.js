import { Router } from 'express';
import { webhookLimiter } from '../../middleware/rateLimiter.js';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess } from '../../utils/ApiResponse.js';
import paymentService from '../../services/payment.service.js';
import easySplitVendorService from '../../services/easySplitVendor.service.js';
import logger from '../../config/logger.js';

/**
 * /api/v1/payments/webhook/:provider
 *
 * THE ONLY UNAUTHENTICATED WRITE SURFACE IN THE APPLICATION.
 *
 * It has no bearer token because the caller is a payment gateway, not a user.
 * What replaces authentication is a signature over the RAW request bytes,
 * checked inside the provider module before anything else happens. That check
 * is not optional and not skippable: `handleWebhook` performs it first and
 * throws 401 if it fails.
 *
 * WHY THE RAW BODY MATTERS
 * ------------------------
 * Signatures are computed over the exact bytes the gateway sent. Parsing JSON
 * and re-serialising it changes key order, whitespace and number formatting, so
 * a signature check against re-serialised JSON fails for correct requests and —
 * worse — invites someone to "fix" it by checking the parsed object instead,
 * which verifies nothing. `app.js` captures `req.rawBody` for this path only.
 *
 * WHAT THIS ENDPOINT DELIBERATELY RETURNS
 * ---------------------------------------
 * 200 for anything it successfully decided about, including a duplicate
 * delivery and an event for a payment this system does not know. Gateways
 * retry non-2xx responses, sometimes for days; answering 500 to a callback that
 * can never succeed turns one bad event into a sustained load problem. Genuine
 * failures — a bad signature, an unparseable body — still return 4xx, because
 * those the gateway operator needs to see.
 *
 * No detail is returned about WHY a signature failed. A probe must not be able
 * to learn which half of its forgery was wrong.
 */

const router = Router();

router.post(
  '/webhook/:provider',
  webhookLimiter,
  asyncHandler(async (req, res) => {
    /*
     * Cashfree sends every callback to one URL. A vendor status change is about
     * Easy Split onboarding, not a payment, and goes there (signature checked
     * there too). Every other callback is unchanged.
     */
    if (req.params.provider === 'cashfree' && req.body?.type === 'VENDOR_STATUS_UPDATE') {
      const vendorResult = await easySplitVendorService.handleStatusWebhook({
        rawBody: req.rawBody,
        headers: req.headers,
        body: req.body,
      });
      return sendSuccess(res, { message: 'Webhook received', data: vendorResult });
    }

    const result = await paymentService.handleWebhook({
      providerName: req.params.provider,
      rawBody: req.rawBody,
      headers: req.headers,
      body: req.body,
    });

    if (!result.processed) {
      // Duplicate delivery or an unknown payment. Both are "we have dealt with
      // this, stop retrying", not errors.
      logger.info('Webhook acknowledged without action', {
        provider: req.params.provider,
        reason: result.reason,
      });
    }

    return sendSuccess(res, { message: 'Webhook received', data: result });
  }),
);

export default router;
