import { Router } from 'express';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../utils/ApiResponse.js';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import notificationService from '../../services/notification.service.js';
import notificationDeviceService from '../../services/notificationDevice.service.js';
import notificationPreferenceService from '../../services/notificationPreference.service.js';
import {
  listNotificationsSchema,
  notificationIdSchema,
  updatePreferencesSchema,
  registerDeviceSchema,
  deviceKeyParamSchema,
} from './notification.validation.js';

/**
 * ==========================================================================
 *  THE NOTIFICATION SURFACE — written once, mounted four times.
 * ==========================================================================
 *
 * Customer, vendor, affiliate and admin all need the same six endpoints
 * against the same collection. The only difference is the `recipientType` used
 * to scope the listing, so this is a ROUTER FACTORY rather than four copies of
 * the same controller (L7, L43).
 *
 * Four copies would be four places to fix an ownership bug, and a certainty
 * that one of them would be missed. One factory means the IDOR guard below is
 * written once and cannot be forgotten on the surface nobody thought about.
 *
 * -------------------------------------------------------------------------
 * OWNERSHIP IS THE QUERY, NOT A CHECK
 * -------------------------------------------------------------------------
 * `req.auth.userId` is passed to the service as part of the FILTER. There is no
 * code path here that reads a recipient from a param, a query or a body, so
 * there is no shape of request that returns or modifies somebody else's
 * notification (L8).
 *
 * A stranger's notification id matches nothing and produces 404 — never 403,
 * which would confirm the id exists and turn a guess into an enumeration
 * oracle. That is the established convention across this codebase.
 *
 * -------------------------------------------------------------------------
 * WHY NO PERMISSION GUARD
 * -------------------------------------------------------------------------
 * Reading your own notifications is part of having an account, like reading
 * your own profile. Gating it behind a permission would mean an account with an
 * unusual role combination silently losing its inbox, and the permission would
 * be granted to everybody anyway — a check that always passes is a check that
 * hides the real one. The real one is the query scope.
 *
 * The mounts still sit behind `authenticate`, and the vendor and affiliate
 * mounts behind their own context middleware.
 */

/**
 * Build the notification router for one audience.
 *
 * @param {object} options
 * @param {string} options.recipientType  scopes the listing to one role's
 *                                        notifications, so an account that both
 *                                        sells and promotes sees two separate
 *                                        lists rather than one mixed pile
 */
