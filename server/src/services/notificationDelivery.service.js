import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Notification from '../models/Notification.js';
import NotificationDelivery from '../models/NotificationDelivery.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { FAILURE } from '../constants/observability.js';
import env from '../config/env.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import notificationTemplateService from './notificationTemplate.service.js';
import { getEmailProvider, emailConfigured } from './notification/providers/index.js';
import { getPushProvider, pushConfigured } from './notification/pushProviders/index.js';
import notificationDeviceService from './notificationDevice.service.js';
import { SEND_STATUS, normaliseSendResult } from './notification/provider.contract.js';
import {
  DELIVERY_STATUS,
  FAILURE_KIND,
  NOTIFICATION_CHANNEL,
  NOTIFICATION_STATUS,
  pushLockScreenText,
} from '../constants/notifications.js';

/**
 * ==========================================================================
 *  DELIVERY WORKER — the only code that talks to an email provider.
 * ==========================================================================
 *
 * Everything here is arranged around two questions: can two workers send the
 * same email, and can a crashed worker lose one? The four mechanisms below are
 * what make both answers no.
 *
 * -------------------------------------------------------------------------
 * 1. THE CLAIM IS ATOMIC AND CONDITIONAL
 * -------------------------------------------------------------------------
 *     findOneAndUpdate(
 *       { _id, status: {$in: [PENDING, RETRYING]}, nextAttemptAt: {$lte: now} },
 *       { status: PROCESSING, leaseUntil: now + lease }
 *     )
 *
 * Ten workers racing for one delivery: one gets a document back, nine get null.
 * There is no read-then-write window for them both to pass through. A worker
 * that gets null moves on; it is not an error and is not logged as one.
 *
 * -------------------------------------------------------------------------
 * 2. THE LEASE MAKES A CRASH SURVIVABLE
 * -------------------------------------------------------------------------
 * A claim stamps `leaseUntil`. If the process dies mid-send, nothing resets the
 * row — but the lease expires, and `recoverStale()` returns it to RETRYING.
 *
 * Without that, a delivery whose worker was killed sits in PROCESSING forever:
 * excluded from the retry query, never sent, never reported. That is the
 * quietest way for a notification system to stop working (L25).
 *
 * -------------------------------------------------------------------------
 * 3. THE PROVIDER KEY IS DERIVED, NEVER REGENERATED
 * -------------------------------------------------------------------------
 * `notification-delivery:<_id>` — a pure function of the delivery id. Every
 * attempt computes the same string, so a provider that supports idempotency
 * recognises a retry rather than sending a second copy. It is not stored
 * anywhere a code path could "refresh" it.
 *
 * -------------------------------------------------------------------------
 * 4. FAILURES ARE CLASSIFIED BEFORE THEY ARE RETRIED
 * -------------------------------------------------------------------------
 *   PERMANENT  — invalid address, rejected content. NEVER retried. Retrying a
 *                permanent bounce burns attempts and damages sender reputation
 *                with the provider, which affects every other recipient.
 *   TRANSIENT  — timeout, rate limit, 5xx. Retried with backoff, bounded.
 *   UNKNOWN    — the provider did not say. NOT retried automatically: it may
 *                have sent, and a retry would double-send. Parks for a human.
 *
 * -------------------------------------------------------------------------
 * WHAT THIS SERVICE NEVER DOES
 * -------------------------------------------------------------------------
 *   - Decide who gets a notification. That is the subscriber's.
 *   - Decide whether a preference applies. That is `notification.service.js`.
 *   - Run inside a business transaction. It is called by a sweep or an
 *     administrator, never by an order (L62).
 *   - Mark a delivery SENT without a provider result that says so.
 */

/** Identifies which process holds a lease. Diagnostic; the lease is the guard. */
const WORKER_ID = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;

const MINUTE_MS = 60_000;

/**
 * The provider-facing idempotency key. Derived, never stored. See mechanism 3.
 */
