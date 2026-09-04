import mongoose from 'mongoose';
import {
  NOTIFICATION_CATEGORY_VALUES,
  NOTIFICATION_CHANNEL,
  NOTIFICATION_CHANNEL_VALUES,
  NOTIFICATION_STATUS,
  NOTIFICATION_STATUS_VALUES,
  NOTIFICATION_TYPE_VALUES,
  RECIPIENT_TYPE_VALUES,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION — the intent, and the in-app copy.
 * ==========================================================================
 *
 * ONE DOCUMENT, TWO JOBS, AND THAT IS DELIBERATE
 * ----------------------------------------------
 * This row is both the OUTBOX INTENT ("somebody should be told X") and the
 * in-app notification itself. `NotificationDelivery` handles the channels that
 * can actually fail.
 *
 * The alternative — a separate `InAppNotification` alongside an intent — would
 * mean two rows saying the same thing, two idempotency keys, and a bug class
 * where one exists without the other. In-app "delivery" is the row existing;
 * there is nothing to attempt and nothing to retry.
 *
 * WHICH IS WHY `status` DOES NOT GATE VISIBILITY
 * ----------------------------------------------
 * `status` is the aggregate dispatch state — has the email finished trying. The
 * in-app list filters on `channels` containing IN_APP and nothing else. A
 * notification whose email permanently failed is still in the recipient's list,
 * because the in-app copy was never in doubt (L27). Reading `status` to decide
 * what to show would make an SMTP outage look like a platform that stopped
 * telling anybody anything.
 *
 * -------------------------------------------------------------------------
 * IDEMPOTENCY: `idempotencyKey`
 * -------------------------------------------------------------------------
 * UNIQUE, and derived from the source event's identity plus the recipient:
 *
 *     order:<orderId>:user:<userId>:ORDER_DELIVERED
 *     seller:<sellerId>:SELLER_APPROVED
 *     payout:<payoutId>:PAYOUT_PAID
 *
 * A replayed domain event, a retried request, two instances handling the same
 * event — the second insert is refused by MongoDB, not by an `if (!existing)`
 * that both callers would pass. The recipient is IN the key because one event
 * legitimately notifies several people, and they must not collide.
 *
 * -------------------------------------------------------------------------
 * WHAT `data` MAY CONTAIN
 * -------------------------------------------------------------------------
 * Only the variables the type declares in `constants/notifications.js`, plus
 * the ids needed to build the link. `notification.service.js` filters it
 * against that allowlist before it is ever written, so a subscriber that passed
 * a whole order document would store the allowlisted fields and drop the rest.
 *
 * Never a password hash, a bank detail, a payment credential, a private
 * document, dispute evidence or a ledger row. The allowlist is what makes that
 * a property of the system rather than a rule somebody remembers.
 *
 * -------------------------------------------------------------------------
 * THE RENDERED TEXT IS FROZEN AT CREATION
 * -------------------------------------------------------------------------
 * `title` and `body` are rendered once, from the template version recorded in
 * `templateVersion`. Editing a template later does not rewrite what somebody
 * was already told — which is the point of versioning it (L13).
 */

const { Schema } = mongoose;

const notificationSchema = new Schema(
  {
    /** THE idempotency guard. See the header. */
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 250 },

    /**
     * ALWAYS a User. There is no NotificationUser, no VendorNotificationAccount
     * and no second identity anywhere in this domain (L5) — a vendor is a User
     * with a seller profile, and they read their notifications as themselves.
     */
    recipient: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    /**
     * Which hat the recipient is wearing.
     *
     * Scopes the listing, so an account that both sells and promotes sees their
     * seller notifications under /vendor and their affiliate ones under
     * /affiliate rather than one undifferentiated pile.
     */
    recipientType: { type: String, enum: RECIPIENT_TYPE_VALUES, required: true },

    type: { type: String, enum: NOTIFICATION_TYPE_VALUES, required: true },
    category: { type: String, enum: NOTIFICATION_CATEGORY_VALUES, required: true },

    /**
     * The channels this notification is actually going out on, AFTER the
     * recipient's preferences were applied. Never wider than the type's own
     * declared set — a preference can narrow, nothing can widen.
     */
    channels: {
      type: [{ type: String, enum: NOTIFICATION_CHANNEL_VALUES }],
      default: [],
    },

    /* --- Rendered content, frozen at creation ----------------------------- */

    title: { type: String, required: true, trim: true, maxlength: 200 },
    body: { type: String, required: true, trim: true, maxlength: 2000 },
    /** Which template version produced the text above. */
    templateVersion: { type: Number, default: null },

    /**
     * The allowlisted variables, kept so a delivery retry can re-render without
     * re-deriving anything from the domain.
     */
    data: { type: Schema.Types.Mixed, default: null },

    /**
     * An INTERNAL, RELATIVE frontend path. Built server-side by the type's own
     * `link()` function, and validated to start with a single `/`.
     *
     * Never a caller-supplied URL. A notification that could carry
     * `https://evil.example` would be a phishing vector delivered by us, with
     * our branding on it — see `notification.service.js`.
     */
    link: { type: String, default: null, trim: true, maxlength: 300 },

    /* --- Dispatch state --------------------------------------------------- */

    status: {
      type: String,
      enum: NOTIFICATION_STATUS_VALUES,
      default: NOTIFICATION_STATUS.PENDING,
      required: true,
    },

    /** Null until read. A timestamp rather than a boolean — "when" is free. */
    readAt: { type: Date, default: null },

    /** The domain event that produced this, for tracing a replay. */
    sourceEvent: { type: String, trim: true, maxlength: 60, default: null },
  },
  { timestamps: true, minimize: false },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/** THE idempotency guard. */
notificationSchema.index(
  { idempotencyKey: 1 },
  { unique: true, name: 'one_notification_per_event_recipient' },
);

/**
 * The notification list. `recipient` and `recipientType` narrow to a handful of
 * rows before the sort, and `createdAt` serves the ordering from the index
 * rather than in memory.
 */
notificationSchema.index({ recipient: 1, recipientType: 1, createdAt: -1 });

/**
 * THE unread count.
 *
 * `readAt` is PARTIAL on null, so the index holds only unread rows. A user with
 * ten thousand read notifications and three unread ones has an index with three
 * entries in it — which is what makes the count a constant-time answer rather
 * than one that degrades as somebody uses the platform (L46).
 */
notificationSchema.index(
  { recipient: 1, recipientType: 1 },
  {
    name: 'unread_by_recipient',
    partialFilterExpression: { readAt: null },
  },
);

/** The admin monitoring screen, and the reconciliation sweep. */
notificationSchema.index({ status: 1, createdAt: -1 });
/** "What did this event produce" — replay diagnosis. */
notificationSchema.index({ type: 1, createdAt: -1 });

/* ========================================================================== *
 * Behaviour
 * ========================================================================== */

notificationSchema.virtual('read').get(function read() {
  return this.readAt !== null;
});

/** Whether this notification should appear in an in-app list at all. */
notificationSchema.methods.isInApp = function isInApp() {
  return this.channels.includes(NOTIFICATION_CHANNEL.IN_APP);
};

/**
 * No hard delete.
 *
 * Notification history is how a person answers "was I told about this?", which
 * is a question that gets asked precisely when something went wrong. Retention
 * is a configurable policy, not a convenience method — see docs/NOTIFICATIONS.md.
 */
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  notificationSchema.pre(hook, function preventDelete() {
    throw new Error(
      'Notifications are not deleted. They are the record of what somebody was told.',
    );
  });
}

