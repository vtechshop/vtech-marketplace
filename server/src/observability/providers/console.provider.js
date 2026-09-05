/**
 * Telemetry to stderr, one JSON object per line.
 *
 * This is not a toy. It is the provider for any deployment whose platform
 * already collects stderr — Render, Fly, Cloud Run, a Docker host with a log
 * driver, a Kubernetes cluster with Fluent Bit — where the shortest path to
 * alerting is a saved search on `telemetry` and `failure`, not a vendor SDK.
 *
 * It also does a job no vendor provider can: it proves the port works. If
 * events reach stderr in the shape below, they will reach Sentry or an OTLP
 * collector when an adapter is written, because the adapter only renames
 * fields. A test can assert that without a network, a DSN or a mock server.
 *
 * WHY STDERR, AND WHY A `telemetry` MARKER
 * ---------------------------------------
 * `config/logger.js` has already written its own line for this event by the
 * time the provider is called. Two lines describing one failure is intentional
 * — they are for different readers — but only if a machine can tell them apart.
 * The `telemetry: true` marker is that separator: a log drain routes on it, and
 * a human greping for an error message is not shown the same thing twice
 * without knowing why.
 */

const consoleProvider = {
  name: 'console',

  capture(event) {
    const line = {
      telemetry: true,
      severity: event.severity,
      message: event.message,
      failure: event.failure,
      requestId: event.requestId,
      time: event.timestamp,
      ...(event.error
        ? {
            error: {
              name: event.error.name,
              message: event.error.message,
              // The stack is the reason an error tracker exists. It is absent
              // from the ordinary log line at warn level, so it is carried here.
              stack: event.error.stack,
            },
          }
        : {}),
      ...(event.context ? { context: event.context } : {}),
    };

    /**
     * A telemetry provider must never be the thing that breaks a request.
     *
     * `event.context` arrives already redacted and already depth-limited, so a
     * throw here would be surprising — but "surprising" is the whole category
     * of failure that reaches an error tracker, and this code runs on the error
     * path where a second throw is unrecoverable.
     */
    try {
      process.stderr.write(`${JSON.stringify(line)}\n`);
    } catch {
      process.stderr.write(
        `${JSON.stringify({ telemetry: true, severity: 'error', message: 'Telemetry event could not be serialised' })}\n`,
      );
    }
  },
};

export default consoleProvider;
