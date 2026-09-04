import mongoose from 'mongoose';
import { pushConfigured } from '../services/notification/pushProviders/index.js';
import {
  CRITICAL_CATEGORIES,
  NOTIFICATION_CATEGORY,
  NOTIFICATION_CATEGORY_VALUES,
  NOTIFICATION_CHANNEL,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION PREFERENCE — what a person has chosen not to hear about.
 * ==========================================================================
 *
 * OPT-OUT, NOT OPT-IN, AND ONLY FOR WHAT IS SAFE TO MISS
 * ------------------------------------------------------
 * Every category is on by default. These are transactional notifications about
 * things the person did or that happened to their money, not marketing, and a
 * platform whose default is silence is one where a seller discovers a failed
 * payout by checking their bank.
 *
 * There is no marketing category and no promotional channel anywhere in this
 * domain (L29). Adding one needs a consent record, not a default.
 *
 * -------------------------------------------------------------------------
 * WHAT CANNOT BE SWITCHED OFF
 * -------------------------------------------------------------------------
 * ACCOUNT, PAYMENT and PAYOUT email — the categories in `CRITICAL_CATEGORIES`.
 *
 * Not because they matter more to us, but because they are the only channel
 * through which a person learns that their account state changed or that money
 * moved. "I turned off emails" is not informed consent to miss a failed payout,
 * and an unsubscribe link that silences a security alert is a vulnerability
 * wearing a courtesy's clothes (L31).
 *
 * `emailEnabledFor()` below is the single place that decision is made, so no
 * caller can accidentally honour a preference it should not.
 *
 * IN-APP IS NEVER SUPPRESSED FOR CRITICAL EITHER, and in practice in-app is
 * cheap enough that suppressing it buys a user very little — but the toggle
 * exists for the categories where a person genuinely might want a quieter list.
 *
 * -------------------------------------------------------------------------
 * ONE ROW PER USER, AND IT IS OPTIONAL
 * -------------------------------------------------------------------------
 * A user with no row gets the defaults. `notificationPreference.service.js`
 * never requires one to exist, so nothing has to be created at signup and a
 * missing row can never mean "notify nobody".
 */

const { Schema } = mongoose;

/**
 * A per-category pair of switches.
 *
 * `Boolean` with `default: true` on both, so a category added to the catalogue
 * later is enabled for everybody rather than silently off for existing users —
 * which is the failure mode of storing an explicit allowlist instead.
 */
const channelPreferenceSchema = new Schema(
  {
    email: { type: Boolean, default: true },
    inApp: { type: Boolean, default: true },
    /**
     * Phase P. DELIBERATELY HAS NO DEFAULT.
     *
     * `undefined` here means "no explicit choice", which is different from
     * "on" — and the difference is what stops push undoing a decision somebody
     * already made.
     *
     * Everyone who muted EMAIL for a category did so before push existed. If
     * push defaulted to true, the day they installed the app they would start
     * being buzzed about exactly the thing they had asked to stop hearing
     * about. They never consented to that; they consented to a notification
     * permission prompt, which is not the same question.
     *
     * So an unset value INHERITS the email preference for the category, and an
     * explicit value always wins. See `pushEnabledFor()`.
     */
    push: { type: Boolean, default: undefined },
  },
  { _id: false },
);

const notificationPreferenceSchema = new Schema(
  {
    /**
     * ALWAYS a User. Preferences belong to the person, not to a role — an
     * account that both sells and promotes has one set of preferences, because
     * they have one inbox.
     */
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },

    /**
     * category -> { email, inApp }.
     *
     * A Map rather than one field per category, so a new category in the
     * catalogue does not need a schema migration. The keys are validated
     * against `NOTIFICATION_CATEGORY_VALUES` by the service before any write —
     * an unrecognised key is refused rather than silently stored.
     */
    categories: {
      type: Map,
      of: channelPreferenceSchema,
      default: () => new Map(),
    },

    /**
     * A single master email switch, for the person who wants everything quiet.
     *
     * Still cannot silence a critical category — `emailEnabledFor()` checks
     * criticality first. It is a convenience over the per-category switches,
     * not a way around them.
     */
    emailEnabled: { type: Boolean, default: true },

    /**
     * The master push switch.
     *
     * No default, for the same reason as the per-category one: a row written
     * before push existed must not silently opt its owner in. Unset inherits
     * `emailEnabled`.
     *
     * Also cannot silence a critical category — `pushEnabledFor()` checks
     * criticality first, exactly as email does.
     */
    pushEnabled: { type: Boolean, default: undefined },
  },
  { timestamps: true },
);

