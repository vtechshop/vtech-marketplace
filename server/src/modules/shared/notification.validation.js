import { z } from 'zod';
import { DEVICE_PLATFORM_VALUES } from '../../models/NotificationDevice.js';
import {
  DELIVERY_STATUS_VALUES,
  NOTIFICATION_CATEGORY_VALUES,
  NOTIFICATION_CHANNEL_VALUES,
  NOTIFICATION_STATUS_VALUES,
  NOTIFICATION_TYPE_VALUES,
  RECIPIENT_TYPE_VALUES,
} from '../../constants/notifications.js';

/**
 * Notification request schemas.
 *
 * SHARED between the customer, vendor, affiliate and admin routers on purpose.
 * Four surfaces ask the same questions of the same collection, and four copies
 * of a "list notifications" schema would be four chances for one of them to
 * accept a field the others refuse.
 *
 * -------------------------------------------------------------------------
 * WHAT NO SCHEMA IN THIS FILE ACCEPTS
 * -------------------------------------------------------------------------
 * `recipientId`. `userId`. `status`. `read`. `readAt`. `channels`. `type` on a
 * write. `title`. `body`. `data`. `link`.
 *
 * Every one of those is either the server's to compute or the token's to
 * supply. A client that could set `status: SENT` would be a client that can
 * make the platform believe an email went out; one that could set `recipientId`
 * would be one that can create a notification in somebody else's inbox (L53).
 *
 * Zod strips what it does not declare, so an attempt has nowhere to land — but
 * the absence is stated here because it is the design, not an omission.
 *
 * THE ONLY WRITES A USER HAS are "mark this read", "mark everything read" and
 * "change my own preferences". None of them names an identity.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

const pagination = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  /**
   * Capped at 50 rather than the usual 100. A notification list is polled by
   * every open tab, and an uncapped one would be the platform's most-requested
   * expensive query (L46).
   */
  limit: z.coerce.number().int().min(1).max(50).default(20),
};

export const notificationIdSchema = z.object({ notificationId: objectId });
export const deliveryIdSchema = z.object({ deliveryId: objectId });

/* -------------------------------------------------------------------------- *
 * Reading your own
 * -------------------------------------------------------------------------- */

export const listNotificationsSchema = z.object({
  ...pagination,
  unreadOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
  /** The other half of the bell's Unread / Read split. */
  readOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
});

/* -------------------------------------------------------------------------- *
 * Preferences
 * -------------------------------------------------------------------------- */

/**
 * A user changing their own preferences.
 *
 * `categories` is a record keyed by a VALIDATED category name, so an
 * unrecognised key is refused rather than accumulating in the stored Map. The
 * service refuses one too — two checks, because this one produces the better
 * error message and that one is the guarantee.
 *
 * Critical categories may be SENT here and are silently ignored by the service
 * rather than rejected: refusing "I tried to switch off payout emails" with a
 * 400 is a confusing answer to a reasonable request.
 */
export const updatePreferencesSchema = z
  .object({
    emailEnabled: z.boolean().optional(),
    /**
     * `partialRecord`, not `record`.
     *
     * Zod treats `record(enum, …)` as EXHAUSTIVE — it would demand a value for
     * every category on every request, so changing one switch would mean
     * sending all eleven. `partialRecord` keeps the closed key set (an
     * unrecognised category is still refused) without requiring the whole map.
     */
    categories: z
      .partialRecord(
        z.enum(NOTIFICATION_CATEGORY_VALUES),
        z.object({ email: z.boolean().optional(), inApp: z.boolean().optional() }),
      )
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one preference to change',
  });

/* -------------------------------------------------------------------------- *
 * Administration
 * -------------------------------------------------------------------------- */

