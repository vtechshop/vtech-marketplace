import mongoose from 'mongoose';

/**
 * One document per issued password reset link.
 *
 * WHY A COLLECTION RATHER THAN FIELDS ON `User`
 * ---------------------------------------------
 * Two fields on the user document (`resetTokenHash`, `resetTokenExpiresAt`)
 * is the usual shortcut, and it costs three things this codebase already
 * decided it wants:
 *
 *   1. A TTL index. Mongo expires these on its own, exactly as it does for
 *      RefreshToken, so there is no cleanup job to write or to forget.
 *   2. A history. "How many reset links were requested for this account, from
 *      which addresses" is a question an abuse investigation asks, and fields
 *      that overwrite themselves cannot answer it.
 *   3. A place for `usedAt` that does not widen the account document every
 *      session read has to load.
 *
 * Only the HMAC of the token is stored — see `utils/token.js`. The raw value
 * exists in exactly two places: the email, and the request that redeems it.
 *
 * SINGLE USE IS ENFORCED BY THE DATABASE, NOT BY A READ
 * ----------------------------------------------------
 * `usedAt` is not checked-then-set. The service redeems a token with a
 * conditional `findOneAndUpdate` that matches `usedAt: null` and sets it in the
 * same operation, so two requests carrying the same token race for one
 * document and exactly one of them wins. A read followed by a write would let
 * both pass the check before either wrote, which is precisely the replay this
 * field exists to stop.
 */

const { Schema } = mongoose;

const passwordResetTokenSchema = new Schema(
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
    /** Set the moment the token is redeemed. Non-null means spent, forever. */
    usedAt: {
      type: Date,
      default: null,
    },
    /**
     * Set when a NEWER request superseded this one without it being used.
     *
     * Kept distinct from `usedAt` so the audit trail can tell "the person asked
     * twice" apart from "the link was redeemed", which are very different
     * stories when an account is disputed.
     */
    supersededAt: {
      type: Date,
      default: null,
    },
    /** Where the request came from. For abuse investigation only. */
    requestedIp: { type: String, default: null },
    requestedUserAgent: { type: String, default: null },
  },
  { timestamps: true },
);

/**
 * Mongo removes spent and expired links on its own.
 *
 * The TTL runs from `expiresAt`, so a used token also disappears once its
 * original window closes rather than immediately — a redeemed token still has
 * to be REJECTED for the rest of its lifetime, and a document that has been
 * deleted cannot be distinguished from one that never existed.
 */
passwordResetTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

/** Outstanding links for one account — the supersede path's query. */
passwordResetTokenSchema.index(
  { user: 1, usedAt: 1, supersededAt: 1 },
  { name: 'password_reset_outstanding' },
);

passwordResetTokenSchema.methods.isRedeemable = function isRedeemable() {
  return !this.usedAt && !this.supersededAt && this.expiresAt > new Date();
};

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.
const PasswordResetToken =
  mongoose.models.PasswordResetToken ??
  mongoose.model('PasswordResetToken', passwordResetTokenSchema);

export default PasswordResetToken;
