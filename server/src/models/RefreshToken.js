import mongoose from 'mongoose';

/**
 * One document per active session (per device/browser).
 *
 * Only the HMAC hash of the token is stored, so a database dump does not yield
 * usable session tokens. Tokens rotate on every refresh: the old document is
 * marked revoked and points at its replacement, which makes reuse of an old
 * token detectable — a signal that the token was stolen.
 */

const { Schema } = mongoose;

const refreshTokenSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    /** tokenHash of the token that replaced this one during rotation. */
    replacedByTokenHash: {
      type: String,
      default: null,
    },
    /**
     * One sign-in, across every rotation of its token.
     *
     * Each refresh writes a new row; this id is copied onto it, so "the session
     * this phone signed in with" stays one thing however often it refreshes.
     * Push devices are bound to it, so ending one sign-in ends that handset's
     * notifications and nobody else's. Null on rows written before it existed.
     */
    sessionId: { type: String, default: null },
    userAgent: { type: String, default: null },
    ipAddress: { type: String, default: null },
  },
  { timestamps: true },
);

// Mongo removes expired sessions on its own; no cleanup job to maintain.
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

refreshTokenSchema.methods.isActive = function isActive() {
  return !this.revokedAt && this.expiresAt > new Date();
};

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.
const RefreshToken =
  mongoose.models.RefreshToken ?? mongoose.model('RefreshToken', refreshTokenSchema);

export default RefreshToken;
