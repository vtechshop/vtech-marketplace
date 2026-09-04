import NotificationPreference from '../models/NotificationPreference.js';
import ApiError from '../utils/ApiError.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import {
  CRITICAL_CATEGORIES,
  NOTIFICATION_CATEGORY,
  NOTIFICATION_CATEGORY_VALUES,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION PREFERENCES
 * ==========================================================================
 *
 * THE USER ID COMES FROM THE TOKEN. ALWAYS.
 *
 * Every function here takes a `userId` that its caller read from
 * `req.auth.userId`. No schema in the notification module accepts a user id in
 * a body or a query, so there is no shape of request that edits somebody else's
 * preferences (L30).
 *
 * There is deliberately no bulk administrative write either. An administrator
 * can READ a user's preferences for support purposes, behind
 * `NOTIFICATION_READ_ANY`, but nothing in this file can silence a category for
 * everybody — that would be a platform quietly deciding people should not be
 * told things, which is precisely the outcome a preference system exists to put
 * in the user's hands.
 *
 * -------------------------------------------------------------------------
 * A MISSING ROW IS NOT A MISSING PREFERENCE
 * -------------------------------------------------------------------------
 * `getFor()` returns an unsaved document with the defaults when none exists.
 * Nothing has to be created at signup, and — more importantly — a read failure
 * can never be mistaken for "this person wants silence". The default is always
 * "tell them".
 */

/**
 * The user's preferences, real or defaulted.
 *
 * Never persists on read. A row appears the first time somebody actually
 * changes something, which keeps the collection proportional to the number of
 * people who have expressed a preference rather than to the number of accounts.
 */
export async function getFor(userId) {
  const existing = await NotificationPreference.findOne({ user: userId });
  if (existing) return existing;

  // Unsaved, so `toOwnerJSON()` and the `*EnabledFor` methods all work without
  // writing anything.
  return new NotificationPreference({ user: userId });
}

/**
 * Update a user's own preferences.
 *
 * EXPLICIT FIELD BY EXPLICIT FIELD, and category by validated category. There
 * is no spread of a request body and no `Object.assign` — a category key this
 * function does not recognise is refused rather than stored, so the Map cannot
 * accumulate junk that later reads would have to defend against.
 *
 * A CRITICAL CATEGORY IS ACCEPTED AND IGNORED, not rejected. Sending a 400 for
 * "I tried to switch off payout emails" would be a confusing answer to a
 * reasonable request; the honest behaviour is to save everything else, leave
 * that one on, and let `toOwnerJSON()` report it as `critical: true` so the UI
 * can explain why the switch will not move (L28, L44).
 */
export async function update(userId, patch = {}, { req } = {}) {
  const preference = await NotificationPreference.findOne({ user: userId })
    ?? new NotificationPreference({ user: userId });

  const before = {
    emailEnabled: preference.emailEnabled,
    categories: Object.fromEntries(preference.categories ?? new Map()),
  };

  if (typeof patch.emailEnabled === 'boolean') {
    preference.emailEnabled = patch.emailEnabled;
  }

  const ignored = [];

  if (patch.categories && typeof patch.categories === 'object') {
    for (const [category, value] of Object.entries(patch.categories)) {
      if (!NOTIFICATION_CATEGORY_VALUES.includes(category)) {
        throw ApiError.badRequest(`Unknown notification category: ${category}`);
      }

      // Administrative alerts are not a user-facing preference at all.
      if (category === NOTIFICATION_CATEGORY.ADMIN_OPS) continue;

      // Accepted, ignored, reported. See the header.
      if (CRITICAL_CATEGORIES.includes(category)) {
        ignored.push(category);
        continue;
      }

      if (!value || typeof value !== 'object') continue;

      const current = preference.categories.get(category) ?? { email: true, inApp: true };

      preference.categories.set(category, {
        email: typeof value.email === 'boolean' ? value.email : current.email,
        inApp: typeof value.inApp === 'boolean' ? value.inApp : current.inApp,
      });
    }
  }

  await preference.save();

  /**
   * Audited, because switching off a notification changes what somebody can
   * later prove they were told — which matters in a dispute about an order or a
   * payout. The values only; there is nothing sensitive in a set of booleans.
   *
   * Deliberately NOT audited: reading a notification. That would be one audit
   * row per read per user, which is noise that buries the rows that matter
   * (L52).
   */
  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.NOTIFICATION_PREFERENCE_CHANGED,
    resourceType: 'NotificationPreference',
    resourceId: preference._id,
    message: 'Notification preferences updated',
    before,
    after: {
      emailEnabled: preference.emailEnabled,
      categories: Object.fromEntries(preference.categories),
    },
  }).catch(() => {});

  return { preference, ignoredCritical: ignored };
}

/**
 * An administrator reading somebody's preferences.
 *
 * READ ONLY, and it exists for one reason: answering "why did this customer not
 * get the email" without guessing. There is no corresponding write.
 */
export async function getForAdmin(userId) {
  return getFor(userId);
}

export const notificationPreferenceService = Object.freeze({
  getFor,
  update,
  getForAdmin,
  CRITICAL_CATEGORIES,
});

export default notificationPreferenceService;