export function providerKeyFor(delivery) {
  return `notification-delivery:${delivery._id.toString()}`;
}

/**
 * When the next attempt may happen.
 *
 * The schedule comes from `NOTIFICATION_RETRY_MINUTES` (default 1, 5, 30) and
 * the last value repeats if attempts outlast the list. Minutes, never seconds:
 * a sub-minute retry loop against a provider that is already rate-limiting you
 * is a denial of service you are running against yourself (L21).
 */
export function nextAttemptDelayMs(attemptNumber) {
  const schedule = env.notificationRetryMinutes?.length
    ? env.notificationRetryMinutes
    : [1, 5, 30];

  const index = Math.min(Math.max(attemptNumber - 1, 0), schedule.length - 1);
  return schedule[index] * MINUTE_MS;
}

/* ========================================================================== *
 * The claim
 * ========================================================================== */

/**
 * Take exclusive ownership of one delivery.
 *
 * THE CONCURRENCY GUARD. Returns the claimed document, or null if somebody else
 * got there first. Null is a normal outcome, not a failure.
 *
 * The filter accepts a delivery that is PROCESSING with an EXPIRED lease — that
 * is the crash recovery path, and folding it into the claim means a stale row
 * is picked up by whichever worker reaches it first rather than needing a
 * separate rescue pass to run beforehand.
 */
async function claim(deliveryId, { now = new Date() } = {}) {
  /**
   * THE LEASE RUNS FROM THE MOMENT OF THE CLAIM, not from the start of the
   * sweep. `processDue` reads its clock once and then claims and sends one
   * delivery at a time; with fifty due and a slow provider, the last claim can
   * come minutes after that clock was read. A lease measured from the sweep's
   * start would already be expired as it was granted, and another instance
   * would take the delivery while this one is still sending it.
   *
   * The later of the two clocks, so a sweep handed a future `now` (tests,
   * catch-up) still gets at least the lease it asked for.
   */
  const leaseFrom = Math.max(now.getTime(), Date.now());
  const leaseUntil = new Date(leaseFrom + env.NOTIFICATION_LEASE_MINUTES * MINUTE_MS);

  return NotificationDelivery.findOneAndUpdate(
    {
      _id: deliveryId,
      $or: [
        {
          status: { $in: [DELIVERY_STATUS.PENDING, DELIVERY_STATUS.RETRYING] },
          nextAttemptAt: { $lte: now },
        },
        // Crash recovery: a lease nobody renewed.
        { status: DELIVERY_STATUS.PROCESSING, leaseUntil: { $lt: now } },
      ],
    },
    {
      $set: {
        status: DELIVERY_STATUS.PROCESSING,
        processingStartedAt: now,
        leaseUntil,
        leaseOwner: WORKER_ID,
      },
      $inc: { attempts: 1 },
    },
    { new: true },
  );
}

/* ========================================================================== *
 * Sending
 * ========================================================================== */

/**
 * Attempt one delivery.
 *
 * The provider call happens OUTSIDE any transaction and outside the claim
 * update. It is a network call to a third party; holding a database lock across
 * it would let one slow provider stall the whole sweep.
 *
 * A THROW IS UNKNOWN, NOT FAILURE. If the call itself blows up — DNS, socket,
 * anything — we do not know whether the message went. Treating that as failure
 * would schedule a retry that might double-send.
 */