/* ========================================================================== *
 * DTOs
 * ========================================================================== */

/**
 * What the recipient sees.
 *
 * Built field by field. `data` is NOT exposed: it is the render input, it
 * carries ids the frontend has no use for, and the rendered `title`/`body`
 * already say everything the person needs. Exposing it would make every future
 * variable an accidental API.
 *
 * `sourceEvent`, `idempotencyKey` and `status` are internal — a recipient does
 * not need to know that their email is on its third retry.
 */
notificationSchema.methods.toRecipientJSON = function toRecipientJSON() {
  return {
    id: this._id.toString(),
    type: this.type,
    category: this.category,
    title: this.title,
    body: this.body,
    link: this.link,
    read: this.readAt !== null,
    readAt: this.readAt,
    createdAt: this.createdAt,
  };
};

/**
 * The administrative view.
 *
 * Adds the operational handles a monitoring screen needs. Still no `data` —
 * an administrator debugging a delivery needs the type, the recipient and the
 * status, not the variables, and the variables are the part most likely to
 * contain something about a third party.
 */
notificationSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    ...this.toRecipientJSON(),
    recipientId: this.recipient?.toString() ?? null,
    recipientType: this.recipientType,
    channels: [...this.channels],
    status: this.status,
    idempotencyKey: this.idempotencyKey,
    templateVersion: this.templateVersion,
    sourceEvent: this.sourceEvent,
    updatedAt: this.updatedAt,
  };
};


/* ========================================================================== *
 * PHASE N3 — indexes that remove a MEASURED blocking sort
 *
 * Every list surface in this codebase had an index of the shape
 * `{ owner, status, createdAt }`. That serves the FILTERED view perfectly and
 * cannot serve the UNFILTERED one at all: with no `status` in the query,
 * `createdAt` is no longer a continuation of the index key pattern, so MongoDB
 * falls back to reading the owner's whole history and sorting it in memory.
 *
 * The unfiltered view is the one that opens by default. So the fast path was
 * the one nobody takes, and the screen everyone lands on was doing a blocking
 * SORT — invisible while a collection is small, and a HARD FAILURE rather than
 * a slowdown once the sorted set passes MongoDB's 32MB in-memory ceiling.
 *
 * Measured, per index, with explain() against Atlas. See migration 017.
 * ========================================================================== */

/**
 * The notification bell. Polled by every signed-in user, so this is among the
 * highest-frequency queries in the system. `recipientType` is optional, which
 * is why the three-key index above could not serve it, and `channels` is an
 * ARRAY — a multikey key cannot provide a sort for a field that follows it,
 * so it is deliberately left as a residual filter rather than indexed here.
 */
notificationSchema.index({ recipient: 1, createdAt: -1 }, { name: 'recipient_recent' });

/**
 * The admin notification list with no filter. Notification is one of the two
 * fastest-growing collections in the platform.
 */
notificationSchema.index({ createdAt: -1 }, { name: 'notifications_recent' });

const Notification =
  mongoose.models.Notification ?? mongoose.model('Notification', notificationSchema);

export default Notification;
