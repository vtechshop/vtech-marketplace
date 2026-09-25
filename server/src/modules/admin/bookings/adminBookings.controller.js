import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import spaceBookingService from '../../../services/spaceBooking.service.js';

/**
 * Placement booking oversight. Person 2.
 *
 * An administrator can see every booking: which seller holds which space for
 * which month, at what price, and where each of the three statuses stands.
 *
 * READ ONLY AT THIS STEP. There is no route that marks a booking paid, accepts
 * content or approves it — payment and moderation are later steps, and an
 * administrative shortcut past them would be exactly the thing those steps
 * exist to control.
 */

export const listBookings = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await spaceBookingService.listForAdmin(
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((booking) => booking.toAdminJSON()),
    page,
    limit,
    total,
    message: 'Placement bookings',
  });
});

export const getBooking = asyncHandler(async (req, res) => {
  const booking = await spaceBookingService.loadById(req.validated.params.bookingId);

  return sendSuccess(res, {
    message: 'Booking fetched',
    data: { booking: booking.toAdminJSON() },
  });
});