async function attempt(delivery) {
  const notification = await Notification.findById(delivery.notification);

  if (!notification) {
    // The notification is gone but the delivery survived. Nothing to send, and
    // nothing a retry could fix.
    return finalise(delivery, {
      status: DELIVERY_STATUS.PERMANENTLY_FAILED,
      failureKind: FAILURE_KIND.PERMANENT,
      failure: 'The notification this delivery belongs to no longer exists.',
    });
  }

  /**
   * Phase P. The CHANNEL chooses the transport. Everything around it — the
   * lease, the retry schedule, the UNKNOWN rule, the attempt history — is
   * shared, because push and email have the same shape: an external service
   * that can succeed, fail, be slow, or not answer.
   *
   * Dispatched before the destination check because a push has no destination
   * in the email sense. It goes to whatever handsets the recipient has
   * registered, resolved at SEND time — snapshotting a token would freeze a
   * value that legitimately rotates.
   */
  if (delivery.channel === NOTIFICATION_CHANNEL.PUSH) {
    return attemptPush(delivery, notification);
  }

  if (!delivery.destination) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.PERMANENTLY_FAILED,
      failureKind: FAILURE_KIND.PERMANENT,
      failure: 'No destination address was recorded for this recipient.',
    });
  }

  /**
   * Email not configured: SKIPPED, not failed and not pretended.
   *
   * A deployment with no provider still creates notifications and still shows
   * them in-app. Recording these as SENT would be a lie that nobody discovers
   * until a customer says they never got anything (L60).
   */
  if (!emailConfigured()) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SKIPPED,
      failure: 'Email delivery is not configured on this deployment.',
    });
  }

  const provider = getEmailProvider();
  if (!provider) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SKIPPED,
      failure: 'No email provider is available.',
    });
  }

  const rendered = await notificationTemplateService.renderFor(
    notification.type,
    NOTIFICATION_CHANNEL.EMAIL,
    notification.data ?? {},
  );

  if (!rendered) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.PERMANENTLY_FAILED,
      failureKind: FAILURE_KIND.PERMANENT,
      failure: 'No email template exists for this notification type.',
    });
  }

  const startedAt = Date.now();
  let result;

  try {
    result = normaliseSendResult(
      await provider.send({
        to: delivery.destination,
        subject: rendered.subject,
        text: rendered.body,
        // The escaped variant. The only one that reaches a mail client's HTML
        // renderer — see notificationTemplate.service.js.
        html: rendered.html,
        idempotencyKey: providerKeyFor(delivery),
        notificationId: notification._id.toString(),
      }),
    );
  } catch (error) {
    // Transport failure. We do not know what happened, so we say so.
    logger.error('Email provider threw', {
      failure: FAILURE.NOTIFICATION,
      deliveryId: String(delivery._id),
      // The message only. Never the payload — it carries an address and a body.
      message: error.message,
    });
    result = {
      status: SEND_STATUS.UNKNOWN,
      providerReference: null,
      failureKind: FAILURE_KIND.UNKNOWN,
      failure: 'The email provider could not be reached.',
    };
  }

  const durationMs = Date.now() - startedAt;

  if (result.status === SEND_STATUS.SENT) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SENT,
      providerReference: result.providerReference,
      provider: provider.name,
      durationMs,
    });
  }

  if (result.status === SEND_STATUS.UNKNOWN) {
    // Parks. Never retried automatically — see mechanism 4.
    return finalise(delivery, {
      status: DELIVERY_STATUS.UNKNOWN,
      failureKind: FAILURE_KIND.UNKNOWN,
      failure: result.failure,
      provider: provider.name,
      durationMs,
    });
  }

  /* --- FAILED: retry only if it is worth retrying --------------------- */

  const permanent = result.failureKind === FAILURE_KIND.PERMANENT;
  const exhausted = delivery.attempts >= env.NOTIFICATION_MAX_ATTEMPTS;

  if (permanent || exhausted) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.PERMANENTLY_FAILED,
      failureKind: result.failureKind,
      failure: permanent
        ? result.failure
        : `${result.failure ?? 'Delivery failed'} (gave up after ${delivery.attempts} attempts)`,
      provider: provider.name,
      durationMs,
    });
  }

  return finalise(delivery, {
    status: DELIVERY_STATUS.RETRYING,
    failureKind: result.failureKind,
    failure: result.failure,
    provider: provider.name,
    durationMs,
    nextAttemptAt: new Date(Date.now() + nextAttemptDelayMs(delivery.attempts)),
  });
}

