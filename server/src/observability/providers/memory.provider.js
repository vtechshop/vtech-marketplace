/**
 * An in-process ring buffer of captured events.
 *
 * FOR TESTS, and refused in production by the registry — the same treatment the
 * mock payment, payout and email providers get, for the same reason: a
 * production deployment whose "error tracker" is an array in RAM has no error
 * tracking and no indication that it has none.
 *
 * WHY A REGISTERED PROVIDER RATHER THAN A SPY IN THE TEST FILE
 * -----------------------------------------------------------
 * A test that stubs `capture` proves the stub was called. A test that selects
 * this provider through `TELEMETRY_PROVIDER=memory` drives the real registry,
 * the real contract assertion, the real logger wiring and the real redaction —
 * so what it proves is that the PATH works, not that a mock was reachable.
 * That difference is the reason the suite in `tests/integration/observability`
 * can honestly claim payment failures are captured.
 *
 * The buffer is bounded. An unbounded array in a suite that provokes thousands
 * of errors is a memory leak wearing a test's clothes.
 */

const MAX_EVENTS = 500;

const events = [];

const memoryProvider = {
  name: 'memory',

  capture(event) {
    events.push(event);
    if (events.length > MAX_EVENTS) events.shift();
  },
};

/** Everything captured so far, oldest first. A copy: callers may filter freely. */
export function capturedEvents() {
  return [...events];
}

/** Captured events narrowed to one taxonomy value. */
export function capturedFailures(failure) {
  return events.filter((event) => event.failure === failure);
}

/** Drop everything. Call in `beforeEach` so one test cannot see another's events. */
export function clearCapturedEvents() {
  events.length = 0;
}

export default memoryProvider;
