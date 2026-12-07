import mongoose from 'mongoose';
import NotificationDevice, {
  DEVICE_PLATFORM_VALUES,
  DEVICE_INACTIVE_REASON,
} from '../models/NotificationDevice.js';
import RefreshToken from '../models/RefreshToken.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  NOTIFICATION DEVICES  (Phase P C8)
 * ==========================================================================
 *
 * Registering, reassigning and retiring the handsets a push can reach.
 *
 * ---------------------------------------------------------------------------
 * REGISTRATION IS AN UPSERT, NOT AN INSERT
 * ---------------------------------------------------------------------------
 * Both platforms tell an app to register its token on every launch, because a
 * token can rotate at any time. So this is called constantly, and an insert
 * would produce one row per launch.
 *
 * More importantly, the same token can arrive under a DIFFERENT user — a
 * shared phone, a shop tablet, a developer switching accounts. The unique index
 * on `token` makes that a REASSIGNMENT rather than a duplicate, which is the
 * only correct outcome: the previous owner must stop receiving notifications on
 * a handset they no longer hold.
 *
 * A single `findOneAndUpdate` with `upsert` does all three cases in one atomic
 * operation. Two concurrent launches cannot both insert.
 */

/**
 * Push tokens are bounded strings. Expo's are ~40 characters and FCM's a few
 * hundred; nothing legitimate approaches this. The cap exists so a caller
 * cannot store a megabyte under an authenticated endpoint.
 */
const MAX_TOKEN_LENGTH = 512;
const MIN_TOKEN_LENGTH = 8;

/**
 * Register — or re-register — a handset for a user.
 *
 * @param {string} userId       from the token, never from the body
 * @param {object} input        { token, platform, appVersion }
 * @param {object} [context]
 * @param {string} [context.sessionId]  the sign-in the request was made under,
 *                                      from the access token — never the body
 */
