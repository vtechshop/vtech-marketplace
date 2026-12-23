import crypto from 'node:crypto';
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
import notificationDeviceService from '../../services/notificationDevice.service.js';
import { sendPasswordResetEmail } from './resetEmail.js';
import { withTransaction } from '../../utils/withTransaction.js';
import { DOMAIN_EVENTS, emit } from '../../domain/events.js';
import platformSettingsService from '../../services/platformSettings.service.js';
import affiliateService from '../../services/affiliate.service.js';
import businessBuyerApplicationService from '../../services/businessBuyerApplication.service.js';
import { ROLES } from '../../constants/roles.js';

/**
 * Auth business logic.
 *
 * Controllers stay thin: they read the request, call one of these, and shape
 * the response. Everything here is framework-agnostic and therefore testable
 * without starting Express.
 */

function issueAccessToken(user, sessionId = null) {
  return signAccessToken({
    userId: user._id,
    roles: user.roles,
    permissions: resolvePermissions(user.roles),
    tokenVersion: user.tokenVersion,
    sessionId,
  });
}

/**
 * How long after a rotation the SAME token arriving again is a lost race
 * rather than a replay. Long enough for two tabs refreshing together over a
 * slow connection; short enough that a stolen token used later still trips
 * reuse detection.
 */
export const REFRESH_RACE_GRACE_MS = 10_000;

/**
 * End every refresh session a user holds.
 *
 * THE revocation mechanism: a session is a RefreshToken row, and it is over
 * when `revokedAt` is set. Bumping `tokenVersion` alone only kills access
 * tokens already issued — the client then refreshes and is handed a new one —
 * so every action that means "sign this user out" goes through here.
 *
 * It also stops push to every handset the user registered. A phone is only
 * ever signed in through one of these sessions, so when they all end, none of
 * those phones is signed in any more — and a stolen or shared one must not
 * keep showing the account's notifications. Device retirement is best effort:
 * the sessions are already over, and a failed device write must not turn a
 * completed sign-out into an error. (Delivery re-checks that a device's
 * session is live before every push anyway, so nothing is sent regardless.)
 *
 * Scoped to one user, always. Returns how many sessions were ended.
 */
