import env from './env.js';
import { getContext } from '../observability/context.js';
import { redactContext, scrubText } from '../observability/redact.js';
import { capture } from '../observability/index.js';

/**
 * Deliberately dependency-free.
 *
 * In development it prints readable lines; in production it prints one JSON
 * object per line, which is what Render's log drain (and later Datadog /
 * Better Stack / CloudWatch) wants to ingest.
 *
 * Swapping in pino later means changing this file only.
 *
 * ---------------------------------------------------------------------------
 * PHASE 7 — WHAT EVERY LINE NOW CARRIES, WITHOUT ITS AUTHOR DOING ANYTHING
 * ---------------------------------------------------------------------------
 * Three things happen to every call, and none of them require the ~40 existing
 * `logger.*` call sites to change:
 *
 *   1. CORRELATION. The current request's id is merged in from
 *      `AsyncLocalStorage`, so a line written deep inside `payment.service.js`
 *      carries the same id as the 500 the customer saw. Before this, only code
 *      holding a `req` could correlate — which excluded every service.
 *
 *   2. REDACTION. The context is deep-copied with secret-keyed fields replaced.
 *      The care that lives in comments today ("never the payload, it carries a
 *      beneficiary token") becomes something the next author cannot forget.
 *
 *   3. TELEMETRY. `error` and `warn` are forwarded to the configured tracker.
 *      Inverting the flow this way is what lets an error tracker be added
 *      without editing a single failure path.
 *
 * The order matters: redact BEFORE anything leaves the process, and redact ONCE
 * so the log line and the telemetry event cannot disagree about what was
 * printed.
 */

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const threshold = LEVELS[env.LOG_LEVEL];

const COLORS = {
  error: '\x1b[31m',
  warn: '\x1b[33m',
  info: '\x1b[36m',
  debug: '\x1b[90m',
  reset: '\x1b[0m',
};

/**
 * Merge the ambient request context into an explicit one.
 *
 * The explicit context WINS. A call site that passes `requestId` has a reason —
 * a background job replaying work on behalf of a request it was told about —
 * and the ambient store must not overwrite the more specific answer.
 */
function withAmbientContext(context) {
  const ambient = getContext();
  if (!ambient) return context;

  const merged = {
    requestId: ambient.requestId,
    ...(ambient.userId ? { userId: ambient.userId } : {}),
    ...context,
  };

  return merged;
}

function write(level, message, context, error) {
  /**
   * Telemetry is decided BEFORE the level threshold.
   *
   * `LOG_LEVEL=error` is a reasonable production setting and it would otherwise
   * silence every warn-level capture — including `WEBHOOK_FAILURE`, which is
   * logged at warn because a webhook for an unknown payment is not a crash.
   * Losing an alert because somebody turned the log volume down is exactly the
   * kind of silent gap this phase exists to close.
   */
  const enriched = withAmbientContext(context);
  capture({ severity: level, message, context: enriched, error });

  if (LEVELS[level] > threshold) return;

  const redacted = redactContext(enriched);
  const stream = level === 'error' ? process.stderr : process.stdout;
  // The message is free text too: an unexpected error's message is logged as-is (Security Fix 5).
  const text = scrubText(message ?? '');

  if (env.isProduction) {
    stream.write(
      `${JSON.stringify({
        level,
        time: new Date().toISOString(),
        message: text,
        ...redacted,
      })}\n`,
    );
    return;
  }

  const time = new Date().toISOString().slice(11, 23);
  const tag = `${COLORS[level]}${level.toUpperCase().padEnd(5)}${COLORS.reset}`;
  const extra = redacted && Object.keys(redacted).length ? ` ${JSON.stringify(redacted)}` : '';

  stream.write(`${COLORS.debug}${time}${COLORS.reset} ${tag} ${text}${extra}\n`);
}

/**
 * The signature is unchanged: `logger.error(message, context)`.
 *
 * An optional third argument carries the thrown Error itself. It is what gives
 * an error tracker a stack to group on, and it is separate from `context`
 * because an Error spread into a context object loses its stack — `stack` is a
 * non-enumerable property, so `{ ...error }` silently yields `{}`. Existing
 * call sites pass two arguments and keep working exactly as before.
 */
const logger = {
  error: (message, context, error) => write('error', message, context, error),
  warn: (message, context, error) => write('warn', message, context, error),
  info: (message, context) => write('info', message, context),
  debug: (message, context) => write('debug', message, context),
};

export default logger;
