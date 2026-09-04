import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated, sendCreated } from '../../../utils/ApiResponse.js';
import notificationService from '../../../services/notification.service.js';
import notificationDeliveryService from '../../../services/notificationDelivery.service.js';
import notificationTemplateService from '../../../services/notificationTemplate.service.js';
import notificationPreferenceService from '../../../services/notificationPreference.service.js';
import { emailConfigured } from '../../../services/notification/providers/index.js';
import { NOTIFICATION_TYPES } from '../../../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION OPERATIONS — monitoring, retry, and the template library.
 * ==========================================================================
 *
 * AN ADMINISTRATOR CANNOT MARK ANYTHING SENT.
 *
 * There is no endpoint that sets a delivery status, and no permission that
 * would grant one. A delivery becomes SENT when a provider says so and at no
 * other time (L49). The operator's power is to make something eligible to be
 * ATTEMPTED again — which is a request to the provider, not an assertion about
 * what already happened.
 *
 * WHAT THIS SURFACE IS FOR
 * ------------------------
 * Answering "why did this person not get the email". That question has four
 * possible answers and this surface distinguishes them: the notification was
 * never created, it was created but email was suppressed by preference, it was
 * attempted and permanently failed, or its outcome is unknown.
 *
 * A monitoring screen that could not tell those apart would send every such
 * question to an engineer.
 *
 * WHAT IS NEVER SHOWN
 * -------------------
 * The email address is MASKED by the delivery DTO. The notification `data` is
 * not exposed at all — an operator needs the type, the recipient and the
 * status, and the variables are the part most likely to describe a third party.
 * Provider credentials are not on any document, so there is nothing to redact.
 */

/* ========================================================================== *
 * Notifications
 * ========================================================================== */

/** GET /admin/notifications */
export const listNotifications = asyncHandler(async (req, res) => {
  const result = await notificationService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((notification) => notification.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Notifications fetched',
  });
});

/**
 * GET /admin/notifications/:notificationId
 *
 * The notification AND its deliveries, because the question being asked is
 * almost always about the delivery and looking them up separately is two
 * requests to answer one question.
 */
export const getNotification = asyncHandler(async (req, res) => {
  const notification = await notificationService.loadForAdmin(
    req.validated.params.notificationId,
  );

  const deliveries = await notificationDeliveryService.listForAdmin({
    notificationId: notification._id.toString(),
    limit: 20,
  });

  return sendSuccess(res, {
    message: 'Notification fetched',
    data: {
      notification: notification.toAdminJSON(),
      deliveries: deliveries.items.map((delivery) => delivery.toAdminJSON()),
    },
  });
});

/* ========================================================================== *
 * Deliveries
 * ========================================================================== */

/** GET /admin/notification-deliveries */
export const listDeliveries = asyncHandler(async (req, res) => {
  const result = await notificationDeliveryService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((delivery) => delivery.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Deliveries fetched',
  });
});

/**
 * GET /admin/notification-deliveries/exceptions
 *
 * The three groups that need a human: unknown outcomes, permanent failures, and
 * anything stuck past its lease. The last is the one that would otherwise go
 * unnoticed — a delivery whose worker died looks healthy in every ordinary list
 * until somebody asks why a message never arrived.
 *
 * `emailConfigured` is reported here so an operator learns that email is
 * unwired from a dashboard rather than from a customer complaint (L60).
 */
export const getExceptions = asyncHandler(async (_req, res) => {
  const exceptions = await notificationDeliveryService.listExceptions({});

  return sendSuccess(res, {
    message: 'Delivery exceptions fetched',
    data: { ...exceptions, healthy: exceptions.total === 0 },
  });
});

/**
 * POST /admin/notification-deliveries/:deliveryId/retry
 *
 * Makes it due now; the worker does the sending. Deliberately does NOT send
 * inline, so an administrator clicking retry is not left waiting on SMTP inside
 * a request — and so a slow provider cannot hold an admin connection open.
 *
 * A SENT delivery is refused by the service: there is nothing to retry and
 * re-sending means a second email to somebody who already has one.
 */