export async function revokeRefreshSessions(userId) {
  const result = await RefreshToken.updateMany(
    { user: userId, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );

  await notificationDeviceService.removeAllDevices(userId).catch((error) => {
    logger.warn('Could not retire push devices after revoking sessions', {
      userId: String(userId),
      message: error.message,
    });
  });

  return result.modifiedCount ?? 0;
}

async function createSession(user, { userAgent, ipAddress } = {}) {
  const { token, tokenHash, expiresAt } = generateRefreshToken();
  // A new sign-in is a new session. Rotation carries this id forward.
  const sessionId = crypto.randomUUID();

  await RefreshToken.create({
    user: user._id,
    tokenHash,
    expiresAt,
    sessionId,
    userAgent: userAgent ?? null,
    ipAddress: ipAddress ?? null,
  });

  return { accessToken: issueAccessToken(user, sessionId), refreshToken: token };
}

/**
 * Whether the Create Account page should offer an affiliate application right
 * now. Public: the page asks before showing the option as available.
 */
export async function registrationOptions() {
  const b2b = await platformSettingsService.b2bVerificationConfig({ fresh: true });
  return {
    affiliateRegistrationOpen: await platformSettingsService.affiliateRegistrationOpen({ fresh: true }),
    // Read by the seller onboarding page to say registration is closed before a form is filled in.
    sellerRegistrationOpen: await platformSettingsService.sellerRegistrationOpen({ fresh: true }),
    // Phase 3. True: "Business buyer" opens an application, approved by an administrator.
    b2bVerificationRequired: b2b.enforced,
  };
}

export async function register(
  { firstName, lastName, email, password, phone, role, affiliateApplication, businessApplication },
  context = {},
) {
  const existing = await User.findOne({ email }).lean();
  if (existing) {
    throw ApiError.conflict('An account with this email already exists', {
      errors: [{ field: 'email', message: 'Already registered' }],
    });
  }

  /**
   * An affiliate application is accepted only while a Super Admin has the
   * programme open. Checked before anything is written, so a refusal leaves
   * no account behind.
   */
  if (affiliateApplication && !(await platformSettingsService.affiliateRegistrationOpen({ fresh: true }))) {
    throw ApiError.forbidden('Affiliate registration is currently unavailable.', {
      errors: [{ field: 'role', message: 'Affiliate registration is currently unavailable' }],
    });
  }

  /**
   * Phase 3 — "Business buyer". While verification is enforced the account
   * opens as a CUSTOMER with a DRAFT application; the role comes with an
   * administrator's approval. An older app that sends only `role: B2B_BUYER`
   * gets the same (an empty draft, LEGACY_SIGNUP). While NOT enforced the
   * legacy behaviour stands: the role is granted at once, and any details
   * given are kept in a draft for later.
   */
  const wantsBusiness = role === ROLES.B2B_BUYER;
  const enforced = wantsBusiness
    ? (await platformSettingsService.b2bVerificationConfig({ fresh: true })).enforced
    : false;

  const fields = {
    firstName,
    lastName,
    email,
    password,
    phone: phone ?? null,
    roles: [wantsBusiness && enforced ? ROLES.CUSTOMER : role],
  };

  let user;
  let application = null;
  let businessDraft = null;

  if (wantsBusiness && (enforced || businessApplication)) {
    // The account and its application exist together, or not at all.
    await withTransaction(
      async (session) => {
        [user] = await User.create([fields], { session });
        businessDraft = await businessBuyerApplicationService.startApplication(
          user._id,
          businessApplication ?? {},
          { source: businessApplication ? 'SIGNUP' : 'LEGACY_SIGNUP', session },
        );
      },
      { label: 'auth.register.businessBuyer' },
    );
  } else if (affiliateApplication) {
    // The account and its application exist together, or not at all.
    await withTransaction(
      async (session) => {
        [user] = await User.create([fields], { session });
        application = await affiliateService.createApplication(user._id, affiliateApplication, { session });
      },
      { label: 'auth.register.affiliate' },
    );
  } else {
    user = await User.create(fields);
  }

  logger.info('User registered', {
    userId: user._id.toString(),
    roles: user.roles,
    affiliateApplication: Boolean(application),
  });

  if (application) {
    await recordAudit({
      actor: user._id,
      action: AUDIT_ACTIONS.AFFILIATE_REGISTERED,
      resourceType: 'AffiliateProfile',
      resourceId: application._id,
      message: `Affiliate application from ${application.displayName}`,
    }).catch(() => {});
    // After the commit: the applicant is told it arrived, admins that it waits.
    await emit(DOMAIN_EVENTS.AFFILIATE_APPLIED, { affiliateId: application._id });
  }

  const tokens = await createSession(user, context);
  return { user, affiliate: application, businessApplication: businessDraft, ...tokens };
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

  const tokenHash = hashRefreshToken(rawToken);
  const now = new Date();
  const next = generateRefreshToken();

  /**
   * THE CLAIM IS ONE WRITE.
   *
   * This used to read the row, judge it in memory, and save `revokedAt`
   * afterwards — so two requests carrying the same token both read it as
   * active and both left with a valid successor. A single-use token that two
   * callers can each use once is not single-use.
   *
   * Now the row is consumed by a conditional update: unrevoked, unexpired, and
   * marked revoked in the same operation. The database lets exactly one caller
   * match; every other gets nothing back.
   */
  const stored = await RefreshToken.findOneAndUpdate(
    { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { revokedAt: now, replacedByTokenHash: next.tokenHash } },
  );

  if (!stored) {
    // Not claimed. Find out why, to tell an unknown token from a spent one.
    const seen = await RefreshToken.findOne({ tokenHash });

    if (!seen) {
      throw ApiError.unauthorized('Invalid refresh token', { code: ERROR_CODES.TOKEN_INVALID });
    }

    /**
     * A token presented again after it was ROTATED is evidence it was stolen,
     * and every session for that user is revoked — unless it lost a race.
     *
     * Two tabs share one cookie, and both can ask to refresh in the same
     * instant. The loser arrives milliseconds after the winner holding a token
     * that is, by then, rotated. Treating that as theft would revoke the
     * winner's brand-new session too and sign the user out for opening a second
     * tab. So a token rotated within the last few seconds is simply refused;
     * anything later is reuse, as before. The loser gains nothing either way.
     *
     * Only a token that was rotated counts (`replacedByTokenHash`). One that was
     * revoked outright — a logout, a password change, an administrator — has no
     * successor to protect and nothing further to revoke.
     */
    const rotatedAt = seen.revokedAt && seen.replacedByTokenHash ? seen.revokedAt.getTime() : null;

    if (rotatedAt !== null && now.getTime() - rotatedAt > REFRESH_RACE_GRACE_MS) {
      logger.warn('Refresh token reuse detected, revoking all sessions', {
        userId: seen.user.toString(),
      });
      // Every session, and so every handset — the thief may hold one of them.
      await revokeRefreshSessions(seen.user);
    }

    throw ApiError.unauthorized('Session expired, please sign in again', {
      code: ERROR_CODES.TOKEN_EXPIRED,
    });
  }

  // The token is spent whatever happens next: a suspended or deleted account
  // does not get it back.
  const user = await User.findById(stored.user);
  if (!user || user.status === 'SUSPENDED') {
    throw ApiError.unauthorized('Session is no longer valid');
  }

  // The successor is the same sign-in. A row from before session ids existed
  // starts one here, so it is bound from its first rotation on.
  const sessionId = stored.sessionId ?? crypto.randomUUID();

  await RefreshToken.create({
    user: user._id,
    tokenHash: next.tokenHash,
    expiresAt: next.expiresAt,
    sessionId,
    userAgent: context.userAgent ?? null,
    ipAddress: context.ipAddress ?? null,
  });

  return { user, accessToken: issueAccessToken(user, sessionId), refreshToken: next.token };
}

/**
 * Ends the current session only.
 *
 * And stops push to the handset that signed in with it — only that one. The
 * user's other phones are other sessions and keep receiving. This is the
 * server's half of a one-device sign-out, so it holds even when the app could
 * not make its own call to remove the device first.
 */
export async function logout(rawToken) {
  if (!rawToken) return;

  const ended = await RefreshToken.findOneAndUpdate(
    { tokenHash: hashRefreshToken(rawToken), revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );

  if (ended?.sessionId) {
    await notificationDeviceService
      .removeSessionDevices(ended.user, ended.sessionId)
      .catch((error) => {
        logger.warn('Could not retire the push device for an ended session', {
          message: error.message,
        });
      });
  }
}

/**
 * Ends every session and invalidates outstanding access tokens — and with
 * them every handset's push registration (see revokeRefreshSessions).
 */
export async function logoutAll(userId) {
  await revokeRefreshSessions(userId);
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

  // Every session, and every handset's push registration with them.
  await revokeRefreshSessions(user._id);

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

  // Every session, and every handset's push registration with them — an
  // attacker's phone included.
  await revokeRefreshSessions(user._id);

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