/**
 * ==========================================================================
 *  PUSH ATTEMPT  (Phase P C9)
 * ==========================================================================
 *
 * The same lifecycle as email. Every difference below is a push-specific FACT,
 * not a second policy:
 *
 *   - the destination is resolved at send time from the live device list;
 *   - a recipient with no handset is SKIPPED, not failed — most people never
 *     install an app, and that is not an error;
 *   - a partial batch is a SUCCESS. Retrying because one of three handsets was
 *     dead would re-notify the two that already received it;
 *   - permanently rejected tokens DEACTIVATE their devices, so a dead handset
 *     is not retried on every notification for ever;
 *   - the recipient is RE-CHECKED here, at send time. A push queued before the
 *     account was suspended is skipped, not sent.
 */
async function attemptPush(delivery, notification) {
  /**
   * Is the recipient still somebody we may push to? Asked now, not when the
   * delivery was queued — suspension can land in between, and a retry can
   * come hours later. Skipped, not failed: nothing about it should be retried.
   */
  const eligibility = await notificationDeviceService.pushEligibility(delivery.recipient);
  if (!eligibility.eligible) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SKIPPED,
      failure:
        eligibility.reason === 'RECIPIENT_SUSPENDED'
          ? 'The recipient account is suspended.'
          : 'The recipient account no longer exists.',
    });
  }

  if (!pushConfigured()) {
    // SKIPPED, honestly. The in-app notification stands regardless.
    return finalise(delivery, {
      status: DELIVERY_STATUS.SKIPPED,
      failure: 'Push delivery is not configured on this deployment.',
    });
  }

  const provider = getPushProvider();
  if (!provider) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SKIPPED,
      failure: 'No push provider is available.',
    });
  }

  const tokens = await notificationDeviceService.deliverableTokens(delivery.recipient);

  if (tokens.length === 0) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SKIPPED,
      // Includes handsets whose sign-in has ended — see deliverableTokens.
      failure: 'The recipient has no signed-in device.',
    });
  }

  const lockScreen = pushLockScreenText(notification.category);

  const startedAt = Date.now();
  let result;

  try {
    result = await provider.send({
      tokens,
      /**
       * A GENERIC payload, deliberately (C7, Security Fix 2).
       *
       * A push appears on a lock screen, in a notification shade and on a
       * paired watch — none of which the recipient controls who is looking at.
       * So the in-app title and body, which name orders, amounts, people and
       * an administrator's reasons, never go out. The text is fixed per
       * category (`pushLockScreenText`) and has no variables.
       *
       * The data carries the notification's id and nothing else — no link, no
       * order id. The app exchanges the id for the destination by asking the
       * server, as whoever is signed in; the server answers only the
       * notification's own recipient, so a tap on somebody else's push leads
       * nowhere.
       */
      title: lockScreen.title,
      body: lockScreen.body,
      data: {
        notificationId: notification._id.toString(),
      },
      idempotencyKey: providerKeyFor(delivery),
      notificationId: notification._id.toString(),
    });
  } catch (error) {
    // A throw is UNKNOWN, never failure: an accepted batch and a rejected one
    // look identical when the call itself dies.
    return finalise(delivery, {
      status: DELIVERY_STATUS.UNKNOWN,
      failureKind: FAILURE_KIND.UNKNOWN,
      failure: error?.message ?? 'The push provider call did not complete.',
      provider: provider.name,
      durationMs: Date.now() - startedAt,
    });
  }

  // Dead handsets are cleaned up whatever the outcome — a provider reports
  // them alongside a success as readily as alongside a failure.
  if (Array.isArray(result?.invalidTokens) && result.invalidTokens.length > 0) {
    await notificationDeviceService
      .deactivateInvalidTokens(result.invalidTokens)
      .catch(() => {});
  }

  const durationMs = Date.now() - startedAt;

  if (result?.status === 'SENT') {
    return finalise(delivery, {
      status: DELIVERY_STATUS.SENT,
      providerReference: result.providerReference ?? null,
      provider: provider.name,
      durationMs,
    });
  }

  if (result?.status === 'UNKNOWN') {
    return finalise(delivery, {
      status: DELIVERY_STATUS.UNKNOWN,
      failureKind: FAILURE_KIND.UNKNOWN,
      failure: result.failure ?? 'The push provider did not confirm delivery.',
      provider: provider.name,
      durationMs,
    });
  }

  // FAILED. The SAME retry decision email uses: permanent, or out of attempts,
  // ends it; anything else is scheduled with the shared backoff.
  const permanent = result?.failureKind === 'PERMANENT';
  const exhausted = delivery.attempts >= env.NOTIFICATION_MAX_ATTEMPTS;

  if (permanent || exhausted) {
    return finalise(delivery, {
      status: DELIVERY_STATUS.PERMANENTLY_FAILED,
      failureKind: permanent ? FAILURE_KIND.PERMANENT : FAILURE_KIND.TEMPORARY,
      failure: permanent
        ? result?.failure
        : `${result?.failure ?? 'Push failed'} (gave up after ${delivery.attempts} attempts)`,
      provider: provider.name,
      durationMs,
    });
  }

  return finalise(delivery, {
    status: DELIVERY_STATUS.RETRYING,
    failureKind: FAILURE_KIND.TEMPORARY,
    failure: result?.failure,
    provider: provider.name,
    durationMs,
    nextAttemptAt: new Date(Date.now() + nextAttemptDelayMs(delivery.attempts)),
  });
}

