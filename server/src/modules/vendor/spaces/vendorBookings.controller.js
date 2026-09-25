import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import spaceBookingService from '../../../services/spaceBooking.service.js';

/**
 * The winning vendor's bookings. Person 2.
 *
 * READ ONLY, AND THAT IS THE WHOLE SURFACE AT THIS STEP.
 *
 * There is no create — a booking is produced by the award, from the auction's
 * own figures, so a vendor cannot book a slot they did not win or influence the
 * price they will be asked for. There is no pay route and no content route
 * either, because neither exists yet; `canAssignContent` on every booking says
 * so explicitly rather than leaving the client to guess.
 *
 * `req.sellerId` comes from `requireSellerContext`, and every read is scoped to
 * it. Somebody else's booking answers 404 rather than 403 — a booking a vendor
 * does not hold is not theirs to learn the existence of.
 */

export const listBookings = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await spaceBookingService.listForSeller(
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((booking) => booking.toOwnerJSON()),
    page,
    limit,
    total,
    message: 'Your placement bookings',
  });
});

export const getBooking = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.getForSeller(
    req.validated.params.bookingId,
    req.sellerId,
  );

  return sendSuccess(res, {
    message: 'Booking fetched',
    data: { booking: booking.toOwnerJSON() },
  });
});
