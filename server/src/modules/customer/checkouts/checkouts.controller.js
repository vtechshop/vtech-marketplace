import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import checkoutService from '../../../services/checkout.service.js';

/**
 * A multi-seller checkout: one basket, one payment, an order per seller.
 *
 * Every handler goes through `checkoutService`, which looks the checkout up as
 * the caller's own — another buyer's checkout is not found.
 */

/** GET /customer/checkouts/:checkoutId — the checkout and each seller's order. */
export const getCheckout = asyncHandler(async (req, res) => {
  const view = await checkoutService.viewForCustomer(req.validated.params.checkoutId, req.auth.userId);
  return sendSuccess(res, { message: 'Checkout fetched', data: view });
});

/** GET /customer/checkouts/:checkoutId/payment-options — as the SERVER sees it. */
export const getPaymentOptions = asyncHandler(async (req, res) => {
  const options = await checkoutService.paymentOptions(req.validated.params.checkoutId, req.auth.userId);
  return sendSuccess(res, { message: 'Payment options', data: options });
});

/** GET /customer/checkouts/:checkoutId/payments — every attempt, newest first. */
export const listPayments = asyncHandler(async (req, res) => {
  const payments = await checkoutService.listPayments(req.validated.params.checkoutId, req.auth.userId);
  return sendSuccess(res, { message: 'Payments fetched', data: { payments } });
});

/**
 * POST /customer/checkouts/:checkoutId/payments — open ONE payment for every
 * order still waiting. The amount is read from the orders; nothing in the body
 * sets it. It opens an attempt; only a gateway-verified result confirms orders.
 */
export const initiatePayment = asyncHandler(async (req, res) => {
  const payment = await checkoutService.initiatePayment(req.validated.params.checkoutId, req.auth.userId, {
    method: req.validated.body?.method,
    idempotencyKey: req.validated.body?.idempotencyKey,
    req,
  });
  return sendSuccess(res, {
    message: payment.reused ? 'Payment already in progress' : 'Payment initiated',
    data: { payment },
  });
});

/** POST /customer/checkouts/:checkoutId/cod — cash on delivery for every waiting order. */
export const confirmCashOnDelivery = asyncHandler(async (req, res) => {
  const { checkout, orders, changed, amountDue } = await checkoutService.confirmCashOnDelivery(
    req.validated.params.checkoutId,
    req.auth.userId,
    { req },
  );
  return sendSuccess(res, {
    message: changed ? 'Checkout confirmed for cash on delivery' : 'Checkout already confirmed for cash on delivery',
    data: {
      checkout: checkout.toCustomerJSON(),
      orders: orders.map((order) => order.toCustomerJSON()),
      amountDue,
    },
  });
});
