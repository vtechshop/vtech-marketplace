import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { authLimiter } from '../../middleware/rateLimiter.js';
import * as authController from './auth.controller.js';
import { registerSchema, loginSchema, changePasswordSchema } from './auth.validation.js';

/**
 * /api/v1/auth
 *
 * Credential endpoints sit behind the strict `authLimiter`; session endpoints
 * inherit the global limiter only.
 */

const router = Router();

router.post('/register', authLimiter, validate({ body: registerSchema }), authController.register);
router.post('/login', authLimiter, validate({ body: loginSchema }), authController.login);

// The refresh token travels as an httpOnly cookie, so there is no body to validate.
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);

router.get('/me', authenticate, authController.me);
router.post('/logout-all', authenticate, authController.logoutAll);
router.patch(
  '/change-password',
  authenticate,
  authLimiter,
  validate({ body: changePasswordSchema }),
  authController.changePassword,
);

export default router;