/**
 * Record an outcome and release the lease.
 *
 * CONDITIONAL on the delivery still being PROCESSING and still held by THIS
 * worker. If a lease expired and somebody else took over mid-send, this write
 * lands on nothing rather than overwriting their result — which is what stops
 * a slow worker from resurrecting a stale outcome.
 */
async function finalise(delivery, outcome) {
  const now = new Date();

  const update = {
    $set: {
      status: outcome.status,
      leaseUntil: null,
      leaseOwner: null,
      failureReason: outcome.failure ?? null,
      lastFailureKind: outcome.failureKind ?? null,
      ...(outcome.provider && { provider: outcome.provider }),
      ...(outcome.providerReference && { providerReference: outcome.providerReference }),
      ...(outcome.status === DELIVERY_STATUS.SENT && { sentAt: now }),
      ...(outcome.nextAttemptAt && { nextAttemptAt: outcome.nextAttemptAt }),
    },
    $push: {
      attemptHistory: {
        at: now,
        status: outcome.status,
        failureKind: outcome.failureKind ?? null,
        reason: outcome.failure ?? null,
        providerReference: outcome.providerReference ?? null,
        durationMs: outcome.durationMs ?? null,
      },
    },
  };

  await NotificationDelivery.updateOne(
    { _id: delivery._id, status: DELIVERY_STATUS.PROCESSING, leaseOwner: WORKER_ID },
    update,
  );

  await rollUpNotificationStatus(delivery.notification);

  return { deliveryId: delivery._id.toString(), status: outcome.status };
}

/**
 * Reflect the deliveries' outcome on the notification's aggregate status.
 *
 * Purely informational — it does NOT gate in-app visibility, which is what
 * keeps a failed email from hiding a notification the recipient can already
 * see (L27).
 */
async function rollUpNotificationStatus(notificationId) {
  const deliveries = await NotificationDelivery.find({ notification: notificationId }).select(
    'status',
  );

  if (deliveries.length === 0) return;

  const statuses = deliveries.map((delivery) => delivery.status);
  const settled = statuses.every((status) =>
    [
      DELIVERY_STATUS.SENT,
      DELIVERY_STATUS.PERMANENTLY_FAILED,
      DELIVERY_STATUS.SKIPPED,
      DELIVERY_STATUS.UNKNOWN,
    ].includes(status),
  );

  if (!settled) return;

  const anySent = statuses.some((status) =>
    [DELIVERY_STATUS.SENT, DELIVERY_STATUS.SKIPPED].includes(status),
  );

  await Notification.updateOne(
    { _id: notificationId },
    { $set: { status: anySent ? NOTIFICATION_STATUS.SENT : NOTIFICATION_STATUS.FAILED } },
  ).catch(() => {});
}

