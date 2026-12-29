/**
 * ==========================================================================
 *  READINESS PROBES (Phase 7)
 * ==========================================================================
 *
 * LIVENESS IS NOT READINESS, AND `/health` IS LIVENESS
 * ---------------------------------------------------
 * Render polls `/health` to decide whether to keep the instance in rotation. It
 * must stay cheap, dependency-free and stable — a health check that runs a
 * database aggregation is a health check that fails under the load it is
 * supposed to detect, and one that changes shape breaks the platform's
 * expectations of it. `/health` is therefore untouched by this phase.
 *
 * Readiness is a different question asked by a different reader: not "is this
 * process alive" but "is this deployment able to do its job". It costs a query,
 * it names components, and it is polled by a monitor at human intervals rather
 * than by an orchestrator every few seconds.
 *
 * ---------------------------------------------------------------------------
 * WHAT A HEALTH ENDPOINT IS ALLOWED TO SAY
 * ---------------------------------------------------------------------------
 * `/health/ready` is UNAUTHENTICATED, because a probe cannot hold a token. So
 * it reports STATES, never VALUES: `"payment": { "configured": "mock" }` and
 * never a key, a URI, a DSN or a host. The precedent is already in the codebase
 * — `/api/v1/health` reports `cloudinary: 'configured' | 'not_configured'` —
 * and this follows it.
 *
 * Provider NAMES are reported. They are not secret: `mock` versus a gateway
 * name tells an operator whether the deployment can take money, which is the
 * entire question being asked, and it tells an attacker which public payment
 * gateway a shop uses — which is visible from the checkout page anyway.
 */

import mongoose from 'mongoose';
import env from '../config/env.js';
import { getDatabaseStatus } from '../config/database.js';
import { isCloudinaryConfigured } from '../config/cloudinary.js';
import NotificationDelivery from '../models/NotificationDelivery.js';
import { DELIVERY_STATUS } from '../constants/notifications.js';
import { resolutionStatus } from './providers/index.js';

/** Component states, in the order an operator cares about them. */
export const COMPONENT_STATE = Object.freeze({
  OK: 'ok',
  DEGRADED: 'degraded',
  DOWN: 'down',
  UNKNOWN: 'unknown',
});

/**
 * Deliveries stuck long enough to mean the worker is not running.
 *
 * Ten minutes, against a retry schedule measured in minutes: long enough that
 * an ordinary backlog or a slow provider does not raise it, short enough that a
 * worker which died after the last deploy is caught the same morning rather
 * than when somebody asks why no emails went out.
 */
const QUEUE_STALL_MINUTES = 10;

/**
 * Is the database actually usable, or merely connected?
 *
 * `readyState === 1` means the driver believes it has a connection. It can hold
 * that belief through a network partition until a socket timeout fires, which
 * is exactly the window a readiness probe exists to catch. A `ping` costs one
 * round trip and answers the question that was asked.
 */
export async function databaseHealth() {
  const status = getDatabaseStatus();

  if (status.readyState !== 1) {
    return { state: COMPONENT_STATE.DOWN, ...status };
  }

  try {
    const started = Date.now();
    await mongoose.connection.db.admin().ping();
    return { state: COMPONENT_STATE.OK, ...status, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      state: COMPONENT_STATE.DOWN,
      ...status,
      // The message only. A driver error can carry the connection string.
      reason: error?.name ?? 'ping failed',
    };
  }
}

/**
 * Which rails this deployment can actually use.
 *
 * `mock` is reported as DEGRADED rather than DOWN, deliberately. The platform
 * runs: people browse, order, and see notifications in-app. What it cannot do
 * is take money or pay anyone, and `degraded` is the honest word for a
 * marketplace in that state. Reporting DOWN would make a development machine
 * look broken and would train everyone to ignore the field.
 */
export function providerHealth() {
  const telemetry = resolutionStatus();

  const rail = (name, configured, live) => ({
    name,
    configured,
    state: live ? COMPONENT_STATE.OK : COMPONENT_STATE.DEGRADED,
  });

  return {
    payment: {
      ...rail('payment', env.PAYMENT_PROVIDER, env.paymentLive),
      // Whether callbacks can be authenticated at all — a live gateway without
      // a shared secret cannot confirm a single order.
      // Cashfree signs callbacks with its client secret instead.
      webhookSecret: (env.PAYMENT_PROVIDER === 'cashfree' ? env.CASHFREE_CLIENT_SECRET : env.PAYMENT_WEBHOOK_SECRET)
        ? 'configured'
        : 'missing',
    },
    payout: rail('payout', env.PAYOUT_PROVIDER, env.PAYOUT_PROVIDER !== 'mock'),
    email: {
      ...rail('email', env.EMAIL_PROVIDER, env.EMAIL_PROVIDER !== 'mock' && Boolean(env.EMAIL_FROM)),
      sender: env.EMAIL_FROM ? 'configured' : 'missing',
    },
    push: rail('push', env.PUSH_PROVIDER, env.PUSH_PROVIDER !== 'mock'),
    media: {
      name: 'media',
      configured: isCloudinaryConfigured() ? 'cloudinary' : 'none',
      state: isCloudinaryConfigured() ? COMPONENT_STATE.OK : COMPONENT_STATE.DEGRADED,
    },
    telemetry: {
      name: 'telemetry',
      configured: telemetry.configured,
      active: telemetry.active,
      /**
       * `noop` is a CHOICE, not a fault — errors are still logged and still
       * structured. A deployment that resolved to something other than what was
       * asked for is a fault, and `degraded` carries the reason.
       */
      state: telemetry.degraded ? COMPONENT_STATE.DEGRADED : COMPONENT_STATE.OK,
      ...(telemetry.degraded ? { reason: telemetry.degraded } : {}),
    },
  };
}

