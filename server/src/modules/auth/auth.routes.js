import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { authLimiter, passwordResetLimiter } from '../../middleware/rateLimiter.js';
import * as authController from './auth.controller.js';
import {
  registerSchema,
  loginSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from './auth.validation.js';

/**
 * /api/v1/auth
 *
 * Credential endpoints sit behind the strict `authLimiter`; session endpoints
 * inherit the global limiter only.
 */

const router = Router();

router.post('/register', authLimiter, validate({ body: registerSchema }), authController.register);
// Public, read-only: whether "Affiliate" can be chosen on Create Account now.
router.get('/registration-options', authController.registrationOptions);
router.post('/login', authLimiter, validate({ body: loginSchema }), authController.login);

/**
 * Password reset. Both are PUBLIC by necessity — the caller has no credential,
 * which is why they are here at all — and both are metered by
 * `passwordResetLimiter` rather than `authLimiter`, which would count nothing
 * on an endpoint that always answers 200. See the limiter for why.
 */
router.post(
  '/forgot-password',
  passwordResetLimiter,
  validate({ body: forgotPasswordSchema }),
  authController.forgotPassword,
);
router.post(
  '/reset-password',
  passwordResetLimiter,
  validate({ body: resetPasswordSchema }),
  authController.resetPassword,
);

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
