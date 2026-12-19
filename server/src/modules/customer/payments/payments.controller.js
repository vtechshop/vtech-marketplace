import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import paymentService from '../../../services/payment.service.js';
import orderService from '../../../services/order.service.js';
import { assertCanPayOrder } from '../../../services/businessBuyerAccess.service.js';

/**
 * Customer payment HTTP layer.
 *
 * OWNERSHIP IS STRUCTURAL, AS EVERYWHERE ELSE IN THIS CODEBASE
 * -----------------------------------------------------------
 * No handler below reads a customer id from the request. Order access goes
 * through `orderService.getForCustomer(id, req.auth.userId)` and payment access
 * through `paymentService.loadPayment(id, { customerId: req.auth.userId })`,
 * both of which scope the QUERY rather than fetching and then comparing. Another
 * customer's payment is not found — a 403 would confirm the id exists, which is
 * all an attacker needs to enumerate them.
 *
 * The response is always `paymentService.customerView()` — `toCustomerJSON()`
 * plus `checkout` — never the Mongoose document. A buyer has no business seeing
 * the provider payment id, the idempotency key or the seller list, and a raw
 * document would hand them all. The gateway's order id reaches them only inside
 * `checkout`, for a live attempt, because the gateway's own checkout cannot
 * open without it.
 */

/** POST /customer/payments — open an attempt for one of your own orders. */
export const initiatePayment = asyncHandler(async (req, res) => {
  const { orderId, method, idempotencyKey } = req.validated.body;

  // Ownership check and the source of the amount, in one call.
  const order = await orderService.getForCustomer(orderId, req.auth.userId);

  // Phase 3: a wholesale order is paid by an approved business buyer, or for
  // an order exempted by migration 031. Retail orders are not affected, and
  // nothing in the payment service or the gateway configuration changes.
  await assertCanPayOrder(order, req.auth.userId);

  const result = await paymentService.initiate({ order, method, idempotencyKey, req });

  return sendSuccess(res, {
    message: result.reused ? 'Payment already in progress' : 'Payment initiated',
    data: { payment: result },
  });
});

/**
 * POST /customer/payments/:paymentId/verify
 *
 * The browser comes back from the gateway and says "I think this worked". This
 * endpoint does not take its word for it: the payload goes to the provider to
 * be checked, and only the provider's answer moves the order.
 */
export const verifyPayment = asyncHandler(async (req, res) => {
  const result = await paymentService.verify({
    paymentId: req.validated.params.paymentId,
    providerPayload: req.validated.body.providerPayload,
    customerId: req.auth.userId,
    req,
  });

  const payment = await paymentService.loadPayment(req.validated.params.paymentId, {
    customerId: req.auth.userId,
  });

  /**
   * `verified: false` changes nothing (payment.service verify): the attempt is
   * exactly as it was, and the screen keeps asking `GET /customer/payments/:id`
   * for the settled truth. `reason` is a short code; never a signature, never a
   * provider payload.
   */
  let message = 'Payment verified';
  if (!result.verified) {
    message = result.rejected
      ? 'The payment response could not be verified. Nothing has changed.'
      : 'The payment has not been confirmed yet. Nothing has changed.';
  }

  return sendSuccess(res, {
    message,
    data: {
      verified: result.verified,
      reason: result.reason ?? null,
      payment: await paymentService.customerView(payment),
    },
  });
});

/** POST /customer/payments/:paymentId/cancel — abandon an attempt. */
export const cancelPayment = asyncHandler(async (req, res) => {
  await paymentService.cancel({
    paymentId: req.validated.params.paymentId,
    customerId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  const payment = await paymentService.loadPayment(req.validated.params.paymentId, {
    customerId: req.auth.userId,
  });

  return sendSuccess(res, {
    message: 'Payment cancelled',
    data: { payment: await paymentService.customerView(payment) },
  });
});

/**
 * GET /customer/payments/:paymentId
 *
 * The endpoint the payment screen polls. Backend is the source of truth, so a
 * refreshed or reopened tab asks here rather than trusting anything it kept.
 */
export const getPayment = asyncHandler(async (req, res) => {
  const payment = await paymentService.loadPayment(req.validated.params.paymentId, {
    customerId: req.auth.userId,
  });

  // A live attempt carries `checkout`, so a refreshed tab or a reopened app
  // can open the gateway's checkout again for the SAME attempt.
  return sendSuccess(res, { message: 'Payment fetched', data: { payment: await paymentService.customerView(payment) } });
});

/** GET /customer/payments */
export const listPayments = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await paymentService.listForCustomer(
    req.auth.userId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: await Promise.all(items.map((payment) => paymentService.customerView(payment))),
    page,
    limit,
    total,
    message: 'Payments fetched',
  });
});