export const listAdminNotificationsSchema = z.object({
  ...pagination,
  recipientId: objectId.optional(),
  type: z.enum(NOTIFICATION_TYPE_VALUES).optional(),
  category: z.enum(NOTIFICATION_CATEGORY_VALUES).optional(),
  status: z.enum(NOTIFICATION_STATUS_VALUES).optional(),
  recipientType: z.enum(RECIPIENT_TYPE_VALUES).optional(),
});

export const listDeliveriesSchema = z.object({
  ...pagination,
  status: z.enum(DELIVERY_STATUS_VALUES).optional(),
  channel: z.enum(NOTIFICATION_CHANNEL_VALUES).optional(),
  notificationId: objectId.optional(),
});

export const processDueSchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

/* -------------------------------------------------------------------------- *
 * Templates
 * -------------------------------------------------------------------------- */

export const listTemplatesSchema = z.object({
  ...pagination,
  type: z.enum(NOTIFICATION_TYPE_VALUES).optional(),
  channel: z.enum(NOTIFICATION_CHANNEL_VALUES).optional(),
  activeOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value !== false && value !== 'false')
    .default(true),
});

/**
 * Publishing a template version.
 *
 * `type` is a CLOSED ENUM, so a template can only exist for a notification the
 * platform actually sends — there is no way to create one for an invented type
 * and no way to reach the renderer with an unrecognised key.
 *
 * The BODY is free text, and that is safe because of what the renderer is: a
 * regex substitution with no evaluation. There is no template syntax that can
 * express logic, so there is nothing in a body to sanitise beyond what the
 * renderer already escapes. `assertVariablesAllowed` refuses any `{{name}}` the
 * type does not declare (L51).
 *
 * `version` is deliberately absent: it is computed from the current one.
 * Accepting it would let an administrator overwrite history.
 */
export const publishTemplateSchema = z.object({
  type: z.enum(NOTIFICATION_TYPE_VALUES),
  channel: z.enum(NOTIFICATION_CHANNEL_VALUES),
  locale: z.string().trim().toLowerCase().max(10).default('en'),
  subject: z.string().trim().max(200).optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(5000),
});

/** A dry run. Same renderer, same escaping — a preview that differed would mislead. */
export const previewTemplateSchema = z.object({
  type: z.enum(NOTIFICATION_TYPE_VALUES),
  channel: z.enum(NOTIFICATION_CHANNEL_VALUES),
  subject: z.string().trim().max(200).optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(5000),
  /**
   * Sample values. Filtered to the type's allowlist by the service before they
   * reach the renderer, and strings only — an object here could not be rendered
   * usefully and would only be a way to probe what the renderer does with one.
   */
  data: z.record(z.string().max(60), z.union([z.string().max(200), z.number()])).optional(),
});

export const userIdParamSchema = z.object({ userId: objectId });

/* ========================================================================== *
 * Devices  (Phase P C8)
 * ========================================================================== */

/**
 * A push token, bounded and shape-checked.
 *
 * The length cap is the important half: without it an authenticated caller can
 * store a megabyte per request under an endpoint designed for a 40-character
 * string. Real tokens are Expo's `ExponentPushToken[...]` (~40 chars) or an
 * FCM/APNs token of a few hundred, so 512 is generous and still bounded.
 *
 * The character class refuses anything that is not token-shaped, which also
 * keeps a token out of places it could be mistaken for a path or a header.
 */
export const registerDeviceSchema = z.object({
  token: z
    .string()
    .trim()
    .min(8, 'That does not look like a device token')
    .max(512, 'That device token is not a valid length')
    .regex(/^[A-Za-z0-9_\-:.[\]]+$/, 'That does not look like a device token'),
  // An allowlist, not a free string: an unknown platform would be stored and
  // then never matched by anything.
  platform: z.enum(DEVICE_PLATFORM_VALUES),
  // Diagnostic only — which build produced this registration.
  appVersion: z.string().trim().max(32).optional(),
});

/** The non-reversible handle a client uses to remove its own registration. */
export const deviceKeyParamSchema = z.object({
  deviceKey: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{32}$/, 'Invalid device key'),
});