/* ========================================================================== *
 * The sweep
 * ========================================================================== */

/**
 * Process everything that is due.
 *
 * IDEMPOTENT AND SAFE TO RUN CONCURRENTLY: each delivery is claimed
 * individually, so two sweeps running at once simply divide the work rather
 * than duplicating it.
 *
 * Bounded by `limit`. A sweep that tried to drain a backlog of fifty thousand
 * in one pass would hold a connection for minutes and time out — better to take
 * a slice and be called again (L64).
 */
export async function processDue({ limit = 50, now = new Date() } = {}) {
  const due = await NotificationDelivery.find({
    $or: [
      {
        status: { $in: [DELIVERY_STATUS.PENDING, DELIVERY_STATUS.RETRYING] },
        nextAttemptAt: { $lte: now },
      },
      { status: DELIVERY_STATUS.PROCESSING, leaseUntil: { $lt: now } },
    ],
  })
    .sort({ nextAttemptAt: 1 })
    .limit(limit)
    .select('_id');

  const results = { claimed: 0, sent: 0, retrying: 0, failed: 0, unknown: 0, skipped: 0 };

  for (const candidate of due) {
    // eslint-disable-next-line no-await-in-loop
    const claimed = await claim(candidate._id, { now });
    // Somebody else took it. Normal, not an error.
    if (!claimed) continue;

    results.claimed += 1;

    // eslint-disable-next-line no-await-in-loop
    const outcome = await attempt(claimed).catch((error) => {
      logger.error('Delivery attempt threw', {
        failure: FAILURE.NOTIFICATION,
        deliveryId: String(candidate._id),
        message: error.message,
      });
      return null;
    });

    if (!outcome) continue;

    if (outcome.status === DELIVERY_STATUS.SENT) results.sent += 1;
    else if (outcome.status === DELIVERY_STATUS.RETRYING) results.retrying += 1;
    else if (outcome.status === DELIVERY_STATUS.PERMANENTLY_FAILED) results.failed += 1;
    else if (outcome.status === DELIVERY_STATUS.UNKNOWN) results.unknown += 1;
    else if (outcome.status === DELIVERY_STATUS.SKIPPED) results.skipped += 1;
  }

  return results;
}

/**
 * Return deliveries whose worker died to a retryable state.
 *
 * `processDue` already picks up expired leases, so this exists for the case
 * where a stale row should be visible as RETRYING in the admin screen rather
 * than sitting in PROCESSING looking healthy. Conditional on the lease actually
 * having expired, so a live worker's row is never stolen.
 */
export async function recoverStale({ now = new Date(), limit = 200 } = {}) {
  const stale = await NotificationDelivery.find({
    status: DELIVERY_STATUS.PROCESSING,
    leaseUntil: { $lt: now },
  })
    .limit(limit)
    .select('_id attempts');

  let recovered = 0;

  for (const delivery of stale) {
    // eslint-disable-next-line no-await-in-loop
    const result = await NotificationDelivery.updateOne(
      { _id: delivery._id, status: DELIVERY_STATUS.PROCESSING, leaseUntil: { $lt: now } },
      {
        $set: {
          status: DELIVERY_STATUS.RETRYING,
          leaseUntil: null,
          leaseOwner: null,
          nextAttemptAt: now,
          failureReason: 'The worker processing this delivery did not finish.',
          lastFailureKind: FAILURE_KIND.UNKNOWN,
        },
      },
    );

    if (result.modifiedCount > 0) recovered += 1;
  }

  return { recovered, examined: stale.length };
}

/* ========================================================================== *
 * Administration
 * ========================================================================== */

