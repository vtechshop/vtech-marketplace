import { notificationDeliveryService } from '../services/notificationDelivery.service.js';

/**
 * ==========================================================================
 *  NOTIFICATION DELIVERY — send what is due, recover what a crash left behind
 * ==========================================================================
 *
 * Every email and push leaves the building through a NotificationDelivery row
 * that `notificationDelivery.processDue()` claims and sends. That function was
 * only ever called by an administrator (`POST /admin/notification-deliveries/
 * process`) or by an external cron the deployment guide asked operators to set
 * up — with an admin access token that expires in fifteen minutes. Left alone,
 * rows sat PENDING and no email or push was ever sent, silently. This is the
 * one entry point the in-process scheduler calls instead.
 *
 * It adds no rule of its own. Who is notified, preferences, templates, the
 * retry schedule, the attempt limit, the PERMANENT / TRANSIENT / UNKNOWN rules
 * and the provider idempotency key all stay in the delivery service.
 *
 * ORDER: RECOVER, THEN SEND.
 * `recoverStale()` returns rows whose worker died mid-send (PROCESSING with an
 * expired lease) to RETRYING, so the admin screen shows them as retryable
 * rather than "processing" for ever. `processDue()` then sends them. It would
 * re-claim an expired lease on its own; recovering first only makes the state
 * honest in between.
 *
 * SAFE TO RUN AGAIN, AND FROM TWO PROCESSES. Each delivery is claimed with one
 * conditional update, so two sweeps divide the work rather than duplicating
 * it; recovery is conditional on the lease having expired, so a live worker's
 * row is never taken; an outcome is written only by the worker that holds the
 * lease; and a retried send carries the same idempotency key, so the provider
 * recognises a repeat.
 */

/** Deliveries sent per run. If more are due, the next run takes the next batch. */
export const DEFAULT_LIMIT = 50;

/** Stale rows examined per run. Recovery is one conditional update each. */
export const DEFAULT_RECOVER_LIMIT = 200;

export async function runNotificationDeliveries({
  limit = DEFAULT_LIMIT,
  recoverLimit = DEFAULT_RECOVER_LIMIT,
  now = new Date(),
} = {}) {
  let recovery = { recovered: 0, examined: 0 };
  let recoveryError = null;

  try {
    recovery = await notificationDeliveryService.recoverStale({ now, limit: recoverLimit });
  } catch (error) {
    // Sending must not wait on recovery: processDue picks up an expired lease
    // itself. Remember the failure and report it once both have been tried.
    recoveryError = error;
  }

  const delivery = await notificationDeliveryService.processDue({ limit, now });
  const result = { recovered: recovery.recovered, ...delivery };

  if (recoveryError) {
    const error = new Error(
      `Notification delivery recovery failed: ${recoveryError?.message ?? String(recoveryError)}`,
    );
    error.result = result;
    throw error;
  }

  return result;
}

/** Worth a log line when it touched a delivery: sent, retried, failed or recovered. */
export function isInteresting(result) {
  return (result?.claimed ?? 0) > 0 || (result?.recovered ?? 0) > 0;
}

export default runNotificationDeliveries;
