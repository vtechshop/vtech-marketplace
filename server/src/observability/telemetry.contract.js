/**
 * ==========================================================================
 *  THE TELEMETRY PORT (Phase 7)
 * ==========================================================================
 *
 * One interface, so the platform never learns the name of its error tracker.
 *
 * This is the same shape the payment, payout, email and push rails already
 * use — a contract file, a providers directory, a registry that resolves from
 * the environment and refuses a mock in production. A fifth rail written a
 * fifth way would be the duplication this phase is not allowed to introduce, so
 * it is written the same way on purpose.
 *
 * ---------------------------------------------------------------------------
 * THE EVENT SHAPE, AND WHY IT LOOKS LIKE THIS
 * ---------------------------------------------------------------------------
 * The fields below are the INTERSECTION of Sentry's event and OpenTelemetry's
 * log record, so an adapter for either is a field rename and nothing more:
 *
 *   ours            Sentry                     OpenTelemetry
 *   ----            ------                     -------------
 *   severity        level                      severityText
 *   message         message                    body
 *   error           exception (captureException)  recordException()
 *   failure         tags.failure               attributes['failure.kind']
 *   requestId       tags.request_id            attributes['request.id']
 *   context         extra / contexts           attributes
 *   timestamp       timestamp                  observedTimeUnixNano
 *
 * Nothing here is Sentry-shaped or OTel-shaped. Both are one adapter away, and
 * so is a plain HTTP webhook, a file, or nothing at all.
 *
 * ---------------------------------------------------------------------------
 * WHY THERE IS NO HALF-WRITTEN SENTRY MODULE IN `providers/`
 * ---------------------------------------------------------------------------
 * The same reason `payment/providers/` contains no half-written Razorpay:
 * an unfinished integration that LOOKS finished is worse than an absent one.
 * A telemetry adapter that silently drops every event is indistinguishable from
 * a healthy platform — you find out during the incident it was bought for.
 *
 * `docs/OBSERVABILITY.md` carries the complete Sentry and OTel adapters, ready
 * to paste, each about twenty lines. They are not in this directory because
 * nobody has run them against a real DSN or a real collector, and this
 * repository does not ship integrations it has not watched work.
 */

import ApiError from '../utils/ApiError.js';

/**
 * @typedef {object} TelemetryEvent
 * @property {'error'|'warn'|'info'|'debug'} severity
 * @property {string}  message
 * @property {Error}  [error]      the thrown value, when there was one
 * @property {string} [failure]    a FAILURE taxonomy value, when it is one of the six
 * @property {string} [requestId]  correlation id, when the work belongs to a request
 * @property {object} [context]    ALREADY REDACTED structured fields
 * @property {string}  timestamp   ISO 8601
 */

/**
 * @typedef {object} TelemetryProvider
 * @property {string} name
 * @property {(event: TelemetryEvent) => void|Promise<void>} capture
 * @property {() => Promise<void>} [flush]  called on shutdown, if present
 */

const REQUIRED_METHODS = ['capture'];

/**
 * Prove a provider implements the port before it is ever used.
 *
 * Called at REGISTRATION time, not at capture time. A telemetry provider that
 * throws on its first real event throws during an incident, inside the error
 * path, which is the least recoverable moment there is. Failing at module load
 * moves that discovery to boot.
 */
export function assertTelemetryShape(provider) {
  if (!provider || typeof provider !== 'object') {
    throw ApiError.internal('A telemetry provider must be an object.');
  }

  if (typeof provider.name !== 'string' || provider.name.length === 0) {
    throw ApiError.internal('A telemetry provider must declare a name.');
  }

  for (const method of REQUIRED_METHODS) {
    if (typeof provider[method] !== 'function') {
      throw ApiError.internal(
        `Telemetry provider "${provider.name}" does not implement ${method}().`,
      );
    }
  }

  if (provider.flush !== undefined && typeof provider.flush !== 'function') {
    throw ApiError.internal(
      `Telemetry provider "${provider.name}" declares flush but it is not a function.`,
    );
  }

  return provider;
}

export default { assertTelemetryShape };
