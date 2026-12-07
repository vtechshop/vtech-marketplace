import crypto from 'node:crypto';
import { runWithContext, setContextValue } from '../observability/context.js';
import { safeRequestUrl } from '../observability/safeUrl.js';

/**
 * Correlation, first in the chain.
 *
 * This middleware was inline in `app.js` until Phase 7 and its behaviour is
 * unchanged — it moved here so that assigning the id and BINDING it to the
 * async chain are one decision in one file, rather than a header written in the
 * app and a store established somewhere else.
 *
 * ---------------------------------------------------------------------------
 * THE INBOUND HEADER IS ACCEPTED BUT NEVER TRUSTED VERBATIM  (Phase N9)
 * ---------------------------------------------------------------------------
 * An id supplied by the client is echoed into a response header, into every
 * structured log line, and into the JSON error envelope. Reflecting an
 * arbitrary string through all three is three separate problems:
 *
 *   - a header containing CR/LF is either a response-splitting attempt or (on
 *     modern Node) an ERR_INVALID_CHAR throw that turns a request into a 500
 *   - a multi-kilobyte value is written to the log on every request
 *   - control characters corrupt the one-JSON-object-per-line format a log
 *     drain parses
 *
 * So the client's id is honoured only when it already looks like an id.
 * Anything else is REPLACED rather than rejected — the caller wanted
 * correlation, and refusing the request would be a strange way to provide it.
 */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

export function requestContext(req, res, next) {
  const supplied = req.get('x-request-id');
  req.id = supplied && REQUEST_ID_PATTERN.test(supplied) ? supplied : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);

  /**
   * Everything downstream runs INSIDE the store.
   *
   * `next()` is called from within `runWithContext`, so every middleware,
   * controller, service and awaited promise in this request's chain can read
   * the id without being handed it. That is what lets a log line written in
   * `payment.service.js` — which has never seen a `req` — carry the same
   * correlation id as the response the customer saw.
   *
   * `method` and `path` ride along because a correlation id on its own answers
   * "which request" and not "which request was it": during an incident the two
   * questions are asked together, and joining them by hand across a log drain
   * is the work this is meant to remove.
   */
  return runWithContext(
    {
      requestId: req.id,
      method: req.method,
      // Without secret or personal query values (observability/safeUrl.js).
      path: safeRequestUrl(req),
    },
    next,
  );
}

/**
 * Record who the request turned out to be.
 *
 * Called by `authenticate()`, because identity is not known when the context is
 * created — authentication has not run yet. Mutating the existing store rather
 * than re-running with a new one means authentication does not have to wrap the
 * remainder of the request in a callback.
 *
 * Only the id. A log drain is a widely-read artefact and an email address in
 * every line of it is a privacy problem that arrives quietly; the id joins to
 * the user in the database when somebody genuinely needs the person.
 */
export function attachUserToContext(userId) {
  if (userId) setContextValue('userId', String(userId));
}

export default requestContext;
