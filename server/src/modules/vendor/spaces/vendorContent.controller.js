import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import spaceBookingService from '../../../services/spaceBooking.service.js';

/**
 * The winning vendor's creative for a placement they paid for. Person 2.
 *
 * EVERY ROUTE HERE IS BEHIND PAYMENT, SERVER-SIDE.
 *
 * `assertContentEditable` refuses anything that is not PAID, and refuses a
 * booking that is cancelled, ended or whose month has already run. The vendor
 * DTO reads the same function, so the button a page hides and the rule the
 * server enforces cannot disagree — and hiding the button was never the control.
 *
 * WHAT A VENDOR CANNOT DO HERE
 * ----------------------------
 * Approve their own creative. There is no route and no schema field for it;
 * `approvalStatus` moves only through submission and a moderator's decision,
 * and `approvedContent` — the snapshot that will actually serve — is written
 * only by an approval.
 */

export const getContent = asyncHandler(async (req, res) => {
  const { booking, content, approvedContent } = await spaceBookingService.getContent(
    req.validated.params.bookingId,
    req.sellerId,
  );

  return sendSuccess(res, {
    message: 'Content fetched',
    data: {
      booking: booking.toOwnerJSON(),
      content,
      // Shown alongside the draft so a vendor revising an approved placement can
      // see what is still running while their change is reviewed.
      approvedContent,
    },
  });
});

export const updateContent = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.updateContent(
    req.validated.params.bookingId,
    req.sellerId,
    req.validated.body,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Content saved',
    data: { booking: booking.toOwnerJSON(), content: booking.content },
  });
});

export const submitContent = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.submitContent(
    req.validated.params.bookingId,
    req.sellerId,
    { actorId: req.auth.userId, req },
  );

  return sendSuccess(res, {
    message: 'Content submitted for review',
    data: { booking: booking.toOwnerJSON(), content: booking.content },
  });
});
