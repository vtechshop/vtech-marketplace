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

/**
 * `sessionId` (claim `sid`) names the sign-in the token was issued under. It
 * grants nothing: the user is still re-read and `tokenVersion` checked on every
 * request. It only lets a request say WHICH of a user's sign-ins it came from,
 * so a push device can be tied to the sign-in that registered it.
 */
export function signAccessToken({ userId, roles, permissions, tokenVersion, sessionId = null }) {
  return jwt.sign(
    { sub: String(userId), roles, permissions, tokenVersion, ...(sessionId && { sid: sessionId }) },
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

/* ========================================================================== *
 * PASSWORD RESET TOKENS
 *
 * Same shape as a refresh token and for the same reasons: opaque, random, and
 * stored only as an HMAC, so a database dump yields nothing an attacker can
 * present back to us. A JWT would be worse here than anywhere else — a reset
 * token MUST be single-use, and a self-contained token cannot be un-issued.
 *
 * WHY A DIFFERENT HASH THAN A REFRESH TOKEN
 * -----------------------------------------
 * The secret is the same, but the message is prefixed, so the two hash spaces
 * cannot overlap. Without that separation a value that is valid in one table is
 * a value that is valid in the other, and "present your refresh token to the
 * reset endpoint" becomes a question worth asking. Domain separation costs one
 * string and removes the question entirely.
 *
 * A separate secret was considered and rejected: it is one more required
 * variable that a deployment can omit, and the failure mode of omitting it —
 * falling back to a default — is far worse than sharing a strong secret across
 * two domains that are cryptographically separated anyway.
 * ========================================================================== */

const PASSWORD_RESET_HASH_DOMAIN = 'password-reset:';

/** Returns the raw token (goes in the email) and its hash (goes to Mongo). */
export function generatePasswordResetToken() {
  const token = crypto.randomBytes(48).toString('hex');
  return {
    token,
    tokenHash: hashPasswordResetToken(token),
    expiresAt: new Date(Date.now() + parseDuration(env.PASSWORD_RESET_EXPIRES_IN)),
  };
}

export function hashPasswordResetToken(token) {
  return crypto
    .createHmac('sha256', env.JWT_REFRESH_SECRET)
    .update(`${PASSWORD_RESET_HASH_DOMAIN}${token}`)
    .digest('hex');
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
