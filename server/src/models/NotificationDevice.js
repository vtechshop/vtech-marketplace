import crypto from 'node:crypto';
import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * ==========================================================================
 *  NOTIFICATION DEVICE — where a push can be delivered  (Phase P C5)
 * ==========================================================================
 *
 * A handset that has asked to receive push notifications, and the account it
 * was signed in as when it asked.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS ITS OWN COLLECTION AND NOT AN ARRAY ON User
 * ---------------------------------------------------------------------------
 * The tempting shortcut is `User.deviceTokens: [String]`. It is wrong for
 * reasons that only show up in production:
 *
 *   - A token MOVES BETWEEN ACCOUNTS. One handset, two people — a shared
 *     family phone, a shop tablet, a developer testing. The token is the same
 *     string; the owner changes. Modelled as an array you get the same token
 *     on two users and the next notification goes to whoever is listed first.
 *     Modelled as a document with a UNIQUE token, re-registration REASSIGNS,
 *     which is the actual behaviour required.
 *
 *   - It has a LIFECYCLE. Registered, used, rejected by the provider as
 *     permanently invalid, deactivated at sign-out. An array element cannot
 *     carry a state, a reason or a timestamp.
 *
 *   - It is WRITTEN ON A DIFFERENT SCHEDULE. Every app launch touches
 *     `lastSeenAt`; a `User` document is read on every authenticated request.
 *     Putting a per-launch write inside the hottest document in the system is
 *     how you get write contention on the auth path.
 *
 * `User` remains what it was. This hangs off it.
 *
 * ---------------------------------------------------------------------------
 * THE TOKEN IS STORED, AND NEVER RETURNED
 * ---------------------------------------------------------------------------
 * A push token is not a password — the provider needs the literal value to
 * deliver, so it cannot be hashed the way `RefreshToken` is. But it IS a
 * capability: anyone holding it can send a notification to that handset
 * through the provider. So:
 *
 *   - it never appears in a DTO (`toOwnerJSON` returns a fingerprint)
 *   - it never appears in a log (`services/notification/providers`)
 *   - `deviceKey` — an HMAC of the token — is what a client uses to delete a
 *     registration, so a device can manage itself without the token being
 *     echoed back to it
 *
 * The same reasoning as PayoutProfile's bank-account fingerprint (Phase K).
 */

export const DEVICE_PLATFORM = Object.freeze({
  ANDROID: 'ANDROID',
  IOS: 'IOS',
});

export const DEVICE_PLATFORM_VALUES = Object.freeze(Object.values(DEVICE_PLATFORM));

/**
 * Why a device stopped being deliverable. Diagnostic, never shown to a user.
 */
export const DEVICE_INACTIVE_REASON = Object.freeze({
  /** The person signed out on this handset. */
  SIGNED_OUT: 'SIGNED_OUT',
  /** The provider said this token is permanently gone. */
  PROVIDER_REJECTED: 'PROVIDER_REJECTED',
  /** The token was re-registered to a different account. */
  REASSIGNED: 'REASSIGNED',
  /**
   * Every session the account had was ended at once: sign out everywhere, a
   * password change or reset, an administrator suspending the account or
   * revoking its sessions, or refresh-token reuse.
   */
  SESSIONS_REVOKED: 'SESSIONS_REVOKED',
});

export const DEVICE_INACTIVE_REASON_VALUES = Object.freeze(
  Object.values(DEVICE_INACTIVE_REASON),
);

const notificationDeviceSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },

    /**
     * The provider's address for this installation.
     *
     * `select: false`, so it is never loaded unless a caller explicitly asks.
     * The only caller that legitimately needs the literal value is the push
     * delivery path; every read surface gets `deviceKey` instead.
     */
    token: { type: String, required: true, select: false },

    /**
     * A stable, non-reversible handle for the token.
     *
     * Lets a client say "remove THIS device" and lets an operator correlate a
     * delivery failure with a registration, without the token itself crossing
     * a boundary. Keyed with the JWT refresh secret rather than a plain digest:
     * push tokens have recognisable structure, and an unkeyed hash of a
     * structured value is guessable.
     */
    deviceKey: { type: String, required: true, index: true },

    platform: { type: String, enum: DEVICE_PLATFORM_VALUES, required: true },

    /** Diagnostic only — which build produced this registration. */
    appVersion: { type: String, trim: true, maxlength: 32, default: null },

    active: { type: Boolean, required: true, default: true },
    inactiveReason: {
      type: String,
      enum: [...DEVICE_INACTIVE_REASON_VALUES, null],
      default: null,
    },

    /**
     * Touched on registration, not on every request.
     *
     * Used to retire devices nobody has opened in months — an app that was
     * deleted without signing out leaves a token that the provider will accept
     * and nobody will ever read.
     */
    lastSeenAt: { type: Date, default: Date.now },
    deactivatedAt: { type: Date, default: null },
    /**
     * The sign-in this handset registered under (`RefreshToken.sessionId`).
     *
     * A push goes to this handset only while that sign-in is live. So a phone
     * whose session ended — signed out, expired, revoked — stops receiving even
     * if nobody ever told the server to remove it, and signing out on one phone
     * leaves the account's other phones alone. Null for rows registered before
     * this existed; those fall back to "the account has some live session" and
     * are bound the next time the app registers, which it does on every launch.
     */
    session: { type: String, default: null },
  },
  { timestamps: true },
);

/**
 * ONE ROW PER TOKEN, ACROSS THE WHOLE PLATFORM.
 *
 * This is the constraint that makes re-registration a REASSIGNMENT rather than
 * a duplicate. Two users cannot hold the same token, so a shared handset
 * cannot deliver one person's order updates to another.
 *
 * It is also the idempotency guarantee: a client that registers on every
 * launch — which is what the platforms recommend, because a token can rotate —
 * produces one row however many times it calls.
 */
notificationDeviceSchema.index({ token: 1 }, { unique: true, name: 'one_row_per_token' });

/** "Where can I deliver to this person right now?" — the fan-out query. */
notificationDeviceSchema.index(
  { user: 1, active: 1 },
  { name: 'active_devices_by_user' },
);

/** Retirement sweep: devices nobody has opened in a long time. */
notificationDeviceSchema.index({ active: 1, lastSeenAt: 1 }, { name: 'stale_devices' });

/**
 * The keyed fingerprint of a token.
 *
 * A static rather than a hook, because the API needs to compute it from a
 * candidate token BEFORE deciding whether this is a new registration or a
 * re-registration of one that already exists.
 */
notificationDeviceSchema.statics.fingerprint = function fingerprint(token) {
  return crypto
    .createHmac('sha256', process.env.JWT_REFRESH_SECRET ?? 'device-fingerprint-fallback')
    .update(String(token))
    .digest('hex')
    .slice(0, 32);
};

/**
 * What a client may see about its own registration.
 *
 * NO TOKEN. A client that just registered already has the token; one that did
 * not has no business receiving it.
 */
notificationDeviceSchema.methods.toOwnerJSON = function toOwnerJSON() {
  return {
    id: this._id.toString(),
    deviceKey: this.deviceKey,
    platform: this.platform,
    appVersion: this.appVersion,
    active: this.active,
    lastSeenAt: this.lastSeenAt,
    createdAt: this.createdAt,
  };
};

const NotificationDevice =
  mongoose.models.NotificationDevice ??
  mongoose.model('NotificationDevice', notificationDeviceSchema);

export default NotificationDevice;
