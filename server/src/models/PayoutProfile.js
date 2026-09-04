import mongoose from 'mongoose';
import {
  PAYEE_TYPE_VALUES,
  PAYOUT_DESTINATION_STATUS,
  PAYOUT_DESTINATION_STATUS_VALUES,
} from '../constants/status.js';

/**
 * ==========================================================================
 *  PAYOUT PROFILE — where the money goes.
 * ==========================================================================
 *
 * THE FULL ACCOUNT NUMBER IS NEVER STORED. ANYWHERE. AT ALL.
 * ----------------------------------------------------------
 * This is the single most important sentence in this file, and it is a design
 * decision rather than a limitation to be fixed later.
 *
 * The obvious schema has an `accountNumber` field. Then the question becomes
 * "how do we encrypt it", and the honest answer for this codebase is that there
 * is no key-management infrastructure — no KMS, no envelope encryption, no
 * rotation. Inventing a `crypto.createCipheriv` with a key sitting in the same
 * `.env` as everything else would produce something that LOOKS encrypted, reads
 * as solved in a review, and falls to anyone who reaches the environment or a
 * backup. Weak encryption presented as security is worse than no encryption,
 * because it stops people asking the question.
 *
 * So the account number is never persisted. Instead:
 *
 *   1. The seller submits it once, over TLS, to `payoutProfile.service.js`.
 *   2. The service passes it STRAIGHT to the payout provider's beneficiary
 *      registration and never writes it to a document, a log or an audit row.
 *   3. The provider returns a beneficiary TOKEN. That token is what is stored.
 *   4. Payouts reference the token. It is meaningless outside that provider's
 *      authenticated API, so a leaked database yields no bank details.
 *
 * This is also how the real providers (Razorpay Payouts, Cashfree, and their
 * peers) expect to be used, so it is not a workaround — it is the intended
 * integration shape, and it happens to be the one that needs no secret storage.
 *
 * WHAT IS STORED, AND WHY EACH FIELD EARNS ITS PLACE
 * -------------------------------------------------
 *   accountHolderName   shown on a statement so a seller can confirm the payee
 *   bankName            the same
 *   last4               enough to recognise the account, useless to abuse
 *   ifsc                a PUBLIC bank branch code, not a credential; needed to
 *                       display the destination and to re-register if a
 *                       provider is changed
 *   providerBeneficiaryId  the token above
 *   fingerprint         HMAC of the account number under a server-side secret,
 *                       so "is this the same account as that one" can be
 *                       answered — for fraud checks — without the number. Not
 *                       reversible, and not a credential.
 *
 * See docs/SETTLEMENT.md for the manual configuration a live deployment needs.
 *
 * VERIFICATION IS NOT A FORMALITY
 * -------------------------------
 * A destination is UNVERIFIED until the provider accepts it. A payout to an
 * unverified destination is refused by `payout.service.js`, because a typo in an
 * account number sends real money to a stranger and there is no recall.
 */

const { Schema } = mongoose;

const payoutProfileSchema = new Schema(
  {
    /**
     * A profile belongs to a seller OR an affiliate, never both. `payeeType`
     * plus the matching id is the key, and the partial unique indexes below
     * enforce one profile per payee.
     */
    payeeType: { type: String, enum: PAYEE_TYPE_VALUES, required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null },
    affiliate: { type: Schema.Types.ObjectId, ref: 'AffiliateProfile', default: null },

    /* --- What may safely be shown ---------------------------------------- */

    accountHolderName: { type: String, required: true, trim: true, maxlength: 140 },
    bankName: { type: String, trim: true, maxlength: 140, default: null },

    /** The LAST FOUR digits only. Never more. */
    last4: {
      type: String,
      required: true,
      trim: true,
      match: [/^\d{4}$/, 'last4 must be exactly four digits'],
    },

    /**
     * A branch code, not a credential — it is printed on cheques and published
     * by the central bank. Stored so the destination can be displayed and
     * re-registered if the provider changes.
     */
    ifsc: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      match: [/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Not a valid IFSC code'],
    },

    /* --- The provider's token, and nothing else --------------------------- */

    provider: { type: String, trim: true, default: null },
    /**
     * What the provider gave back in exchange for the account details. This is
     * what a payout actually addresses. Useless without that provider's own API
     * credentials, which live in the environment.
     */
    providerBeneficiaryId: { type: String, trim: true, default: null },

    /**
     * Keyed HMAC of the account number. One-way.
     *
     * Exists so two sellers submitting the same bank account can be detected —
     * a real fraud signal — without the number being recoverable from this
     * collection. Keyed rather than a plain hash: an unkeyed SHA-256 of a
     * nine-digit account number is brute-forcible in seconds.
     */
    fingerprint: { type: String, trim: true, default: null },

    status: {
      type: String,
      enum: PAYOUT_DESTINATION_STATUS_VALUES,
      default: PAYOUT_DESTINATION_STATUS.UNVERIFIED,
      required: true,
      index: true,
    },
    verifiedAt: { type: Date, default: null },
    /** Operator-facing. Never contains the submitted account number. */
    rejectionReason: { type: String, trim: true, maxlength: 300, default: null },

    /**
     * Changing a destination is the classic account-takeover payoff: compromise
     * the login, repoint the bank details, wait for the next payout. So a change
     * resets verification AND this stamp, and `payout.service.js` refuses to pay
     * within the cooling-off window.
     */
    lastChangedAt: { type: Date, default: Date.now },
    changeCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

/* ========================================================================== *
 * Indexes — one live profile per payee
 * ========================================================================== */

payoutProfileSchema.index(
  { seller: 1 },
  {
    unique: true,
    name: 'one_profile_per_seller',
    partialFilterExpression: { seller: { $type: 'objectId' } },
  },
);

payoutProfileSchema.index(
  { affiliate: 1 },
  {
    unique: true,
    name: 'one_profile_per_affiliate',
    partialFilterExpression: { affiliate: { $type: 'objectId' } },
  },
);

/** The fraud check: has this bank account been registered by somebody else? */
payoutProfileSchema.index(
  { fingerprint: 1 },
  { name: 'destination_fingerprint', partialFilterExpression: { fingerprint: { $type: 'string' } } },
);

/* ========================================================================== *
 * Behaviour
 * ========================================================================== */

/** Whether a payout may actually be addressed here. */
payoutProfileSchema.methods.isPayable = function isPayable() {
  return (
    this.status === PAYOUT_DESTINATION_STATUS.VERIFIED &&
    Boolean(this.providerBeneficiaryId)
  );
};

/**
 * The owner's view — and the ONLY view.
 *
 * There is no `toAdminJSON` that reveals more, because there is nothing more to
 * reveal: an administrator investigating a payout sees exactly what the seller
 * sees. The provider beneficiary token is withheld from both; it is an internal
 * addressing detail and a browser has no use for one.
 */
payoutProfileSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: this._id.toString(),
    accountHolderName: this.accountHolderName,
    bankName: this.bankName,
    /** Presentation-ready and already masked. */
    maskedAccount: `••••${this.last4}`,
    last4: this.last4,
    ifsc: this.ifsc,
    status: this.status,
    isPayable: this.isPayable(),
    verifiedAt: this.verifiedAt,
    rejectionReason: this.rejectionReason,
    lastChangedAt: this.lastChangedAt,
    createdAt: this.createdAt,
  };
};

const PayoutProfile =
  mongoose.models.PayoutProfile ?? mongoose.model('PayoutProfile', payoutProfileSchema);

export default PayoutProfile;
