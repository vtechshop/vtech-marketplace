import User from '../../models/User.js';
import RefreshToken from '../../models/RefreshToken.js';
import PasswordResetToken from '../../models/PasswordResetToken.js';
import { AUDIT_ACTIONS } from '../../models/AuditLog.js';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { ERROR_CODES } from '../../constants/httpStatus.js';
import { resolvePermissions } from '../../constants/permissions.js';
import {
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  generatePasswordResetToken,
  hashPasswordResetToken,
} from '../../utils/token.js';
import { recordAudit } from '../../services/auditLog.service.js';
import { sendPasswordResetEmail } from './resetEmail.js';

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

/* ========================================================================== *
 * PASSWORD RESET — the unauthenticated path
 *
 * `changePassword` above is for somebody who still has their password. This is
 * for somebody who does not, which removes the only thing that normally proves
 * who they are. The proof is replaced by control of the account's email
 * address, and everything below exists to make that single factor carry the
 * weight safely:
 *
 *   - the token is random, opaque and stored only as an HMAC (utils/token.js)
 *   - it expires (PASSWORD_RESET_EXPIRES_IN, 30 minutes by default)
 *   - it is redeemable exactly once, enforced by a conditional update
 *   - requesting a new one supersedes the old one
 *   - redeeming it bumps `tokenVersion` and revokes every refresh token, so an
 *     attacker who already had a session loses it at the moment the real owner
 *     recovers the account — which is the entire point of the flow
 *   - neither endpoint ever reveals whether an account exists
 * ========================================================================== */

/**
 * Issue a reset link, if the address belongs to an account.
 *
 * NEVER THROWS, and never tells the caller what happened. The controller sends
 * one fixed response either way. Everything that could distinguish the two
 * cases — a thrown error, a different status, a missing await — is handled
 * here rather than left for the HTTP layer to get right.
 *
 * @returns {{issued: boolean}} for logging and tests only; not for the client.
 */
export async function requestPasswordReset({ email }, context = {}) {
  const user = await User.findOne({ email }).select('email firstName status');

  /**
   * No account. This is the branch that must be indistinguishable from the
   * other one, so it does the same amount of nothing and returns quietly.
   */
  if (!user) {
    logger.info('Password reset requested for an unknown address');
    return { issued: false, reason: 'NO_ACCOUNT' };
  }

  /**
   * A suspended account does not get a reset link.
   *
   * `login` refuses a SUSPENDED user regardless of the password, so a reset
   * would hand back a credential that still opens nothing — while giving
   * somebody probing a suspended account a live token to hold on to. The
   * response the caller sees is unchanged.
   */
  if (user.status === 'SUSPENDED') {
    logger.warn('Password reset requested for a suspended account', {
      userId: user._id.toString(),
    });
    return { issued: false, reason: 'SUSPENDED' };
  }

  /**
   * Asking again invalidates the previous link.
   *
   * Without this, every request leaves another live credential in the inbox,
   * and a person who requests five times because the first was slow has five
   * working keys to their account scattered across their mail history. The
   * newest link is the only one that opens the door.
   */
  await PasswordResetToken.updateMany(
    { user: user._id, usedAt: null, supersededAt: null },
    { $set: { supersededAt: new Date() } },
  );

  const { token, tokenHash, expiresAt } = generatePasswordResetToken();

  await PasswordResetToken.create({
    user: user._id,
    tokenHash,
    expiresAt,
    requestedIp: context.ipAddress ?? null,
    requestedUserAgent: context.userAgent ?? null,
  });

  const delivery = await sendPasswordResetEmail({
    to: user.email,
    name: user.firstName,
    token,
    tokenHash,
    expiresAt,
  });

  await recordAudit({
    actor: user._id,
    action: AUDIT_ACTIONS.PASSWORD_RESET_REQUESTED,
    resourceType: 'User',
    resourceId: user._id,
    message: delivery.sent
      ? 'Password reset link sent'
      : `Password reset link could not be sent (${delivery.reason})`,
    // No token, no hash. An audit row is read by administrators; it records
    // that a link was issued, never a value that could redeem one.
    skipUnchanged: false,
  }).catch(() => {});

  logger.info('Password reset link issued', {
    userId: user._id.toString(),
    delivered: delivery.sent,
  });

  return { issued: true, delivered: delivery.sent };
}

/**
 * Redeem a reset link and set a new password.
 *
 * Throws one identical error for every way a token can fail — unknown, already
 * used, superseded, expired, or belonging to an account that has since been
 * deleted. Distinguishing them would tell somebody holding a guessed token
 * which part of the guess was right.
 */
export async function resetPassword({ token, newPassword }, context = {}) {
  const invalid = ApiError.badRequest('This reset link is invalid or has expired', {
    code: ERROR_CODES.TOKEN_INVALID,
  });

  if (!token) throw invalid;

  /**
   * CLAIM THE TOKEN BEFORE USING IT.
   *
   * The match and the `usedAt` write are one atomic operation, so two requests
   * carrying the same token cannot both pass: the second finds no document
   * matching `usedAt: null` and gets the same error as a forged token. A read
   * followed by a save would let both through the check before either wrote,
   * which is the replay this is here to stop.
   *
   * It also means the token is SPENT even if the password write below fails.
   * That is the deliberate direction to fail in: the person asks for a new link
   * and gets one, whereas the alternative leaves a redeemable credential alive
   * after an error nobody saw.
   */
  const claimed = await PasswordResetToken.findOneAndUpdate(
    {
      tokenHash: hashPasswordResetToken(token),
      usedAt: null,
      supersededAt: null,
      expiresAt: { $gt: new Date() },
    },
    { $set: { usedAt: new Date() } },
    // `returnDocument`, not the deprecated `new` flag: Mongoose 9 warns on the
    // latter. The document is wanted for the user reference it carries.
    { returnDocument: 'after' },
  );

  if (!claimed) throw invalid;

  const user = await User.findById(claimed.user).select('+password');
  if (!user) throw invalid;

  // A suspended account cannot be recovered this way either — the same rule as
  // the request side, enforced again here because the account's status can
  // change in the window between the two calls.
  if (user.status === 'SUSPENDED') throw invalid;

  user.password = newPassword;
  // Forces every existing session and access token to become invalid. This is
  // the line that evicts an attacker who is already signed in.
  user.tokenVersion += 1;
  await user.save();

  await RefreshToken.updateMany(
    { user: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );

  // Any other link still outstanding for this account dies with the old
  // password — including one an attacker requested moments earlier.
  await PasswordResetToken.updateMany(
    { user: user._id, usedAt: null, supersededAt: null },
    { $set: { supersededAt: new Date() } },
  );

  await recordAudit({
    actor: user._id,
    action: AUDIT_ACTIONS.PASSWORD_RESET_COMPLETED,
    resourceType: 'User',
    resourceId: user._id,
    message: 'Password reset using an emailed link; all sessions revoked',
    skipUnchanged: false,
  }).catch(() => {});

  logger.info('Password reset completed', {
    userId: user._id.toString(),
    ipAddress: context.ipAddress ?? null,
  });
  return user;
}
