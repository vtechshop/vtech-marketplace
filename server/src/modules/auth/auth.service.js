import User from '../../models/User.js';
import RefreshToken from '../../models/RefreshToken.js';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { ERROR_CODES } from '../../constants/httpStatus.js';
import { resolvePermissions } from '../../constants/permissions.js';
import { signAccessToken, generateRefreshToken, hashRefreshToken } from '../../utils/token.js';

/**
 * Auth business logic.
 *
 * Controllers stay thin: they read the request, call one of these, and shape
 * the response. Everything here is framework-agnostic and therefore testable
 * without starting Express.
 */

function issueAccessToken(user) {
  return signAccessToken({
    userId: user._id,
    roles: user.roles,
    permissions: resolvePermissions(user.roles),
    tokenVersion: user.tokenVersion,
  });
}

async function createSession(user, { userAgent, ipAddress } = {}) {
  const { token, tokenHash, expiresAt } = generateRefreshToken();

  await RefreshToken.create({
    user: user._id,
    tokenHash,
    expiresAt,
    userAgent: userAgent ?? null,
    ipAddress: ipAddress ?? null,
  });

  return { accessToken: issueAccessToken(user), refreshToken: token };
}

export async function register({ firstName, lastName, email, password, phone, role }, context = {}) {
  const existing = await User.findOne({ email }).lean();
  if (existing) {
    throw ApiError.conflict('An account with this email already exists', {
      errors: [{ field: 'email', message: 'Already registered' }],
    });
  }

  const user = await User.create({
    firstName,
    lastName,
    email,
    password,
    phone: phone ?? null,
    roles: [role],
  });

  logger.info('User registered', { userId: user._id.toString(), roles: user.roles });

  const tokens = await createSession(user, context);
  return { user, ...tokens };
}

export async function login({ email, password }, context = {}) {
  // `password` is select:false on the schema, so it has to be asked for.
  const user = await User.findOne({ email }).select('+password');

  // One identical error for "no such account" and "wrong password". Anything
  // else lets an attacker enumerate which emails are registered.
  const invalid = ApiError.unauthorized('Invalid email or password', {
    code: ERROR_CODES.INVALID_CREDENTIALS,
  });

  if (!user) throw invalid;

  const passwordMatches = await user.comparePassword(password);
  if (!passwordMatches) throw invalid;

  if (user.status === 'SUSPENDED') {
    throw ApiError.forbidden('This account has been suspended');
  }

  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  const tokens = await createSession(user, context);
  return { user, ...tokens };
}

/**
 * Exchanges a refresh token for a fresh access token, rotating the refresh
 * token in the process.
 *
 * Rotation makes each refresh token single-use. If one is presented twice, the
 * second attempt lands on an already-revoked document, which is strong
 * evidence the token was stolen, so every session for that user is revoked.
 */
export async function refresh(rawToken, context = {}) {
  if (!rawToken) {
    throw ApiError.unauthorized('Refresh token missing', { code: ERROR_CODES.TOKEN_INVALID });
  }

  const stored = await RefreshToken.findOne({ tokenHash: hashRefreshToken(rawToken) });

  if (!stored) {
    throw ApiError.unauthorized('Invalid refresh token', { code: ERROR_CODES.TOKEN_INVALID });
  }

  if (!stored.isActive()) {
    if (stored.revokedAt) {
      logger.warn('Refresh token reuse detected, revoking all sessions', {
        userId: stored.user.toString(),
      });
      await RefreshToken.updateMany(
        { user: stored.user, revokedAt: null },
        { $set: { revokedAt: new Date() } },
      );
    }
    throw ApiError.unauthorized('Session expired, please sign in again', {
      code: ERROR_CODES.TOKEN_EXPIRED,
    });
  }

  const user = await User.findById(stored.user);
  if (!user || user.status === 'SUSPENDED') {
    throw ApiError.unauthorized('Session is no longer valid');
  }

  const next = generateRefreshToken();

  stored.revokedAt = new Date();
  stored.replacedByTokenHash = next.tokenHash;
  await stored.save();

  await RefreshToken.create({
    user: user._id,
    tokenHash: next.tokenHash,
    expiresAt: next.expiresAt,
    userAgent: context.userAgent ?? null,
    ipAddress: context.ipAddress ?? null,
  });

  return { user, accessToken: issueAccessToken(user), refreshToken: next.token };
}

/** Ends the current session only. */
export async function logout(rawToken) {
  if (!rawToken) return;

  await RefreshToken.updateOne(
    { tokenHash: hashRefreshToken(rawToken), revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
}

/** Ends every session and invalidates outstanding access tokens. */
export async function logoutAll(userId) {
  await RefreshToken.updateMany(
    { user: userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
  await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
}

export async function changePassword(userId, { currentPassword, newPassword }) {
  const user = await User.findById(userId).select('+password');
  if (!user) throw ApiError.notFound('User not found');

  const matches = await user.comparePassword(currentPassword);
  if (!matches) {
    throw ApiError.unauthorized('Current password is incorrect', {
      code: ERROR_CODES.INVALID_CREDENTIALS,
    });
  }

  user.password = newPassword;
  // Forces every existing session and access token to become invalid.
  user.tokenVersion += 1;
  await user.save();

  await RefreshToken.updateMany(
    { user: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );

  logger.info('Password changed', { userId: user._id.toString() });
  return user;
}
