/**
 * ==========================================================================
 *  REQUEST DRAINING
 * ==========================================================================
 *
 * `server.close()` stops accepting NEW connections. It says nothing about the
 * requests already running, and its callback can fire while a payment
 * verification is halfway through `applyOutcome`.
 *
 * That is the failure this module exists to prevent. Every deploy sends SIGTERM
 * to an instance that is, at that moment, in the middle of somebody's checkout.
 * Killing the process there does not lose the payment — the gateway still has
 * it, and the webhook will arrive at another instance — but it does hand that
 * customer an error page for a payment that succeeded, which produces a support
 * ticket and, often, a second attempt to pay.
 *
 * ---------------------------------------------------------------------------
 * WHY A COUNTER AND NOT A LIBRARY
 * ---------------------------------------------------------------------------
 * Two middlewares' worth of code, no dependency, and it is the piece that has
 * to be right during a deploy. `res.on('finish')` and `res.on('close')` are the
 * two ways a response ends — the second covers a client that disconnected — and
 * a counter that missed either would never reach zero and every shutdown would
 * hit its force-exit timer.
 *
 * ---------------------------------------------------------------------------
 * WHAT DRAINING DOES *NOT* DO
 * ---------------------------------------------------------------------------
 * It does not make a deploy zero-downtime on its own. That needs the load
 * balancer to stop routing here first, which is what the readiness probe below
 * is for: `/health/ready` answers 503 the moment draining starts, so the
 * platform takes this instance out of rotation while it finishes its work.
 */

let inFlight = 0;
let draining = false;
let onIdle = null;

/** Is this process shutting down? Read by the readiness probe. */
export function isShuttingDown() {
  return draining;
}

/** How many requests are still running. Reported in the shutdown log line. */
export function inFlightCount() {
  return inFlight;
}

/**
 * Count a request from arrival to response end.
 *
 * Mounted early, so a request that fails in a later middleware is still
 * counted — an error response is a response, and a shutdown must wait for it to
 * be written.
 */
export function trackRequests(_req, res, next) {
  inFlight += 1;

  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    inFlight -= 1;
    if (draining && inFlight === 0 && onIdle) onIdle();
  };

  /**
   * BOTH events, guarded against double-counting.
   *
   * `finish` fires when the response was written; `close` fires when the
   * connection went away, which for an aborted request is the ONLY event that
   * fires. Listening to one leaks the counter; listening to both without the
   * guard decrements twice, because a normal response fires `finish` then
   * `close`.
   */
  res.on('finish', done);
  res.on('close', done);

  return next();
}

/**
 * The probes, which must keep answering while the instance drains.
 *
 * `/health` is LIVENESS. Failing it invites the orchestrator to SIGKILL an
 * instance that is shutting down cleanly — turning a quiet deploy into the
 * burst of failed requests draining exists to prevent.
 *
 * `/health/ready` is READINESS, and it is exempt for the opposite reason: it
 * needs to answer 503 *with the reason*. Refusing it here would also return
 * 503, so a load balancer would behave identically — but an operator watching a
 * deploy would see a bare "server is shutting down" instead of a report naming
 * the draining process, and the two are indistinguishable from a genuine
 * database outage. The endpoint reports `process: { state: 'draining' }`; see
 * app.js.
 */
const PROBE_PATHS = new Set(['/health', '/health/ready']);

/**
 * Refuse NEW work once draining has started.
 *
 * Answers 503 with `Connection: close` and a `Retry-After`, which is the
 * correct thing to tell both a load balancer and a well-behaved client: this
 * instance is going away, the request was not processed, send it somewhere else.
 */
export function refuseWhenDraining(req, res, next) {
  if (!draining || PROBE_PATHS.has(req.path)) return next();

  res.set('Connection', 'close');
  res.set('Retry-After', '5');

  return res.status(503).json({
    success: false,
    message: 'Server is shutting down',
    code: 'SERVICE_UNAVAILABLE',
    ...(req.id ? { requestId: req.id } : {}),
  });
}

/**
 * Begin draining, and resolve once every in-flight request has ended.
 *
 * Resolves EARLY with `completed: false` if the timeout expires — a shutdown
 * that waits forever for one stuck request is worse than a shutdown that
 * abandons it, because the orchestrator's SIGKILL is coming either way and
 * arriving there without having closed the database is the worse outcome.
 *
 * @param {number} timeoutMs
 * @returns {Promise<{completed: boolean, inFlight: number, durationMs: number}>}
 */
export function beginShutdown(timeoutMs = 20_000) {
  const started = Date.now();
  draining = true;

  if (inFlight === 0) {
    return Promise.resolve({ completed: true, inFlight: 0, durationMs: 0 });
  }

  return new Promise((resolve) => {
    let finished = false;

    const settle = (completed) => {
      if (finished) return;
      finished = true;
      onIdle = null;
      resolve({ completed, inFlight, durationMs: Date.now() - started });
    };

    onIdle = () => settle(true);

    const timer = setTimeout(() => settle(false), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/** Test seam: return to a running state between specs. */
export function resetShutdownState() {
  inFlight = 0;
  draining = false;
  onIdle = null;
}

export default { trackRequests, refuseWhenDraining, beginShutdown, isShuttingDown };
