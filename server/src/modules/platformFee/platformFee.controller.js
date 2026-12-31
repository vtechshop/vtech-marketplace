import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../utils/ApiResponse.js';
import logger from '../../config/logger.js';
import platformFeeService from '../../services/platformFee.service.js';

/* ========================================================================== *
 * Vendor — /api/v1/vendor/platform-fee
 * ========================================================================== */

export const getOverview = asyncHandler(async (req, res) => {
  const data = await platformFeeService.overviewForSeller(req.seller);
  if (data.openPayment) {
    const open = await platformFeeService.getForSeller(data.openPayment.id, req.sellerId);
    data.checkout = platformFeeService.checkoutFor(open);
  } else {
    data.checkout = null;
  }
  return sendSuccess(res, { message: 'Annual platform fee', data });
});

export const pay = asyncHandler(async (req, res) => {
  const { payment, reused } = await platformFeeService.initiate(req.seller, {
    actorId: req.auth.userId,
    acceptTerms: req.validated.body.acceptTerms,
    termsVersion: req.validated.body.termsVersion,
    method: req.validated.body.method,
    req,
  });
  return sendCreated(res, {
    message: reused ? 'Payment already in progress' : 'Payment started',
    data: { payment: payment.toOwnerJSON(), checkout: platformFeeService.checkoutFor(payment), reused },
  });
});

export const getPayment = asyncHandler(async (req, res) => {
  const payment = await platformFeeService.getForSeller(req.validated.params.paymentId, req.sellerId);
  return sendSuccess(res, {
    message: 'Platform fee payment',
    data: { payment: payment.toOwnerJSON(), checkout: platformFeeService.checkoutFor(payment) },
  });
});

export const verifyPayment = asyncHandler(async (req, res) => {
  const { payment, changed } = await platformFeeService.verify(req.validated.params.paymentId, req.seller, {
    providerPayload: req.validated.body?.providerPayload ?? {},
    req,
  });
  const { state } = await platformFeeService.stateFor(req.seller, { fresh: true });
  return sendSuccess(res, {
    message: 'Platform fee payment checked',
    data: { payment: payment.toOwnerJSON(), changed, fee: platformFeeService.stateView(state) },
  });
});

/* ========================================================================== *
 * Webhook — /api/v1/vendor-fees/payments/webhook/:provider
 * ========================================================================== */

export const webhook = asyncHandler(async (req, res) => {
  const result = await platformFeeService.handleWebhook({
    providerName: req.params.provider,
    rawBody: req.rawBody,
    headers: req.headers,
    body: req.body,
  });
  if (!result.processed) {
    logger.info('Platform fee webhook acknowledged without action', {
      provider: req.params.provider,
      reason: result.reason,
    });
  }
  // Only the outcome: nothing about the seller or their period.
  return sendSuccess(res, {
    message: 'Webhook received',
    data: { processed: Boolean(result.processed), reason: result.reason ?? null, status: result.status ?? null },
  });
});

/* ========================================================================== *
 * Admin — /api/v1/admin/platform-fee
 * ========================================================================== */

export const adminGetSettings = asyncHandler(async (_req, res) => {
  return sendSuccess(res, { message: 'Platform fee settings', data: { settings: await platformFeeService.getSettings() } });
});

export const adminUpdateSettings = asyncHandler(async (req, res) => {
  const settings = await platformFeeService.updateSettings(req.validated.body, { actorId: req.auth.userId, req });
  return sendSuccess(res, { message: 'Platform fee settings updated', data: { settings } });
});

export const adminListSellers = asyncHandler(async (req, res) => {
  return sendSuccess(res, { message: 'Sellers and their platform fee', data: await platformFeeService.listSellers(req.validated.query) });
});

export const adminGetSeller = asyncHandler(async (req, res) => {
  return sendSuccess(res, {
    message: 'Seller platform fee',
    data: await platformFeeService.adminSellerDetail(req.validated.params.sellerId),
  });
});

export const adminWaive = asyncHandler(async (req, res) => {
  const data = await platformFeeService.waive(req.validated.params.sellerId, {
    ...req.validated.body,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: req.validated.body.until ? 'Platform fee waived' : 'Waiver cleared', data });
});

export const adminExtend = asyncHandler(async (req, res) => {
  const data = await platformFeeService.extend(req.validated.params.sellerId, {
    ...req.validated.body,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: 'Platform fee extended', data });
});

export const adminSetFirstDue = asyncHandler(async (req, res) => {
  const data = await platformFeeService.setFirstDue(req.validated.params.sellerId, {
    ...req.validated.body,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, { message: 'First due date updated', data });
});

export const adminListPayments = asyncHandler(async (req, res) => {
  return sendSuccess(res, { message: 'Platform fee payments', data: await platformFeeService.listPayments(req.validated.query) });
});

export const adminRefund = asyncHandler(async (req, res) => {
  const { payment, refunded, periodTakenBack } = await platformFeeService.refundDetailed(req.validated.params.paymentId, {
    reason: req.validated.body.reason,
    actorId: req.auth.userId,
    req,
  });
  return sendSuccess(res, {
    message: refunded ? 'Platform fee refunded' : 'This payment was already refunded',
    data: { payment: payment.toAdminJSON(), refunded, periodTakenBack: Boolean(periodTakenBack) },
  });
});

export const adminRevenue = asyncHandler(async (req, res) => {
  return sendSuccess(res, { message: 'Platform fee revenue', data: { revenue: await platformFeeService.revenue(req.validated.query) } });
});
