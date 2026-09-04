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
  const { user, accessToken, refreshToken } = await authService.register(
    req.validated.body,
    requestContext(req),
  );

  setRefreshCookie(res, refreshToken);

  return sendCreated(res, {
    message: 'Account created successfully',
    data: sessionPayload(req, { user, accessToken, refreshToken }),
  });
});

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

export const me = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Current session',
    data: { user: req.user.toPublicJSON() },
  }),
);
