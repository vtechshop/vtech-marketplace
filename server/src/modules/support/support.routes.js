import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { HTTP_STATUS, ERROR_CODES } from '../../constants/httpStatus.js';
import * as assistant from './assistant.controller.js';
import { askSchema } from './assistant.validation.js';

/**
 * /support — help for shoppers.
 *
 * "Ask AI" is for signed-in CUSTOMERS: `ORDER_READ_OWN` is what a shopper
 * account holds, and the assistant reads that person's own orders.
 *
 * Two limits: the daily allowance (in the service, kept in the database) and
 * this burst limit, keyed by the signed-in person, so a script cannot spend a
 * day's allowance — or the model's quota — in seconds.
 */
const router = Router();

const askBurstLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 8,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `assistant:${req.auth.userId}`,
  handler: (_req, res) =>
    res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      success: false,
      message: 'Too many questions at once. Please wait a moment.',
      code: ERROR_CODES.RATE_LIMITED,
    }),
});

router.use('/assistant', authenticate, authorize(PERMISSIONS.ORDER_READ_OWN));

router.get('/assistant', assistant.getStatus);
router.post('/assistant/messages', askBurstLimiter, validate({ body: askSchema }), assistant.ask);

export default router;
