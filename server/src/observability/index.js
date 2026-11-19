/**
 * ==========================================================================
 *  CAPTURE (Phase 7)
 * ==========================================================================
 *
 * The one place a failure becomes a telemetry event.
 *
 * HOW THIS AVOIDS TOUCHING BUSINESS LOGIC
 * ---------------------------------------
 * The services already log their failures, carefully, with the right fields and
 * with comments explaining what must not be included:
 *
 *     logger.error('Payout provider threw', {
 *       payoutId: String(payout._id),
 *       // The message only. Never the payload — it carries a beneficiary token.
 *       message: error.message,
 *     });
 *
 * Rewriting those call sites to `telemetry.capture(...)` would mean editing
 * every failure path in the platform to add monitoring — a large diff through
 * payment, payout, settlement and notification code, for a phase whose first
 * rule is to change no business logic.
 *
 * So the flow is inverted. `config/logger.js` calls into this module for every
 * `error` and `warn`, and the existing call sites become telemetry events
 * without being edited at all. What they DID gain is one field — `failure` —
 * naming which of the six kinds this is; a constant added to a log context is
 * not business logic by any reading.
 *
 * The consequence worth stating: anything logged at error or warn is a
 * telemetry event, whether or not it carries a `failure` tag. That is the
 * intended default. An untagged error is still an error somebody should see;
 * the tag decides whether it also belongs on a dashboard with a name.
 */

import { SEVERITY } from '../constants/observability.js';
import { getRequestId } from './context.js';
import { redactContext, sanitiseError, scrubText } from './redact.js';
import { getProvider } from './providers/index.js';

/**
 * Severities that are forwarded.
 *
 * `info` and `debug` are not. An error tracker is for things that went wrong;
 * feeding it the access log is how a quota is exhausted by lunchtime and how
 * the signal that matters gets buried. The structured log still carries them.
 */
const FORWARDED = new Set([SEVERITY.ERROR, SEVERITY.WARN]);

/**
 * Build the event and hand it to the provider.
 *
 * NEVER THROWS. This runs inside the logger, on the error path, frequently
 * while an exception is already in flight. A telemetry failure that escaped
 * here would replace a diagnosable application error with an undiagnosable
 * monitoring one — and it would do it at exactly the moment the logs are being
 * read. Every failure below is swallowed after one best-effort line to stderr.
 *
 * @param {object}  input
 * @param {string}  input.severity
 * @param {string}  input.message
 * @param {object} [input.context]   raw; redacted here, once
 * @param {Error}  [input.error]
 */
export function capture({ severity, message, context, error }) {
  if (!FORWARDED.has(severity)) return;

  try {
    const provider = getProvider();
    if (provider.name === 'noop') return;

    const redacted = redactContext(context);

    /**
     * `failure` is lifted out of the context and onto the event.
     *
     * It is the field an alert rule matches on, so it must not be buried among
     * arbitrary extras where one provider nests it under `extra` and another
     * under `attributes`. It stays in the context too — removing it would make
     * the structured log line and the telemetry event disagree about what
     * happened, and reconciling those during an incident is not a puzzle worth
     * setting.
     */
    /**
     * SECURITY FIX 5 — NOTHING RAW REACHES AN ADAPTER.
     *
     * The message is scrubbed, and the Error is replaced by a sanitised copy
     * (redact.js `sanitiseError`): same name, same stack frames, but message,
     * stack text, cause chain and extra fields scrubbed of emails, phone
     * numbers, tokens and secret query values. Every adapter — console,
     * memory, and any vendor SDK added later — receives only this.
     */
    provider.capture({
      severity,
      message: scrubText(message ?? ''),
      failure: redacted?.failure,
      requestId: getRequestId(),
      error: sanitiseError(error),
      context: redacted,
      timestamp: new Date().toISOString(),
    });
  } catch (telemetryError) {
    /**
     * Deliberately `process.stderr` rather than `logger`: calling the logger
     * from inside the logger's own telemetry hook is a recursion that ends in a
     * stack overflow, and it would do so only when telemetry is already broken.
     */
    try {
      process.stderr.write(
        `${JSON.stringify({
          level: 'error',
          time: new Date().toISOString(),
          message: 'Telemetry capture failed',
          telemetryError: telemetryError?.message,
        })}\n`,
      );
    } catch {
      /* stderr itself is gone; there is nowhere left to report to. */
    }
  }
}

/**
 * Flush whatever a provider has buffered, on the way down.
 *
 * Vendor SDKs batch, and a process that exits without flushing loses precisely
 * the events describing why it exited. `server.js` calls this during shutdown.
 * Bounded, because a shutdown that hangs waiting for a tracker is worse than
 * one that loses a few events.
 */
export async function flushTelemetry(timeoutMs = 2_000) {
  try {
    const provider = getProvider();
    if (typeof provider.flush !== 'function') return;

    await Promise.race([
      provider.flush(),
      new Promise((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        // Never hold the event loop open on the way out.
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } catch {
    /* A tracker that cannot be flushed must not stop the process from exiting. */
  }
}

export default { capture, flushTelemetry };
