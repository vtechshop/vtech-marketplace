import mongoose from 'mongoose';
import {
  NOTIFICATION_CHANNEL_VALUES,
  NOTIFICATION_TYPE_VALUES,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION TEMPLATE — text, versioned, and deliberately not a program.
 * ==========================================================================
 *
 * A TEMPLATE IS A STRING WITH HOLES IN IT. NOTHING MORE.
 * ------------------------------------------------------
 * The only syntax is `{{variableName}}`. There are no conditionals, no loops,
 * no filters, no expressions, no property access, no function calls. The
 * renderer is a regular expression and a lookup — see
 * `services/notificationTemplate.service.js`.
 *
 * That is a security decision, not a simplicity one. Every real template engine
 * that supports logic has had a server-side template injection CVE, because
 * "evaluate this string" and "an administrator can edit this string" combine
 * into remote code execution. A template that cannot express logic cannot
 * express an exploit.
 *
 * Every substituted value is HTML-ESCAPED on the way in, so a seller who names
 * their business `<script>` produces the text `&lt;script&gt;` in an email
 * rather than a payload in somebody's inbox.
 *
 * -------------------------------------------------------------------------
 * VERSIONING: WHY OLD NOTIFICATIONS DO NOT CHANGE
 * -------------------------------------------------------------------------
 * Editing a template creates a NEW VERSION and deactivates the old one. The
 * previous row stays, and every notification already sent records the version
 * that produced it.
 *
 * Without that, correcting a typo would silently rewrite what thousands of
 * people were told last month — including, potentially, the amount in a payout
 * notification. A record of what somebody was told has to be a record.
 *
 * The unique index enforces one ACTIVE template per (type, channel, locale),
 * so there is never an ambiguous answer to "which one renders this".
 *
 * -------------------------------------------------------------------------
 * TEMPLATES ARE OPTIONAL
 * -------------------------------------------------------------------------
 * `notificationTemplate.service.js` falls back to a built-in default when no
 * database row exists. A platform with an empty templates collection still
 * notifies people — which matters because the alternative is a deployment where
 * nobody is told anything and the cause is a missing seed.
 */

const { Schema } = mongoose;

const notificationTemplateSchema = new Schema(
  {
    type: { type: String, enum: NOTIFICATION_TYPE_VALUES, required: true },
    channel: { type: String, enum: NOTIFICATION_CHANNEL_VALUES, required: true },

    /**
     * BCP-47-ish. One locale today; the column exists so adding a second is a
     * row rather than a schema migration.
     */
    locale: { type: String, default: 'en', trim: true, lowercase: true, maxlength: 10 },

    /** Monotonic per (type, channel, locale). Never reused. */
    version: { type: Number, required: true, min: 1 },

    /** EMAIL only. Ignored for IN_APP, which has no envelope. */
    subject: { type: String, trim: true, maxlength: 200, default: null },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    body: { type: String, required: true, trim: true, maxlength: 5000 },

    /**
     * The variables this template is permitted to reference.
     *
     * Validated against the TYPE's own allowlist in
     * `constants/notifications.js` when the template is saved, so an
     * administrator cannot introduce `{{bankAccount}}` and wait for a
     * subscriber to start supplying it.
     */
    variables: { type: [String], default: [] },

    /**
     * Exactly one active row per (type, channel, locale) — enforced by the
     * partial unique index below.
     */
    active: { type: Boolean, default: true },

    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    /** Set when a newer version replaced this one. */
    supersededAt: { type: Date, default: null },
  },
  { timestamps: true },
);

/* ========================================================================== *
 * Indexes
 * ========================================================================== */

/**
 * ONE ACTIVE TEMPLATE per type/channel/locale.
 *
 * Partial on `active: true`, which is what allows every superseded version to
 * remain in the collection while still guaranteeing the renderer has exactly
 * one row to choose. A plain unique index would force deleting history.
 */
notificationTemplateSchema.index(
  { type: 1, channel: 1, locale: 1 },
  {
    unique: true,
    name: 'one_active_template',
    partialFilterExpression: { active: true },
  },
);

/** Version history for one template, newest first. */
notificationTemplateSchema.index({ type: 1, channel: 1, locale: 1, version: -1 });

/* ========================================================================== *
 * Behaviour
 * ========================================================================== */

/**
 * A superseded template is never deleted — it is what a historical notification
 * was rendered from, and deleting it would make an old message unexplainable.
 */
for (const hook of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  notificationTemplateSchema.pre(hook, function preventDelete() {
    throw new Error(
      'Notification templates are versioned, not deleted. Deactivate and supersede instead.',
    );
  });
}

/**
 * The rendered CONTENT of a template is immutable once written.
 *
 * An edit creates a new version; it does not rewrite this row. Enforced here so
 * a direct `updateOne` from a console cannot do what the service refuses to.
 * `active` and `supersededAt` stay writable — that is the version switch, not
 * the content.
 */
const FROZEN_PATHS = Object.freeze(['type', 'channel', 'locale', 'version', 'subject', 'title', 'body']);

notificationTemplateSchema.pre('save', function preventContentEdit() {
  if (this.isNew) return;

  const edited = FROZEN_PATHS.filter((path) => this.isModified(path));
  if (edited.length > 0) {
    throw new Error(
      `A template version is immutable. Refusing to modify: ${edited.join(', ')}. ` +
        'Publish a new version instead.',
    );
  }
});

for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
  notificationTemplateSchema.pre(hook, function preventContentUpdate() {
    const update = this.getUpdate() ?? {};
    const touched = new Set();

    for (const [operator, payload] of Object.entries(update)) {
      if (!payload || typeof payload !== 'object' || operator === '$setOnInsert') continue;
      for (const path of Object.keys(payload)) {
        if (FROZEN_PATHS.includes(path.split('.')[0])) touched.add(path);
      }
    }

    if (touched.size > 0) {
      throw new Error(
        `A template version is immutable. Refusing to modify: ${[...touched].join(', ')}. ` +
          'Publish a new version instead.',
      );
    }
  });
}

notificationTemplateSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    id: this._id.toString(),
    type: this.type,
    channel: this.channel,
    locale: this.locale,
    version: this.version,
    subject: this.subject,
    title: this.title,
    body: this.body,
    variables: [...this.variables],
    active: this.active,
    supersededAt: this.supersededAt,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};

const NotificationTemplate =
  mongoose.models.NotificationTemplate ??
  mongoose.model('NotificationTemplate', notificationTemplateSchema);

export default NotificationTemplate;
