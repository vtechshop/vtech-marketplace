import mongoose from 'mongoose';
import {
  DELIVERY_STATUS,
  DELIVERY_STATUS_VALUES,
  FAILURE_KIND_VALUES,
  NOTIFICATION_CHANNEL_VALUES,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION DELIVERY — one channel's attempt to actually reach somebody.
 * ==========================================================================
 *
 * WHY THIS IS SEPARATE FROM `Notification`
 * ----------------------------------------
 * Creating a notification and delivering one are different events with
 * different failure modes, and L1 is right to insist on the distinction. A
 * notification exists the moment the domain event fired. An email exists only
 * once a third party accepted it, might take three attempts, and might never
 * happen at all.
 *
 * Collapsing them would mean a notification row whose status flickers between
 * RETRYING and SENT while the recipient is reading it, and no way to record
 * that the in-app copy succeeded while the email did not.
 *
 * ONLY CHANNELS THAT CAN FAIL GET A ROW. There is no IN_APP delivery record,
 * because in-app "delivery" is the notification existing — nothing to attempt,
 * nothing to retry, nothing a provider could reject.
 *
 * -------------------------------------------------------------------------
 * THE LEASE IS WHAT MAKES A CRASH SURVIVABLE
 * -------------------------------------------------------------------------
 * A worker claims a delivery by moving it PENDING -> PROCESSING and stamping
 * `leaseUntil` a few minutes out. If the process dies mid-send, nothing resets
 * it — but the lease expires, and the next sweep treats an expired lease as
 * claimable again.
 *
 * Without that, a delivery whose worker was killed sits in PROCESSING forever:
 * invisible to the retry query, never sent, and never reported as failed. That
 * is the quietest way for a notification system to stop working (L25).
 *
 * The lease is also why the claim query is `{ status: PENDING/RETRYING }` OR
 * `{ status: PROCESSING, leaseUntil: { $lt: now } }` rather than a plain status
 * match.
 *
 * -------------------------------------------------------------------------
 * `UNKNOWN` IS NOT RETRIED AUTOMATICALLY
 * -------------------------------------------------------------------------
 * Same reasoning as Phase K's payouts. A provider that times out may or may not
 * have sent the message. Retrying risks double-sending; marking it SENT hides a
 * message that never arrived. So it parks, an administrator can see it, and it
 * takes a human to decide (L26).
 *
 * Nobody should claim exactly-once email delivery. This system claims
 * at-least-once with a bounded number of attempts and an honest UNKNOWN — which
 * is what the underlying transport actually supports.
 */

const { Schema } = mongoose;

/** One attempt, appended. Never edited — a failed attempt is history. */
const attemptSchema = new Schema(
  {
    at: { type: Date, default: Date.now },
    status: { type: String, enum: DELIVERY_STATUS_VALUES, required: true },
    /** TRANSIENT / PERMANENT / UNKNOWN. Decides whether another attempt happens. */
    failureKind: { type: String, enum: FAILURE_KIND_VALUES, default: null },
    /**
     * Operator-facing. The provider's own message, truncated.
     * NEVER a stack trace, a request body, or anything carrying a credential.
     */
    reason: { type: String, trim: true, maxlength: 500, default: null },
    providerReference: { type: String, trim: true, maxlength: 200, default: null },
    /** Milliseconds. Useful when a provider starts degrading before it fails. */
    durationMs: { type: Number, default: null, min: 0 },
  },
  { _id: false },
);

const notificationDeliverySchema = new Schema(
  {
    notification: {
      type: Schema.Types.ObjectId,
      ref: 'Notification',
      required: true,
    },
    channel: { type: String, enum: NOTIFICATION_CHANNEL_VALUES, required: true },

    /**
     * Denormalised so the worker does not join Notification for every send, and
     * so a delivery remains diagnosable even if the notification is archived.
     */
    recipient: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /**
     * The address at the moment of dispatch.
     *
     * SNAPSHOTTED because a user who changes their email should not have an
     * in-flight retry silently redirected to the new address — that is how a
     * password-reset-shaped message ends up somewhere it was not meant to go.
     */
    destination: { type: String, trim: true, maxlength: 320, default: null },

    status: {
      type: String,
      enum: DELIVERY_STATUS_VALUES,
      default: DELIVERY_STATUS.PENDING,
      required: true,
    },

    /* --- Retry state ------------------------------------------------------ */

    attempts: { type: Number, default: 0, min: 0 },
    attemptHistory: { type: [attemptSchema], default: [] },

    /**
     * When this becomes eligible again. SERVER-COMPUTED from the backoff
     * schedule, never supplied by anything outside `notificationDelivery`.
     */
    nextAttemptAt: { type: Date, default: Date.now },

    /* --- The lease. See the header. --------------------------------------- */

    processingStartedAt: { type: Date, default: null },
    leaseUntil: { type: Date, default: null },
    /** Which process holds it. Diagnostic only — the lease is the guarantee. */
    leaseOwner: { type: String, trim: true, maxlength: 100, default: null },

    /* --- Outcome ---------------------------------------------------------- */

    provider: { type: String, trim: true, maxlength: 60, default: null },
    providerReference: { type: String, trim: true, maxlength: 200, default: null },
    /** Operator-facing. Never a credential, never a full provider payload. */
    failureReason: { type: String, trim: true, maxlength: 500, default: null },
    lastFailureKind: { type: String, enum: FAILURE_KIND_VALUES, default: null },

    sentAt: { type: Date, default: null },
  },
  { timestamps: true },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/**
 * ONE delivery per notification per channel.
 *
 * The second half of the idempotency story: even if two callers both got past
 * the notification insert somehow, neither can create a second email row for
 * the same notification. Which means the worst case is one extra attempt, never
 * two separate delivery lifecycles racing each other.
 */
notificationDeliverySchema.index(
  { notification: 1, channel: 1 },
  { unique: true, name: 'one_delivery_per_channel' },
);

/**
 * THE worker query.
 *
 * `status` then `nextAttemptAt`, because status is the selective half — most
 * rows in a healthy system are SENT and are excluded before any date
 * comparison happens.
 */
notificationDeliverySchema.index({ status: 1, nextAttemptAt: 1 });

/** Recovering deliveries whose worker died. See the lease note in the header. */
notificationDeliverySchema.index({ status: 1, leaseUntil: 1 });

/** The admin monitoring screen. */
notificationDeliverySchema.index({ status: 1, createdAt: -1 });
/** "What happened to this notification's email" — the detail view. */
notificationDeliverySchema.index({ notification: 1 });

/* ========================================================================== *
 * Behaviour
 * ========================================================================== */

/** States from which another attempt can still happen. */
notificationDeliverySchema.statics.RETRYABLE = Object.freeze([
  DELIVERY_STATUS.PENDING,
  DELIVERY_STATUS.RETRYING,
]);

notificationDeliverySchema.statics.TERMINAL = Object.freeze([
  DELIVERY_STATUS.SENT,
  DELIVERY_STATUS.PERMANENTLY_FAILED,
  DELIVERY_STATUS.SKIPPED,
]);

/** No hard delete — a delivery record is the evidence an email was attempted. */
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  notificationDeliverySchema.pre(hook, function preventDelete() {
    throw new Error('Notification deliveries are not deleted.');
  });
}

/**
 * The administrative view.
 *
 * `destination` is MASKED. An operator debugging a bounce needs to recognise
 * the address, not read it — and a monitoring screen is shoulder-surfed,
 * screenshotted into tickets, and pasted into chat far more often than a
 * database is.
 *
 * There is no recipient-facing DTO at all: a person does not need to know their
 * email is on its second attempt, and exposing delivery internals would leak
 * which provider we use and how it is failing.
 */
notificationDeliverySchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    id: this._id.toString(),
    notificationId: this.notification?.toString() ?? null,
    channel: this.channel,
    recipientId: this.recipient?.toString() ?? null,
    destination: maskEmail(this.destination),
    status: this.status,
    attempts: this.attempts,
    nextAttemptAt: this.nextAttemptAt,
    provider: this.provider,
    providerReference: this.providerReference,
    failureReason: this.failureReason,
    lastFailureKind: this.lastFailureKind,
    sentAt: this.sentAt,
    leaseUntil: this.leaseUntil,
    history: this.attemptHistory.map((attempt) => ({
      at: attempt.at,
      status: attempt.status,
      failureKind: attempt.failureKind,
      reason: attempt.reason,
      durationMs: attempt.durationMs,
    })),
    createdAt: this.createdAt,
  };
};

/** `alice@example.com` -> `a•••e@example.com`. Recognisable, not readable. */
function maskEmail(value) {
  if (!value || typeof value !== 'string') return null;

  const at = value.lastIndexOf('@');
  if (at < 1) return '•••';

  const local = value.slice(0, at);
  const domain = value.slice(at);

  if (local.length <= 2) return `${local[0]}•••${domain}`;
  return `${local[0]}•••${local[local.length - 1]}${domain}`;
}

export { maskEmail };

const NotificationDelivery =
  mongoose.models.NotificationDelivery ??
  mongoose.model('NotificationDelivery', notificationDeliverySchema);

export default NotificationDelivery;
