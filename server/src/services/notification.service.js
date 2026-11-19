import mongoose from 'mongoose';
import Notification from '../models/Notification.js';
import NotificationDelivery from '../models/NotificationDelivery.js';
import NotificationPreference from '../models/NotificationPreference.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { FAILURE } from '../constants/observability.js';
import notificationTemplateService from './notificationTemplate.service.js';
import {
  DELIVERY_STATUS,
  NOTIFICATION_CHANNEL,
  NOTIFICATION_STATUS,
  RECIPIENT_TYPE,
  typeDefinition,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  NOTIFICATION SERVICE — creating the intent, and nothing else.
 * ==========================================================================
 *
 * THIS SERVICE DECIDES NOTHING ABOUT THE BUSINESS.
 *
 * It does not decide whether an order is paid, whether a seller is approved, or
 * whether a payout succeeded. Those are the owning domains' decisions, already
 * made, already committed. A subscriber hands this service a fact and a
 * recipient; this service turns that into a message (L61).
 *
 * If a notification rule ever needs to ask "but is the order really delivered?",
 * that is the sign the rule belongs in the order domain.
 *
 * -------------------------------------------------------------------------
 * WHAT `create()` GUARANTEES
 * -------------------------------------------------------------------------
 *  1. IDEMPOTENT. The unique `idempotencyKey` refuses a second insert, so a
 *     replayed event produces one notification. Enforced by the DATABASE, not
 *     by an `if (!existing)` that two concurrent callers would both pass.
 *
 *  2. NEVER THROWS AT A SUBSCRIBER. Every failure returns a result object. A
 *     notification failing must not break the event that produced it, and a
 *     subscriber should not have to remember a try/catch (L11).
 *
 *  3. ALLOWLISTED DATA ONLY. The payload is filtered against the type's
 *     declared variables before it is written, so a caller that passed a whole
 *     order document stores four fields and drops the rest (L15, L63).
 *
 *  4. SERVER-BUILT LINKS. The navigation target comes from the type's own
 *     `link()` function and must be a single-slash relative path. A payload can
 *     never introduce an external URL (L42).
 *
 *  5. PREFERENCES NARROW, NEVER WIDEN. A type declared IN_APP-only can never
 *     start sending email because of a preference row.
 *
 * -------------------------------------------------------------------------
 * ON THE OUTBOX (L23) — AN HONEST NOTE
 * -------------------------------------------------------------------------
 * A strict transactional outbox would write the notification row inside the
 * business transaction. This does not: the event seam fires after commit, and
 * changing that would mean editing payment, fulfilment, payout and six other
 * stable services to take a notification dependency — precisely the coupling
 * L62 forbids.
 *
 * What is guaranteed instead is the property the existing architecture is built
 * on and which Phases H and K already rely on: every subscriber is IDEMPOTENT
 * AND DERIVABLE FROM DOMAIN STATE. A lost event costs nothing because
 * `reconcileMissing()` reconstructs it from the domain. The email side is a
 * true outbox — the delivery row is committed before any provider is contacted,
 * so a crash mid-send is recoverable.
 *
 * So: at-least-once, recoverable, and never able to roll back a business
 * transaction. Not exactly-once, and this file does not pretend otherwise.
 */

const DUPLICATE_KEY = 11000;

function isDuplicateKey(error) {
  return error?.code === DUPLICATE_KEY || error?.cause?.code === DUPLICATE_KEY;
}

/* ========================================================================== *
 * Idempotency keys
 * ========================================================================== */

/**
 * Deterministic, derived from the source entity plus the recipient plus the
 * type. Never a clock, never a counter, never a random value.
 *
 * The RECIPIENT is in the key because one event legitimately notifies several
 * people — a dispute tells the buyer, the seller and every administrator — and
 * they must not collide with each other.
 */
export function keyFor({ scope, scopeId, recipientId, type }) {
  return `${scope}:${scopeId}:user:${recipientId}:${type}`;
}

/* ========================================================================== *
 * Safety filters
 * ========================================================================== */

/**
 * Keep only the variables this type declares.
 *
 * The third defence described in `notificationTemplate.service.js`, and the one
 * that operates on the data rather than the template. A subscriber that passed
 * `{ order }` stores nothing, because `order` is not a declared variable of any
 * type — so the failure mode of a careless caller is a blank field, not a
 * leaked document.
 *
 * `linkIds` are carried separately: they are needed to BUILD the link but are
 * never rendered into text and never returned by the recipient DTO.
 */
function filterVariables(type, data = {}) {
  const definition = typeDefinition(type);
  const allowed = definition?.variables ?? [];

  const safe = {};
  for (const name of allowed) {
    const value = data[name];
    if (value === undefined || value === null) continue;

    // Primitives only. An object here would eventually be a document, and
    // `String(object)` in a template is `[object Object]` — useless and a hint
    // that something was passed that should not have been.
    if (typeof value === 'object') continue;

    safe[name] = typeof value === 'string' ? value.slice(0, 500) : value;
  }

  return safe;
}

/**
 * Build the navigation target, server-side.
 *
 * MUST be a single-slash relative path. `//evil.example` is a protocol-relative
 * URL that a browser treats as external, so the check is stricter than "starts
 * with /" — that exact mistake is how an open redirect gets shipped.
 *
 * A type with no `link()` produces null, and the UI renders a non-clickable
 * notification. That is correct: not every message has somewhere to go.
 */
function buildLink(type, data) {
  const definition = typeDefinition(type);
  if (typeof definition?.link !== 'function') return null;

  let link;
  try {
    link = definition.link(data ?? {});
  } catch {
    return null;
  }

  if (typeof link !== 'string') return null;

  /**
   * An ALLOWLIST of shape, not a blocklist of attacks.
   *
   * A single leading slash, then only characters that legitimately appear in an
   * application path. Everything else is refused, so there is no next attack to
   * write another rule for.
   *
   * Each exclusion earns its place:
   *   `//`   ANYWHERE, not merely at the start. A leading `//` is
   *          protocol-relative and reads as external; a `//` further along is
   *          how an interpolated id smuggles one in — `/orders///evil.example`
   *          passes a "starts with a single slash" check and is still garbage.
   *   `:`    any scheme, INCLUDING `javascript:`, which has no slashes and
   *          slips straight past a `://` check
   *   `..`   traversal out of the intended section
   *   `\`, whitespace, control characters — normalised differently by
   *          different clients, which is how a filter gets bypassed
   */
  if (!/^\/[A-Za-z0-9/_.~-]*$/.test(link)) return null;
  if (link.includes('//') || link.includes('..')) return null;

  return link.slice(0, 300);
}

/* ========================================================================== *
 * Preferences
 * ========================================================================== */

/**
 * The channels this notification will actually use.
 *
 * Starts from the TYPE's declared set and removes what the recipient has
 * switched off. Intersection only — a preference cannot add a channel, so a
 * type declared IN_APP-only never sends email whatever is stored.
 *
 * Critical categories are exempt from suppression, and that decision lives in
 * `NotificationPreference.emailEnabledFor()` so it cannot be forgotten here.
 */
async function resolveChannels(type, recipientId) {
  const definition = typeDefinition(type);
  const declared = definition?.channels ?? [NOTIFICATION_CHANNEL.IN_APP];

  let preference = null;
  try {
    preference = await NotificationPreference.findOne({ user: recipientId });
  } catch (error) {
    // A preference read failing must not silence a notification. Defaulting to
    // "send it" is the correct direction: the cost of an extra email is far
    // lower than the cost of a missed payout alert.
    logger.warn('Could not read notification preferences', { message: error.message });
  }

  if (!preference) return [...declared];

  return declared.filter((channel) => {
    if (channel === NOTIFICATION_CHANNEL.EMAIL) {
      return preference.emailEnabledFor(definition.category);
    }
    if (channel === NOTIFICATION_CHANNEL.PUSH) {
      return preference.pushEnabledFor(definition.category);
    }
    return preference.inAppEnabledFor(definition.category);
  });
}

/* ========================================================================== *
 * Creation
 * ========================================================================== */

/**
 * Create one notification for one recipient.
 *
 * NEVER THROWS. Returns `{ created, notification?, reason? }`. Every caller is
 * an event subscriber, and a subscriber that throws is one the event bus has to
 * swallow — better to return a result the caller can log.
 *
 * @param {object} args
 * @param {string} args.type          a NOTIFICATION_TYPES key
 * @param {string} args.recipientId   a User id
 * @param {string} args.scope         the source entity kind, e.g. 'order'
 * @param {string} args.scopeId       the source entity id
 * @param {object} args.data          candidate variables; filtered to the allowlist
 */
export async function create({
  type,
  recipientId,
  recipientType,
  scope,
  scopeId,
  data = {},
  sourceEvent = null,
} = {}) {
  const definition = typeDefinition(type);
  if (!definition) return { created: false, reason: 'UNKNOWN_TYPE' };
  if (!recipientId || !mongoose.isValidObjectId(recipientId)) {
    return { created: false, reason: 'NO_RECIPIENT' };
  }

  /**
   * A recipient who no longer exists is not an error.
   *
   * Accounts get deleted, and an event about a six-month-old order can fire
   * afterwards. Returning quietly is correct; throwing would put a stack trace
   * in the log of a business flow that did nothing wrong (L11).
   */
  const recipient = await User.findById(recipientId).select('email status firstName').catch(() => null);
  if (!recipient) return { created: false, reason: 'RECIPIENT_NOT_FOUND' };

  const safeData = filterVariables(type, data);
  const link = buildLink(type, data);
  /**
   * A suspended account is not pushed to. Its sessions and handsets were ended
   * when it was suspended; queueing a push for it now would only wait for the
   * delivery worker to refuse it (which it would — it checks again at send
   * time). The in-app notification stands, for if the account comes back.
   */
  const channels = (await resolveChannels(type, recipientId)).filter(
    (channel) => !(channel === NOTIFICATION_CHANNEL.PUSH && recipient.status === 'SUSPENDED'),
  );

  // Every channel suppressed. Not a failure — the person asked for this.
  if (channels.length === 0) return { created: false, reason: 'SUPPRESSED' };

  const rendered = await notificationTemplateService.renderFor(
    type,
    NOTIFICATION_CHANNEL.IN_APP,
    safeData,
  );

  if (!rendered) return { created: false, reason: 'NO_TEMPLATE' };

  const idempotencyKey = keyFor({
    scope: scope ?? 'event',
    scopeId: scopeId ?? 'none',
    recipientId,
    type,
  });

  let notification;

  try {
    notification = await Notification.create({
      idempotencyKey,
      recipient: recipientId,
      recipientType: recipientType ?? definition.audience ?? RECIPIENT_TYPE.CUSTOMER,
      type,
      category: definition.category,
      channels,
      title: rendered.title,
      body: rendered.body,
      templateVersion: rendered.version,
      data: safeData,
      link,
      status: NOTIFICATION_STATUS.PENDING,
      sourceEvent,
    });
  } catch (error) {
    if (isDuplicateKey(error)) {
      // The expected outcome of a replayed event. Not a fault.
      const existing = await Notification.findOne({ idempotencyKey });
      return { created: false, notification: existing, reason: 'DUPLICATE' };
    }
    logger.error('Could not create notification', {
      failure: FAILURE.NOTIFICATION,
      type,
      message: error.message,
    });
    return { created: false, reason: 'ERROR' };
  }

  /**
   * The email delivery row, committed BEFORE any provider is contacted.
   *
   * This is the outbox proper: once this row exists, a worker will eventually
   * attempt it, and a crash between here and the send loses nothing. The
   * provider is never called from this function — a subscriber must not wait on
   * SMTP (L62).
   */
  /**
   * Phase P. The PUSH delivery row, on exactly the same terms as email:
   * committed before any provider is contacted, so a crash between here and
   * the send loses nothing and a subscriber never waits on a network call.
   *
   * `destination` is deliberately NULL. A push has no snapshot address — it
   * goes to whatever handsets the recipient has registered at SEND time,
   * because a device token rotates and a frozen one would be delivered to a
   * handset that no longer exists. The unique `{notification, channel}` index
   * still gives one push delivery per notification.
   */
  if (channels.includes(NOTIFICATION_CHANNEL.PUSH)) {
    try {
      await NotificationDelivery.create({
        notification: notification._id,
        channel: NOTIFICATION_CHANNEL.PUSH,
        recipient: recipientId,
        destination: null,
        status: DELIVERY_STATUS.PENDING,
        nextAttemptAt: new Date(),
      });
    } catch (error) {
      if (!isDuplicateKey(error)) {
        // The in-app notification stands regardless — a push that could not be
        // queued must never fail the business operation that caused it.
        logger.error('Could not queue a push delivery', {
          failure: FAILURE.NOTIFICATION,
          notification: notification._id.toString(),
          message: error.message,
        });
      }
    }
  }

  if (channels.includes(NOTIFICATION_CHANNEL.EMAIL)) {
    try {
      await NotificationDelivery.create({
        notification: notification._id,
        channel: NOTIFICATION_CHANNEL.EMAIL,
        recipient: recipientId,
        // Snapshotted. A later address change must not redirect an in-flight
        // retry — see the model.
        destination: recipient.email,
        status: DELIVERY_STATUS.PENDING,
        nextAttemptAt: new Date(),
      });
    } catch (error) {
      if (!isDuplicateKey(error)) {
        // The in-app notification stands regardless. That is the whole point of
        // keeping the two separate (L27).
        logger.error('Could not queue email delivery', {
          failure: FAILURE.NOTIFICATION,
          notificationId: String(notification._id),
          message: error.message,
        });
      }
    }
  } else {
    // In-app only: there is nothing to deliver, so dispatch is already done.
    notification.status = NOTIFICATION_STATUS.SENT;
    await notification.save().catch(() => {});
  }

  return { created: true, notification };
}

/**
 * Create the same notification for several recipients.
 *
 * Used for administrative alerts, where every administrator is told. Sequential
 * rather than parallel: these are a handful of rows, and a serial loop keeps a
 * single failure attributable instead of hidden inside a `Promise.all`.
 *
 * Failures are counted, never thrown.
 */
export async function createMany(recipientIds, payload) {
  const results = { created: 0, skipped: 0 };

  for (const recipientId of recipientIds ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const result = await create({ ...payload, recipientId });
    if (result.created) results.created += 1;
    else results.skipped += 1;
  }

  return results;
}

/**
 * Every administrator who should see operational alerts.
 *
 * Resolved by PERMISSION rather than by role name, so a future narrower
 * operations role receives them without this query being edited. Capped,
 * because a platform with two hundred administrators does not need two hundred
 * copies of every alert — and an unbounded fan-out is how a notification system
 * becomes the reason a database is slow.
 */
export async function adminRecipients({ limit = 25 } = {}) {
  const admins = await User.find({ roles: 'ADMIN', status: 'ACTIVE' })
    .select('_id')
    .limit(limit)
    .catch(() => []);

  return admins.map((admin) => admin._id);
}

/* ========================================================================== *
 * Reading — the recipient's own
 * ========================================================================== */

/**
 * A recipient's notification list.
 *
 * SCOPED BY `recipient` IN THE QUERY, always. There is no code path that lists
 * notifications without it, so there is no shape of request that returns
 * somebody else's (L8).
 *
 * Filters on `channels` containing IN_APP rather than on `status`, so an
 * email-only failure never hides the in-app copy.
 */
export async function listFor(
  recipientId,
  { recipientType, page = 1, limit = 20, unreadOnly = false, readOnly = false } = {},
) {
  const filter = {
    recipient: recipientId,
    channels: NOTIFICATION_CHANNEL.IN_APP,
  };
  if (recipientType) filter.recipientType = recipientType;
  if (unreadOnly) filter.readAt = null;
  else if (readOnly) filter.readAt = { $ne: null };

  const [items, total] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Notification.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * The unread count.
 *
 * `countDocuments` against the partial index on `readAt: null`, so the query
 * touches only unread rows. A user with ten thousand read notifications and
 * three unread gets an index scan of three entries — which is what makes this
 * affordable to poll (L6, L46).
 */
export async function unreadCountFor(recipientId, { recipientType } = {}) {
  const filter = {
    recipient: recipientId,
    channels: NOTIFICATION_CHANNEL.IN_APP,
    readAt: null,
  };
  if (recipientType) filter.recipientType = recipientType;

  return Notification.countDocuments(filter);
}

/**
 * Mark one read.
 *
 * The recipient is part of the FILTER, not checked afterwards. A stranger's id
 * matches nothing and gets 404 — never 403, which would confirm the id exists
 * and turn a guess into an enumeration oracle (L8).
 *
 * Conditional on `readAt: null`, so marking an already-read notification is a
 * no-op rather than moving the timestamp forward.
 */
export async function markRead(notificationId, recipientId) {
  if (!mongoose.isValidObjectId(notificationId)) throw ApiError.notFound('Notification not found');

  const notification = await Notification.findOne({
    _id: notificationId,
    recipient: recipientId,
  });

  if (!notification) throw ApiError.notFound('Notification not found');

  if (!notification.readAt) {
    await Notification.updateOne(
      { _id: notification._id, recipient: recipientId, readAt: null },
      { $set: { readAt: new Date() } },
    );
  }

  return Notification.findById(notification._id);
}

/** Mark everything read. One update, scoped to the caller. */
export async function markAllRead(recipientId, { recipientType } = {}) {
  const filter = { recipient: recipientId, readAt: null };
  if (recipientType) filter.recipientType = recipientType;

  const result = await Notification.updateMany(filter, { $set: { readAt: new Date() } });
  return { updated: result.modifiedCount ?? 0 };
}

/* ========================================================================== *
 * Administration
 * ========================================================================== */

export async function listForAdmin({
  page = 1,
  limit = 20,
  recipientId,
  type,
  category,
  status,
  recipientType,
} = {}) {
  const filter = {};
  if (recipientId && mongoose.isValidObjectId(recipientId)) filter.recipient = recipientId;
  if (type) filter.type = type;
  if (category) filter.category = category;
  if (status) filter.status = status;
  if (recipientType) filter.recipientType = recipientType;

  const [items, total] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Notification.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

export async function loadForAdmin(notificationId) {
  if (!mongoose.isValidObjectId(notificationId)) throw ApiError.notFound('Notification not found');
  const notification = await Notification.findById(notificationId);
  if (!notification) throw ApiError.notFound('Notification not found');
  return notification;
}

/**
 * Platform notification counts, for the admin dashboard.
 *
 * Aggregated IN THE DATABASE. Notifications are the fastest-growing collection
 * in the system after the ledger; a console that loaded them to count them
 * would work for a fortnight.
 */
export async function platformTotals() {
  const [byStatus, byDelivery] = await Promise.all([
    Notification.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    NotificationDelivery.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  const shape = (rows) => Object.fromEntries(rows.map((row) => [row._id, row.count]));
  const deliveries = shape(byDelivery);

  return {
    notifications: shape(byStatus),
    deliveries,
    /** The one figure that needs a human: sends nobody can account for. */
    needsAttention:
      (deliveries[DELIVERY_STATUS.UNKNOWN] ?? 0) +
      (deliveries[DELIVERY_STATUS.PERMANENTLY_FAILED] ?? 0),
  };
}

export const notificationService = Object.freeze({
  keyFor,
  create,
  createMany,
  adminRecipients,
  listFor,
  unreadCountFor,
  markRead,
  markAllRead,
  listForAdmin,
  loadForAdmin,
  platformTotals,
});

export default notificationService;
