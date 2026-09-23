import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import spaceBookingService from '../../../services/spaceBooking.service.js';

/**
 * Moderation of placement creative. Person 2.
 *
 * The same job the campaign review console does for the older product, behind
 * the same permission — `SPONSORSHIP_MODERATE`, which appears only in the ADMIN
 * row. No new role or permission was introduced for this.
 *
 * APPROVAL IS THE ONLY THING THAT WRITES `approvedContent`.
 *
 * That snapshot is what will serve. Taking it here, from the working copy at
 * the instant of approval, is what stops creative being swapped after review:
 * a vendor may revise whenever they like, and what RUNS stays whatever a
 * moderator last said yes to.
 */

export const listQueue = asyncHandler(async (req, res) => {
  const { approvalStatus = 'SUBMITTED', ...rest } = req.validated.query;

  const { items, total, page, limit } = await spaceBookingService.listForAdmin({
    ...rest,
    approvalStatus,
    // Only a paid placement can have creative worth reviewing.
    paymentStatus: 'PAID',
  });

  return sendPaginated(res, {
    items: items.map((booking) => ({
      ...booking.toAdminJSON(),
      content: booking.content ?? null,
      approvedContent: booking.approvedContent ?? null,
    })),
    page,
    limit,
    total,
    message: 'Creative awaiting review',
  });
});

export const getContent = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.loadById(req.validated.params.bookingId);

  return sendSuccess(res, {
    message: 'Creative fetched',
    data: {
      booking: booking.toAdminJSON(),
      content: booking.content ?? null,
      approvedContent: booking.approvedContent ?? null,
    },
  });
});

export const approveContent = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.approveContent(req.validated.params.bookingId, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Creative approved',
    data: { booking: booking.toAdminJSON(), approvedContent: booking.approvedContent },
  });
});

export const rejectContent = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.rejectContent(req.validated.params.bookingId, {
    actorId: req.auth.userId,
    reason: req.validated.body.reason,
    req,
  });

  return sendSuccess(res, {
    message: 'Creative rejected',
    data: { booking: booking.toAdminJSON() },
  });
});