/** One row per user. The named index is the guarantee. */
notificationPreferenceSchema.index(
  { user: 1 },
  { unique: true, name: 'one_preference_per_user' },
);

/* ========================================================================== *
 * The decision
 * ========================================================================== */

/**
 * May we email this person about this category?
 *
 * THE SINGLE PLACE the suppression decision is made. Every caller goes through
 * here, so the critical-category exemption cannot be forgotten at one call site
 * and honoured at another.
 *
 * Order matters: criticality is checked FIRST, before any stored preference is
 * consulted at all. A user who has switched everything off still gets told that
 * their payout failed.
 */
notificationPreferenceSchema.methods.emailEnabledFor = function emailEnabledFor(category) {
  if (CRITICAL_CATEGORIES.includes(category)) return true;
  if (this.emailEnabled === false) return false;

  const entry = this.categories?.get(category);
  return entry?.email ?? true;
};

/**
 * May we push this to their handsets?
 *
 * The SAME shape as `emailEnabledFor`, and the same order: criticality first,
 * then the master switch, then the per-category value. A user who has muted
 * everything is still told that their payout failed — on every channel that
 * can reach them, because that is what "non-suppressible" has to mean.
 */
notificationPreferenceSchema.methods.pushEnabledFor = function pushEnabledFor(category) {
  if (CRITICAL_CATEGORIES.includes(category)) return true;

  // An explicit master choice wins outright; an unset one inherits email's,
  // so somebody who silenced everything stays silenced on a new channel.
  if (this.pushEnabled === false) return false;
  if (this.pushEnabled === undefined && this.emailEnabled === false) return false;

  const entry = this.categories?.get(category);

  // An explicit per-category choice wins.
  if (entry?.push !== undefined && entry?.push !== null) return entry.push;

  /**
   * No explicit push choice for this category: inherit the email one.
   *
   * "I do not want to hear about orders" is the decision the person actually
   * made. Honouring it on a channel that did not exist when they made it is
   * the only reading that does not surprise them.
   */
  return entry?.email ?? true;
};

/** May we put this in their in-app list? Same criticality rule. */
notificationPreferenceSchema.methods.inAppEnabledFor = function inAppEnabledFor(category) {
  if (CRITICAL_CATEGORIES.includes(category)) return true;

  const entry = this.categories?.get(category);
  return entry?.inApp ?? true;
};

/**
 * The user's own view.
 *
 * Every category is listed with its resolved value, whether or not a row exists
 * for it — a settings screen that only showed categories the user had already
 * touched would hide most of them. `critical` is exposed so the UI can explain
 * why a toggle is fixed rather than appearing broken (L44).
 */
notificationPreferenceSchema.methods.toOwnerJSON = function toOwnerJSON() {
  const categories = {};

  for (const category of NOTIFICATION_CATEGORY_VALUES) {
    // Administrative alerts are not a user-facing preference.
    if (category === NOTIFICATION_CATEGORY.ADMIN_OPS) continue;

    const critical = CRITICAL_CATEGORIES.includes(category);
    const entry = this.categories?.get(category);

    categories[category] = {
      // The RESOLVED value, so the settings screen shows what will actually
      // happen rather than an unset field rendered as "on".
      push: this.pushEnabledFor(category),
      email: critical ? true : (this.emailEnabled !== false && (entry?.email ?? true)),
      inApp: critical ? true : (entry?.inApp ?? true),
      critical,
    };
  }

  /**
   * The RESOLVED master switch, for the same reason as the per-category one:
   * `pushEnabled` is stored unset until somebody makes a choice, and a settings
   * screen that rendered `undefined` would draw an "on" switch over an inherited
   * "off".
   */
  const pushEnabled =
    this.pushEnabled === undefined ? this.emailEnabled !== false : this.pushEnabled;

  /**
   * PUSH is offered only where it can actually be delivered.
   *
   * A deployment with no push provider showing a third column of switches is a
   * control that does nothing — the client renders whatever this list contains,
   * so the honest list is the one that reflects the configuration.
   */
  const channels = [NOTIFICATION_CHANNEL.IN_APP, NOTIFICATION_CHANNEL.EMAIL];
  if (pushConfigured()) channels.push(NOTIFICATION_CHANNEL.PUSH);

  return {
    emailEnabled: this.emailEnabled,
    pushEnabled,
    categories,
    channels,
    updatedAt: this.updatedAt,
  };
};

const NotificationPreference =
  mongoose.models.NotificationPreference ??
  mongoose.model('NotificationPreference', notificationPreferenceSchema);

export default NotificationPreference;
