import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import paymentService from '../../../services/payment.service.js';
import Payment from '../../../models/Payment.js';
import PaymentGroup from '../../../models/PaymentGroup.js';

/**
 * Administrative payment surface. Person 2.
 *
 * WHY REFUNDS LIVE HERE AND NOT UNDER /customer
 * ---------------------------------------------
 * A refund moves money out of the business. Letting the party who receives it
 * trigger it is the wrong shape regardless of what checks sit in front — the
 * decision belongs to whoever is accountable for the money. A customer asks for
 * a refund through a return or a dispute; an administrator issues it.
 *
 * WHAT AN ADMIN STILL CANNOT DO
 * -----------------------------
 * Set a status, set an amount, or mark a payment paid. `refund` recomputes the
 * refundable balance from the STORED paid amount inside a transaction and
 * refuses anything above it; there is no "adjust" endpoint, because a
 * correction to a financial record is another record, never an edit.
 *
 * `toAdminJSON()` exposes reconciliation handles (the gateway ids, the
 * idempotency key, the status history). It exposes no gateway credentials,
 * no webhook secret and no signature — those are never stored in the first
 * place, so there is nothing here to leak.
 */

/**
 * One payment for an administrator. A part of a multi-seller checkout's
 * payment holds no gateway id of its own — the ONE attempt at the gateway does
 * — so that attempt's handles come with it (`paymentGroup`), else null.
 */
async function adminView(payment) {
  const view = payment.toAdminJSON();
  if (!payment.paymentGroup) return { ...view, paymentGroup: null };
  const group = await PaymentGroup.findById(payment.paymentGroup);
  return { ...view, paymentGroup: group ? group.toAdminJSON() : null };
}

/** GET /admin/payments */
export const listPayments = asyncHandler(async (req, res) => {
  const { page, limit, status, orderId } = req.validated.query;

  const filter = {};
  if (status) filter.status = status;
  if (orderId) filter.order = orderId;

  const [items, total] = await Promise.all([
    Payment.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Payment.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    items: items.map((payment) => payment.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Payments fetched',
  });
});

/** GET /admin/payments/:paymentId */
export const getPayment = asyncHandler(async (req, res) => {
  const payment = await paymentService.loadPayment(req.validated.params.paymentId);
  return sendSuccess(res, { message: 'Payment fetched', data: { payment: await adminView(payment) } });
});

/**
 * POST /admin/payments/:paymentId/refund
 *
 * `idempotencyKey` is REQUIRED, not optional. A refund is the one operation
 * where a retried request costs real money, so the caller has to name the
 * attempt; sending the same key twice returns the first refund rather than
 * issuing a second.
 */
export const refundPayment = asyncHandler(async (req, res) => {
  const result = await paymentService.refund({
    paymentId: req.validated.params.paymentId,
    amount: req.validated.body.amount,
    reason: req.validated.body.reason,
    idempotencyKey: req.validated.body.idempotencyKey,
    actorId: req.auth.userId,
    req,
  });

  const payment = await paymentService.loadPayment(req.validated.params.paymentId);

  return sendSuccess(res, {
    message: result.duplicate
      ? 'Refund already requested for this key'
      : result.pending
        ? 'Refund sent to the payment provider; awaiting its confirmation'
        : 'Refund issued',
    data: { refund: result, payment: await adminView(payment) },
  });
});
