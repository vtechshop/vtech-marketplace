import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../../utils/ApiResponse.js';
import adPaymentService from '../../../services/adPayment.service.js';

/**
 * The winning vendor pays for their placement. Person 2.
 *
 * THE REQUEST CARRIES A METHOD AND NOTHING ELSE.
 *
 * Not an amount — that comes from the booking's `winningAmount`, which came
 * from the winning bid. Not a status: nothing a client sends can mark a payment
 * settled, because only a signature-verified webhook does that. The booking id
 * is in the path and the payer is the session, so there is no field through
 * which one vendor could pay from, or for, another.
 */

export const payBooking = asyncHandler(async (req, res) => {
  const { payment, reused } = await adPaymentService.initiate(
    req.validated.params.bookingId,
    req.sellerId,
    { method: req.validated.body.method, actorId: req.auth.userId, req },
  );

  return sendCreated(res, {
    // A second click returns the attempt already open rather than a second one.
    message: reused ? 'Payment already in progress' : 'Payment started',
    data: { payment: payment.toOwnerJSON(), reused },
  });
});

/** The attempts on one of the caller's own bookings. */
export const listBookingPayments = asyncHandler(async (req, res) => {
  const payments = await adPaymentService.listForBooking(
    req.validated.params.bookingId,
    req.sellerId,
  );

  return sendSuccess(res, {
    message: 'Payments',
    data: { payments: payments.map((payment) => payment.toOwnerJSON()) },
  });
});

/**
 * Poll one attempt.
 *
 * What a browser returning from a gateway uses. It READS the outcome the
 * webhook decided; it cannot assert one.
 */
export const getPayment = asyncHandler(async (req, res) => {
  const payment = await adPaymentService.getForSeller(
    req.validated.params.paymentId,
    req.sellerId,
  );

  return sendSuccess(res, {
    message: 'Payment fetched',
    data: { payment: payment.toOwnerJSON() },
  });
});