export function createNotificationRouter({ recipientType } = {}) {
  const router = Router();

  /**
   * THE ROUTER AUTHENTICATES ITSELF.
   *
   * It is mounted on four parents with four different middleware stacks, and
   * only some of them apply `authenticate` before their sub-routers. Relying on
   * the parent would mean the guarantee depends on where somebody mounts this
   * next — and the failure mode is an unauthenticated request reaching a
   * handler that reads `req.auth.userId`.
   *
   * Skipped when the parent already resolved the token, so the vendor and
   * affiliate mounts do not pay for a second user lookup on every request.
   */
  router.use((req, res, next) => (req.auth ? next() : authenticate(req, res, next)));

  /* ======================================================================== *
   * DEVICES  (Phase P C8)
   *
   * Mounted on the SHARED router deliberately: a person is one account with
   * one inbox, and their handset should receive notifications for every role
   * they hold. Duplicating these under customer, vendor and affiliate would be
   * three registration paths that can drift apart, and a device registered
   * through one of them but not the others.
   *
   * Every route resolves the user from the TOKEN. No route takes a user id, so
   * registering a device for somebody else is not something the API can
   * express — the isolation is structural rather than a check to forget.
   * ======================================================================== */

  /**
   * POST /devices — register or re-register this handset.
   *
   * Idempotent by construction: keyed on the token with a unique index, so an
   * app that registers on every launch (which is what both platforms
   * recommend, because a token can rotate) produces one row.
   *
   * A token already registered to ANOTHER account is REASSIGNED to this one.
   * That is the correct behaviour for a shared handset — the previous owner
   * must stop receiving notifications on a phone they no longer hold.
   */
  router.post(
    '/devices',
    validate({ body: registerDeviceSchema }),
    asyncHandler(async (req, res) => {
      const device = await notificationDeviceService.registerDevice(
        req.auth.userId,
        req.validated.body,
        // The sign-in this request came from, read from the access token. The
        // handset receives pushes only while that sign-in is live, so signing
        // out on this phone ends this phone's pushes and no other's.
        { sessionId: req.auth.sessionId ?? null },
      );

      // `toOwnerJSON` carries a deviceKey, never the token. The client already
      // has its own token; nothing needs it echoed back.
      return sendSuccess(res, {
        message: 'Device registered',
        data: { device: device.toOwnerJSON() },
      });
    }),
  );

  /** GET /devices — this user's own handsets. Scoped by token, never by id. */
  router.get(
    '/devices',
    asyncHandler(async (req, res) => {
      const devices = await notificationDeviceService.listDevices(req.auth.userId);
      return sendSuccess(res, { message: 'Devices fetched', data: { devices } });
    }),
  );

  /**
   * DELETE /devices/:deviceKey — stop pushing to this handset.
   *
   * Addressed by the KEY rather than the token, so a delete request carries
   * nothing that could be used to send a notification. Scoped by user: another
   * account's key is simply not found, which is the same 404-not-403 privacy
   * rule the rest of the platform uses.
   *
   * Safe to repeat — removing an already-removed device is a success, because
   * the caller's intent still holds.
   */
  router.delete(
    '/devices/:deviceKey',
    validate({ params: deviceKeyParamSchema }),
    asyncHandler(async (req, res) => {
      const result = await notificationDeviceService.removeDevice(
        req.auth.userId,
        req.validated.params.deviceKey,
      );

      return sendSuccess(res, {
        message: result.changed ? 'Device removed' : 'That device was already removed',
        data: { removed: true },
      });
    }),
  );

  /** GET / — the list. Paginated, newest first, in-app only. */
  router.get(
    '/',
    validate({ query: listNotificationsSchema }),
    asyncHandler(async (req, res) => {
      const { page, limit, unreadOnly, readOnly } = req.validated.query;

      const result = await notificationService.listFor(req.auth.userId, {
        recipientType,
        page,
        limit,
        unreadOnly,
        readOnly,
      });

      return sendPaginated(res, {
        items: result.items.map((notification) => notification.toRecipientJSON()),
        page: result.page,
        limit: result.limit,
        total: result.total,
        message: 'Notifications fetched',
      });
    }),
  );

  /**
   * GET /unread-count
   *
   * SERVER-SIDE, against the partial index on unread rows. The frontend polls
   * this; a client that fetched every notification to count them would make the
   * bell icon the most expensive thing on the page (L6, L46).
   */
  router.get(
    '/unread-count',
    asyncHandler(async (req, res) => {
      const count = await notificationService.unreadCountFor(req.auth.userId, { recipientType });
      return sendSuccess(res, { message: 'Unread count fetched', data: { count } });
    }),
  );

  /**
   * POST /read-all
   *
   * Declared BEFORE `/:notificationId/read`, so Express does not try to read
   * "read-all" as an id.
   */
  router.post(
    '/read-all',
    asyncHandler(async (req, res) => {
      const result = await notificationService.markAllRead(req.auth.userId, { recipientType });
      return sendSuccess(res, { message: 'All notifications marked read', data: result });
    }),
  );

  /** POST /:notificationId/read — 404 for anybody else's. */
  router.post(
    '/:notificationId/read',
    validate({ params: notificationIdSchema }),
    asyncHandler(async (req, res) => {
      const notification = await notificationService.markRead(
        req.validated.params.notificationId,
        // From the TOKEN. Part of the filter, not a check afterwards.
        req.auth.userId,
      );

      return sendSuccess(res, {
        message: 'Notification marked read',
        data: { notification: notification.toRecipientJSON() },
      });
    }),
  );

  /* --- Preferences ------------------------------------------------------ */

  router.get(
    '/preferences',
    asyncHandler(async (req, res) => {
      const preference = await notificationPreferenceService.getFor(req.auth.userId);
      return sendSuccess(res, {
        message: 'Preferences fetched',
        data: { preferences: preference.toOwnerJSON() },
      });
    }),
  );

  /**
   * PATCH /preferences
   *
   * The user id comes from the token. `ignoredCritical` is REPORTED rather than
   * hidden, so a UI can say "payout emails cannot be switched off" instead of
   * silently snapping a toggle back and looking broken (L44).
   */
  router.patch(
    '/preferences',
    validate({ body: updatePreferencesSchema }),
    asyncHandler(async (req, res) => {
      const { preference, ignoredCritical } = await notificationPreferenceService.update(
        req.auth.userId,
        req.validated.body,
        { req },
      );

      return sendSuccess(res, {
        message: 'Preferences updated',
        data: {
          preferences: preference.toOwnerJSON(),
          /** Categories that stay on for account safety. */
          ignoredCritical,
        },
      });
    }),
  );

  return router;
}

export default createNotificationRouter;
