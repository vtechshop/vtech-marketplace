import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { refuseFeeLapsedWrites } from '../../../middleware/platformFeeAccess.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as controller from './vendorBookings.controller.js';
import * as payments from './vendorPayments.controller.js';
import * as content from './vendorContent.controller.js';
import {
  bookingIdSchema,
  listVendorBookingsSchema,
  payBookingSchema,
  paymentIdSchema,
  updateContentSchema,
} from '../../spaces/spaces.validation.js';

/**
 * /api/v1/vendor/ad-bookings — what this vendor won. Person 2.
 *
 * `requireSellerContext` populates `req.sellerId`; no route here reads a seller
 * id from a request, so there is no field through which one vendor could ask
 * for another's booking.
 *
 * Reads, plus paying for what was won. Choosing CONTENT is still a later step,
 * and the absence of that route is the enforcement — not a flag on a response.
 */

const router = Router();

router.use(requireSellerContext, authorize(PERMISSIONS.SPONSORSHIP_MANAGE));
// An unpaid annual platform fee (past grace) pauses new placement work.
// Bookings already paid stay recorded and are not refunded automatically.
router.use(refuseFeeLapsedWrites);

router.get('/', validate({ query: listVendorBookingsSchema }), controller.listBookings);
/**
 * Declared BEFORE `/:bookingId`, or Express reads "payments" as a booking id.
 */
router.get('/payments/:paymentId', validate({ params: paymentIdSchema }), payments.getPayment);

router.get('/:bookingId', validate({ params: bookingIdSchema }), controller.getBooking);

/**
 * Pay for a won placement.
 *
 * The body carries a METHOD at most. The amount is the booking's own
 * `winningAmount`; there is nowhere in this schema to put a different one.
 */
router.post(
  '/:bookingId/payments',
  validate({ params: bookingIdSchema, body: payBookingSchema }),
  payments.payBooking,
);

router.get(
  '/:bookingId/payments',
  validate({ params: bookingIdSchema }),
  payments.listBookingPayments,
);

/* --- The creative. Every one of these is behind PAID, in the service. ------ */

router
  .route('/:bookingId/content')
  .get(validate({ params: bookingIdSchema }), content.getContent)
  .patch(
    validate({ params: bookingIdSchema, body: updateContentSchema }),
    content.updateContent,
  );

router.post(
  '/:bookingId/content/submit',
  validate({ params: bookingIdSchema }),
  content.submitContent,
);

export default router;
