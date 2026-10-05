import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import adPaymentService from '../../../services/adPayment.service.js';

/**
 * Sponsored placement payments, for an administrator.
 *
 * Reading them, and sending one back. The refund existed as a service function
 * with nothing in front of it: a payment captured for a placement that had been
 * released, or for an auction that had to be withdrawn, could not be returned
 * through the application at all.
 *
 * The controller passes on the payment id from the URL and a reason. Everything
 * the refund is FOR — the amount, the provider, the gateway's own id — is read
 * from the payment by the service.
 */

export const listPayments = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await adPaymentService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: items.map((payment) => payment.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Placement payments',
  });
});

export const refundPayment = asyncHandler(async (req, res) => {
  const { payment, refunded } = await adPaymentService.refundDetailed(req.validated.params.paymentId, {
    reason: req.validated.body.reason,
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: refunded ? 'Refund issued' : 'This payment had already been refunded',
    data: { refunded, payment: payment.toAdminJSON() },
  });
});
