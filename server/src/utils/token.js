import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import env from '../config/env.js';
import ApiError from './ApiError.js';
import { ERROR_CODES } from '../constants/httpStatus.js';

/**
 * Token strategy
 * --------------
 * ACCESS token  : short-lived JWT, sent as `Authorization: Bearer <token>`,
 *                 held in frontend memory only (never localStorage — that is
 *                 readable by any injected script).
 * REFRESH token : long-lived OPAQUE random string in an httpOnly cookie.
 *
 * The refresh token is deliberately not a JWT. A JWT is valid until it expires,
 * which makes "log out everywhere" and "revoke a stolen session" impossible
 * without a denylist anyway. An opaque token is stored (HMAC-hashed) in Mongo,
 * so revoking it is a single delete, and a database leak does not hand the
 * attacker usable tokens.
 */

/** Convert '15m' / '30d' / '3600' into milliseconds. */
export function parseDuration(value) {
  const match = /^(\d+)([smhd])?$/.exec(String(value).trim());
  if (!match) throw new Error(`Invalid duration format: ${value}`);

  const amount = Number(match[1]);
  const unit = match[2] ?? 's';
  const multipliers = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

  return amount * multipliers[unit];
}

export function signAccessToken({ userId, roles, permissions, tokenVersion }) {
  return jwt.sign(
    { sub: String(userId), roles, permissions, tokenVersion },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN, issuer: 'marketplace-api' },
  );
}

export function verifyAccessToken(token) {
  try {
    return jwt.verify(token, env.JWT_ACCESS_SECRET, { issuer: 'marketplace-api' });
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      throw ApiError.unauthorized('Access token expired', { code: ERROR_CODES.TOKEN_EXPIRED });
    }
    throw ApiError.unauthorized('Invalid access token', { code: ERROR_CODES.TOKEN_INVALID });
  }
}

/** Returns the raw token (goes to the client) and its hash (goes to Mongo). */
export function generateRefreshToken() {
  const token = crypto.randomBytes(48).toString('hex');
  return {
    token,
    tokenHash: hashRefreshToken(token),
    expiresAt: new Date(Date.now() + parseDuration(env.JWT_REFRESH_EXPIRES_IN)),
  };
}

export function hashRefreshToken(token) {
  return crypto.createHmac('sha256', env.JWT_REFRESH_SECRET).update(token).digest('hex');
}

export function getRefreshCookieOptions() {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    domain: env.COOKIE_DOMAIN || undefined,
    // Scoped so the cookie is only ever sent to the endpoints that need it.
    path: `${env.API_PREFIX}/v1/auth`,
    maxAge: parseDuration(env.JWT_REFRESH_EXPIRES_IN),
  };
}

export function setRefreshCookie(res, token) {
  res.cookie(env.REFRESH_COOKIE_NAME, token, getRefreshCookieOptions());
}

export function clearRefreshCookie(res) {
  const { maxAge, ...options } = getRefreshCookieOptions();
  res.clearCookie(env.REFRESH_COOKIE_NAME, options);
}
