import env from '../../config/env.js';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../utils/ApiResponse.js';
import { setRefreshCookie, clearRefreshCookie } from '../../utils/token.js';
import { readRefreshToken, sessionPayload } from './nativeClient.js';
import * as authService from './auth.service.js';

/**
 * HTTP layer for authentication.
 *
 * The access token is returned in the JSON body — the client keeps it in
 * memory only. The refresh token is set as an httpOnly cookie so no script on
 * the page can read it, and for a BROWSER it never appears in a body.
 *
 * Phase P: a client that declares `X-Client: mobile` also receives the refresh
 * token in the body and may send it back in one, because a native app has no
 * cookie jar it can read, migrate to the Keychain, or clear on sign-out. The
 * cookie is still set and the session is identical either way — only the
 * transport differs. See nativeClient.js for why that is not a weakening.
 */

function requestContext(req) {
  return {
    userAgent: req.get('user-agent') ?? null,
    ipAddress: req.ip ?? null,
  };
}

export const register = asyncHandler(async (req, res) => {
  const { user, affiliate, businessApplication, accessToken, refreshToken } = await authService.register(
    req.validated.body,
    requestContext(req),
  );

  setRefreshCookie(res, refreshToken);

  return sendCreated(res, {
    message: affiliate
      ? 'Account created. Your affiliate application is pending review.'
      : businessApplication && !user.roles.includes('B2B_BUYER')
        ? 'Account created. Upload your PAN card and GST certificate from your account page to finish your business buyer application.'
        : 'Account created successfully',
    data: {
      ...sessionPayload(req, { user, accessToken, refreshToken }),
      // Only for an affiliate application: its PENDING status, no link yet.
      ...(affiliate && { affiliate: affiliate.toOwnerJSON({ referralUrl: null }) }),
      // Phase 3: the business buyer application opened with the account (a DRAFT).
      ...(businessApplication && { businessApplication: businessApplication.toOwnerJSON() }),
    },
  });
});

/** Public. What the Create Account page may offer right now. */
export const registrationOptions = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Registration options',
    data: await authService.registrationOptions(),
  }),
);

export const login = asyncHandler(async (req, res) => {
  const { user, accessToken, refreshToken } = await authService.login(
    req.validated.body,
    requestContext(req),
  );

  setRefreshCookie(res, refreshToken);

  return sendSuccess(res, {
    message: 'Signed in successfully',
    data: sessionPayload(req, { user, accessToken, refreshToken }),
  });
});

export const refresh = asyncHandler(async (req, res) => {
  const { user, accessToken, refreshToken } = await authService.refresh(
    readRefreshToken(req, env.REFRESH_COOKIE_NAME),
    requestContext(req),
  );

  setRefreshCookie(res, refreshToken);

  return sendSuccess(res, {
    message: 'Session refreshed',
    data: sessionPayload(req, { user, accessToken, refreshToken }),
  });
});

export const logout = asyncHandler(async (req, res) => {
  await authService.logout(readRefreshToken(req, env.REFRESH_COOKIE_NAME));
  clearRefreshCookie(res);

  return sendSuccess(res, { message: 'Signed out successfully' });
});

export const logoutAll = asyncHandler(async (req, res) => {
  await authService.logoutAll(req.auth.userId);
  clearRefreshCookie(res);

  return sendSuccess(res, { message: 'Signed out from all devices' });
});

export const changePassword = asyncHandler(async (req, res) => {
  await authService.changePassword(req.auth.userId, req.validated.body);
  clearRefreshCookie(res);

  return sendSuccess(res, {
    message: 'Password changed. Please sign in again.',
  });
});

/**
 * The response here is a CONSTANT.
 *
 * It does not depend on whether the address is registered, whether the account
 * is suspended, or whether the mail transport accepted the message — the
 * service returns that detail for the logs and this layer deliberately ignores
 * it. Any branch on it, including a different wording or a different status
 * code, turns this endpoint into an account enumeration oracle.
 */
export const forgotPassword = asyncHandler(async (req, res) => {
  await authService.requestPasswordReset(req.validated.body, requestContext(req));

  return sendSuccess(res, {
    message: 'If that email address has an account, a reset link is on its way.',
  });
});

export const resetPassword = asyncHandler(async (req, res) => {
  await authService.resetPassword(req.validated.body, requestContext(req));

  /**
   * No session is issued here, and the refresh cookie this browser was holding
   * is cleared.
   *
   * Signing the caller straight in would be friendlier and would undo half the
   * flow: the reset revokes every session precisely because one of them may
   * belong to somebody else, and a person who has just proved control of the
   * inbox has not yet proved they know the password they chose. They sign in.
   */
  clearRefreshCookie(res);

  return sendSuccess(res, {
    message: 'Password updated. Please sign in with your new password.',
  });
});

export const me = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Current session',
    data: { user: req.user.toPublicJSON() },
  }),
);