export const retryDelivery = asyncHandler(async (req, res) => {
  const delivery = await notificationDeliveryService.retry(req.validated.params.deliveryId, {
    actorId: req.auth.userId,
    req,
  });

  return sendSuccess(res, {
    message: 'Delivery queued for another attempt',
    data: { delivery: delivery.toAdminJSON() },
  });
});

/**
 * POST /admin/notification-deliveries/process
 *
 * Run the worker by hand.
 *
 * IDEMPOTENT and safe to run concurrently — each delivery is claimed
 * individually, so two operators pressing this at once divide the work rather
 * than duplicating it. It exists because nothing in this deployment schedules
 * the sweep automatically, and an operator should be able to drain a backlog
 * without shell access.
 */
export const processDue = asyncHandler(async (req, res) => {
  const result = await notificationDeliveryService.processDue({
    limit: req.validated.body.limit,
  });

  return sendSuccess(res, { message: 'Delivery sweep complete', data: { result } });
});

/* ========================================================================== *
 * Templates
 * ========================================================================== */

/** GET /admin/notification-templates */
export const listTemplates = asyncHandler(async (req, res) => {
  const result = await notificationTemplateService.listForAdmin(req.validated.query);

  return sendPaginated(res, {
    items: result.items.map((template) => template.toAdminJSON()),
    page: result.page,
    limit: result.limit,
    total: result.total,
    message: 'Templates fetched',
  });
});

/**
 * GET /admin/notification-templates/catalogue
 *
 * What CAN be templated, and which variables each type provides.
 *
 * Without this an administrator writing a template is guessing at variable
 * names, and a guess produces a blank in every email until somebody notices.
 * The allowlist is enforced on save either way; this makes it discoverable
 * rather than a trap.
 */
export const getCatalogue = asyncHandler(async (_req, res) => {
  const catalogue = Object.entries(NOTIFICATION_TYPES).map(([type, definition]) => ({
    type,
    category: definition.category,
    audience: definition.audience,
    channels: definition.channels,
    variables: definition.variables ?? [],
  }));

  return sendSuccess(res, {
    message: 'Template catalogue fetched',
    data: { catalogue, emailConfigured: emailConfigured() },
  });
});

/**
 * POST /admin/notification-templates
 *
 * Publishes a NEW VERSION. Never an edit.
 *
 * The previous version is deactivated and kept, and every notification already
 * sent still points at the version that rendered it — so correcting a typo
 * today does not rewrite what thousands of people were told last month (L13).
 *
 * The variable allowlist is enforced before anything is written, so a template
 * referencing `{{bankAccount}}` is refused with a message naming what IS
 * allowed rather than silently rendering blank forever.
 */
export const publishTemplate = asyncHandler(async (req, res) => {
  const template = await notificationTemplateService.publish(req.validated.body, {
    actorId: req.auth.userId,
    req,
  });

  return sendCreated(res, {
    message: `Version ${template.version} published`,
    data: { template: template.toAdminJSON() },
  });
});

/**
 * POST /admin/notification-templates/preview
 *
 * Renders without sending, through the SAME renderer with the SAME escaping.
 *
 * A preview that rendered more permissively than the real path would be worse
 * than none — it would give an administrator confidence in output that differs
 * from what a recipient receives, including on exactly the escaping that stops
 * a script tag reaching an inbox.
 */
export const previewTemplate = asyncHandler(async (req, res) => {
  const preview = await notificationTemplateService.preview(req.validated.body);
  return sendSuccess(res, { message: 'Preview rendered', data: { preview } });
});

/* ========================================================================== *
 * Preferences — read only
 * ========================================================================== */

/**
 * GET /admin/notification-preferences/:userId
 *
 * READ ONLY, and it exists for one reason: answering "why did this customer not
 * get the email" without guessing.
 *
 * There is deliberately no corresponding write and no bulk update. An
 * administrator who could silence a category for everybody would be a platform
 * quietly deciding people should not be told things — which is the opposite of
 * what a preference system is for (L30).
 */
export const getUserPreferences = asyncHandler(async (req, res) => {
  const preference = await notificationPreferenceService.getForAdmin(
    req.validated.params.userId,
  );

  return sendSuccess(res, {
    message: 'Preferences fetched',
    data: { preferences: preference.toOwnerJSON() },
  });
});