/**
 * Retry one delivery, by hand.
 *
 * Makes it due NOW and returns it to RETRYING; the sweep does the rest. It does
 * NOT send inline, so an administrator clicking retry does not sit waiting on
 * SMTP inside a request.
 *
 * A SENT delivery is refused — there is nothing to retry, and re-sending would
 * mean a second email to somebody who already got one. A PERMANENTLY_FAILED one
 * IS allowed, because an operator who has fixed the underlying cause (a
 * corrected address, a provider re-enabled) is making an informed decision the
 * automatic policy could not (L49).
 */
export async function retry(deliveryId, { actorId = null, req } = {}) {
  if (!mongoose.isValidObjectId(deliveryId)) throw ApiError.notFound('Delivery not found');

  const delivery = await NotificationDelivery.findById(deliveryId);
  if (!delivery) throw ApiError.notFound('Delivery not found');

  if (delivery.status === DELIVERY_STATUS.SENT) {
    throw ApiError.conflict('This message was already sent. Retrying would send it twice.');
  }
  if (delivery.status === DELIVERY_STATUS.PROCESSING) {
    throw ApiError.conflict('This delivery is being attempted right now.');
  }

  await NotificationDelivery.updateOne(
    { _id: delivery._id, status: { $ne: DELIVERY_STATUS.SENT } },
    {
      $set: {
        status: DELIVERY_STATUS.RETRYING,
        nextAttemptAt: new Date(),
        // Reset the count so a manual retry gets the full attempt budget again.
        // An operator retrying has usually changed something; making them fight
        // an exhausted counter would just mean they ask an engineer instead.
        attempts: 0,
        failureReason: null,
      },
    },
  );

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.NOTIFICATION_RETRIED,
    resourceType: 'NotificationDelivery',
    resourceId: delivery._id,
    message: `Retry requested for a ${delivery.channel} delivery`,
    // No address, no body. An audit row is read by more people than the message.
    after: { previousStatus: delivery.status, attempts: delivery.attempts },
  }).catch(() => {});

  return NotificationDelivery.findById(deliveryId);
}

export async function listForAdmin({ page = 1, limit = 20, status, channel, notificationId } = {}) {
  const filter = {};
  if (status) filter.status = status;
  if (channel) filter.channel = channel;
  if (notificationId && mongoose.isValidObjectId(notificationId)) {
    filter.notification = notificationId;
  }

  const [items, total] = await Promise.all([
    NotificationDelivery.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    NotificationDelivery.countDocuments(filter),
  ]);

  return { items, total, page, limit };
}

/**
 * Deliveries that need a human.
 *
 * UNKNOWN, permanently failed, and anything stuck in PROCESSING past its lease.
 * The last group is the one that would otherwise go unnoticed — it looks
 * healthy in every list until somebody asks why a message never arrived.
 */
export async function listExceptions({ limit = 50, now = new Date() } = {}) {
  const [unknown, failed, stuck] = await Promise.all([
    NotificationDelivery.find({ status: DELIVERY_STATUS.UNKNOWN })
      .sort({ createdAt: -1 })
      .limit(limit),
    NotificationDelivery.find({ status: DELIVERY_STATUS.PERMANENTLY_FAILED })
      .sort({ createdAt: -1 })
      .limit(limit),
    NotificationDelivery.find({ status: DELIVERY_STATUS.PROCESSING, leaseUntil: { $lt: now } })
      .sort({ processingStartedAt: 1 })
      .limit(limit),
  ]);

  return {
    unknown: unknown.map((delivery) => delivery.toAdminJSON()),
    permanentlyFailed: failed.map((delivery) => delivery.toAdminJSON()),
    stuck: stuck.map((delivery) => delivery.toAdminJSON()),
    total: unknown.length + failed.length + stuck.length,
    emailConfigured: emailConfigured(),
  };
}

export const notificationDeliveryService = Object.freeze({
  processDue,
  recoverStale,
  retry,
  listForAdmin,
  listExceptions,
  providerKeyFor,
  nextAttemptDelayMs,
  WORKER_ID,
});

export default notificationDeliveryService;