export async function registerDevice(
  userId,
  { token, platform, appVersion } = {},
  { sessionId = null } = {},
) {
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH) {
    throw ApiError.validation('A device token is required');
  }
  if (token.length > MAX_TOKEN_LENGTH) {
    throw ApiError.validation('That device token is not a valid length');
  }
  if (!DEVICE_PLATFORM_VALUES.includes(platform)) {
    throw ApiError.validation('Unsupported device platform');
  }

  const deviceKey = NotificationDevice.fingerprint(token);

  /**
   * One atomic upsert, keyed on the TOKEN.
   *
   * `$set` includes `user`, so a token arriving under a new account moves to
   * that account. `active: true` and a null reason revive a device that was
   * deactivated at sign-out — which is exactly what signing back in means.
   */
  const device = await NotificationDevice.findOneAndUpdate(
    { token },
    {
      $set: {
        user: new mongoose.Types.ObjectId(String(userId)),
        deviceKey,
        platform,
        appVersion: appVersion ?? null,
        active: true,
        inactiveReason: null,
        deactivatedAt: null,
        lastSeenAt: new Date(),
        // Re-bound on every registration, so a handset that changes hands —
        // or signs in again — follows the sign-in it is under NOW.
        session: sessionId ?? null,
      },
      $setOnInsert: { token },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  return device;
}

/**
 * Retire one handset.
 *
 * Addressed by `deviceKey`, never by the token: the client already holds its
 * own token and nothing needs it echoed back, and a key cannot be used to send
 * a notification.
 *
 * Scoped by user, so one account cannot deactivate another's device. A key that
 * does not belong to the caller is simply not found — the same 404-not-403 rule
 * the rest of the platform uses.
 */
export async function removeDevice(userId, deviceKey) {
  if (typeof deviceKey !== 'string' || deviceKey.length === 0) {
    throw ApiError.validation('A device key is required');
  }

  const result = await NotificationDevice.updateOne(
    { user: userId, deviceKey, active: true },
    {
      $set: {
        active: false,
        inactiveReason: DEVICE_INACTIVE_REASON.SIGNED_OUT,
        deactivatedAt: new Date(),
      },
    },
  );

  // Idempotent: removing an already-removed device is a success, because the
  // caller's intent — "this handset should not receive notifications" — holds.
  return { changed: result.modifiedCount > 0 };
}

/**
 * Retire every handset for a user.
 *
 * Called whenever every session for the account ends at once — sign out
 * everywhere, a password change or reset, suspension, an administrator
 * revoking sessions, refresh-token reuse. All of them go through
 * `revokeRefreshSessions` in the auth service, which calls this, so there is
 * one place that decides it. Without it, a stolen phone keeps receiving
 * order and payout notifications after the account has been secured.
 */
export async function removeAllDevices(userId) {
  const result = await NotificationDevice.updateMany(
    { user: userId, active: true },
    {
      $set: {
        active: false,
        inactiveReason: DEVICE_INACTIVE_REASON.SESSIONS_REVOKED,
        deactivatedAt: new Date(),
      },
    },
  );
  return { deactivated: result.modifiedCount };
}

/**
 * Retire the handset(s) registered under ONE sign-in.
 *
 * Called when that sign-in is ended by a normal sign-out. Scoped by user AND
 * session, so it can only ever reach the phone that signed out — the account's
 * other phones are other sessions and are untouched.
 */
export async function removeSessionDevices(userId, sessionId) {
  if (!sessionId) return { deactivated: 0 };

  const result = await NotificationDevice.updateMany(
    { user: userId, session: String(sessionId), active: true },
    {
      $set: {
        active: false,
        inactiveReason: DEVICE_INACTIVE_REASON.SIGNED_OUT,
        deactivatedAt: new Date(),
      },
    },
  );
  return { deactivated: result.modifiedCount };
}

/**
 * May this account receive a push at all, right now?
 *
 * Asked by the delivery worker immediately before every send, not when the
 * notification was queued: a push queued a second before an account was
 * suspended must not reach it a second after.
 */
export async function pushEligibility(userId) {
  const user = await User.findById(userId).select('status').lean();
  if (!user) return { eligible: false, reason: 'RECIPIENT_NOT_FOUND' };
  if (user.status === 'SUSPENDED') return { eligible: false, reason: 'RECIPIENT_SUSPENDED' };
  return { eligible: true };
}

/**
 * The caller's own devices.
 *
 * Scoped by `user` in the query, so there is no shape of request that returns
 * somebody else's. Projected through `toOwnerJSON`, which carries no token.
 */
export async function listDevices(userId) {
  const devices = await NotificationDevice.find({ user: userId, active: true })
    .sort({ lastSeenAt: -1 })
    .limit(50);

  return devices.map((device) => device.toOwnerJSON());
}

/**
 * The tokens a push should go to.
 *
 * BOUNDED. One person having more than a handful of live handsets means
 * something is wrong — a registration loop, or a shared account — and a fan-out
 * proportional to a runaway device list is how one notification becomes
 * thousands of provider calls (Phase C19).
 *
 * ONLY HANDSETS WHOSE SIGN-IN IS STILL LIVE. A device registered under a
 * session that has since ended — signed out, expired, revoked, or rotated into
 * a reuse lock-out — is skipped even if it was never removed. That is what
 * stops a phone that was force-signed-out, or left signed out with no network,
 * from carrying on receiving the account's notifications. A legacy row with no
 * session counts while the account has any live session at all.
 *
 * Selects `+token` explicitly because the field is `select: false`. This is the
 * ONLY place in the codebase that reads it.
 */
export async function deliverableTokens(userId, { limit = 10, now = new Date() } = {}) {
  const live = await RefreshToken.find({ user: userId, revokedAt: null, expiresAt: { $gt: now } })
    .select('sessionId')
    .lean();

  if (live.length === 0) return [];

  const liveSessions = [...new Set(live.map((row) => row.sessionId).filter(Boolean))];

  const devices = await NotificationDevice.find({
    user: userId,
    active: true,
    $or: [{ session: { $in: liveSessions } }, { session: null }],
  })
    .select('+token platform')
    .sort({ lastSeenAt: -1 })
    .limit(limit);

  return devices.map((device) => device.token);
}

/**
 * Deactivate handsets the provider says are permanently gone.
 *
 * The app was uninstalled, or the token rotated and the old one died. Without
 * this they are retried on every notification for ever, and a sender with a
 * large proportion of dead tokens gets throttled by the provider — which
 * degrades delivery for everybody else.
 *
 * Tokens are matched by value here because that is what the provider returns;
 * none is logged.
 */
export async function deactivateInvalidTokens(tokens = []) {
  if (!Array.isArray(tokens) || tokens.length === 0) return { deactivated: 0 };

  const result = await NotificationDevice.updateMany(
    { token: { $in: tokens }, active: true },
    {
      $set: {
        active: false,
        inactiveReason: DEVICE_INACTIVE_REASON.PROVIDER_REJECTED,
        deactivatedAt: new Date(),
      },
    },
  );

  if (result.modifiedCount > 0) {
    // Count only. A token in a log is a token in a log aggregator.
    logger.info('Deactivated devices the push provider rejected', {
      count: result.modifiedCount,
    });
  }

  return { deactivated: result.modifiedCount };
}

export default {
  registerDevice,
  removeDevice,
  removeAllDevices,
  removeSessionDevices,
  pushEligibility,
  listDevices,
  deliverableTokens,
  deactivateInvalidTokens,
};