/**
 * The notification delivery queue.
 *
 * This is the platform's only queue: `NotificationDelivery` rows claimed by a
 * worker under a lease, with attempts and a retry schedule. It is where a
 * silent failure hides best — nothing 500s when deliveries stop being drained,
 * the API is perfectly healthy, and the first symptom is a customer saying they
 * never got the email.
 *
 * Three questions, in one grouped query rather than four counts:
 *   how much is waiting, how much has given up, and is anything stuck.
 */
export async function queueHealth() {
  if (mongoose.connection.readyState !== 1) {
    return { state: COMPONENT_STATE.UNKNOWN, reason: 'database unavailable' };
  }

  try {
    const rows = await NotificationDelivery.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 }, oldest: { $min: '$createdAt' } } },
    ]);

    const byStatus = {};
    for (const row of rows) byStatus[row._id] = row.count;

    const waiting =
      (byStatus[DELIVERY_STATUS.PENDING] ?? 0) + (byStatus[DELIVERY_STATUS.RETRYING] ?? 0);
    const failed = byStatus[DELIVERY_STATUS.PERMANENTLY_FAILED] ?? 0;

    /**
     * Stalled: the oldest thing still waiting, and how long it has waited.
     *
     * A backlog is not a fault — a burst of orders makes one, and the worker
     * drains it. A backlog whose OLDEST member keeps getting older is a worker
     * that is not running. Only the second is worth waking anyone for, and only
     * the age distinguishes them.
     */
    const pendingRows = rows.filter(
      (row) => row._id === DELIVERY_STATUS.PENDING || row._id === DELIVERY_STATUS.RETRYING,
    );
    const oldestWaiting = pendingRows.length
      ? new Date(Math.min(...pendingRows.map((row) => new Date(row.oldest).getTime())))
      : null;

    const oldestWaitingMinutes = oldestWaiting
      ? Math.floor((Date.now() - oldestWaiting.getTime()) / 60_000)
      : 0;

    const stalled = oldestWaitingMinutes >= QUEUE_STALL_MINUTES;

    return {
      state: stalled ? COMPONENT_STATE.DEGRADED : COMPONENT_STATE.OK,
      waiting,
      failed,
      processing: byStatus[DELIVERY_STATUS.PROCESSING] ?? 0,
      oldestWaitingMinutes,
      stallThresholdMinutes: QUEUE_STALL_MINUTES,
      ...(stalled
        ? { reason: `the oldest waiting delivery is ${oldestWaitingMinutes} minutes old` }
        : {}),
    };
  } catch (error) {
    return { state: COMPONENT_STATE.UNKNOWN, reason: error?.name ?? 'queue query failed' };
  }
}

/**
 * The whole picture, and one verdict.
 *
 * ONLY THE DATABASE DECIDES `ready`.
 *
 * That is a deliberate and narrow definition. A readiness probe that returned
 * 503 because email was on the mock provider would take a working storefront
 * out of rotation over a rail nobody is using this second — the outage-for-a-
 * monitoring-gap trade that `config/productionSafety.js` already rejects, in
 * the same words. Degraded components are REPORTED, at length, and are for a
 * human to read; only a database this process cannot query makes the instance
 * unable to serve anything at all.
 */
export async function readiness() {
  const [database, queue] = await Promise.all([databaseHealth(), queueHealth()]);
  const providers = providerHealth();

  const degraded = [
    ...Object.values(providers)
      .filter((component) => component.state !== COMPONENT_STATE.OK)
      .map((component) => component.name),
    ...(queue.state !== COMPONENT_STATE.OK ? ['queue'] : []),
  ];

  return {
    ready: database.state === COMPONENT_STATE.OK,
    uptime: Math.floor(process.uptime()),
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
    components: { database, queue, providers },
    degraded,
  };
}

export default { readiness, databaseHealth, providerHealth, queueHealth, COMPONENT_STATE };
