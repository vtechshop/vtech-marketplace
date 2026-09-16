import { describe, it, expect, afterEach } from 'vitest';
import { api } from '../helpers/api.js';
import {
  beginShutdown,
  isShuttingDown,
  inFlightCount,
  resetShutdownState,
  trackRequests,
} from '../../src/middleware/shutdown.js';

/**
 * ==========================================================================
 *  GRACEFUL SHUTDOWN
 * ==========================================================================
 *
 * Every deploy sends SIGTERM to an instance that is, at that moment, in the
 * middle of somebody's checkout. `server.close()` on its own does not wait for
 * that request — its callback can fire while a payment verification is halfway
 * through `applyOutcome`. The customer then gets an error page for a payment
 * that succeeded, and often pays again.
 *
 * These specs drive the real Express stack, so the middleware order is
 * exercised too: a request refused during draining must still carry a
 * correlation id, which means `refuseWhenDraining` has to sit AFTER
 * `requestContext`.
 */

afterEach(() => resetShutdownState());

describe('while running normally', () => {
  it('serves requests and reports that it is not draining', async () => {
    expect(isShuttingDown()).toBe(false);

    const response = await api().get('/api/v1/health');
    expect(response.status).toBe(200);
  });

  it('returns the in-flight counter to zero after a response', async () => {
    await api().get('/api/v1/health');
    expect(inFlightCount()).toBe(0);
  });

  /**
   * The counter must not leak. `res` emits `finish` then `close` for a normal
   * response, so an unguarded decrement on both would drive the count negative
   * and a shutdown would resolve while work was still running.
   */
  it('counts each request exactly once across many requests', async () => {
    await Promise.all(Array.from({ length: 10 }, () => api().get('/api/v1/health')));
    expect(inFlightCount()).toBe(0);
  });
});

describe('once draining has begun', () => {
  it('refuses new requests with 503 and tells the caller to retry elsewhere', async () => {
    beginShutdown(50);

    const response = await api().get('/api/v1/catalog/products');

    expect(response.status).toBe(503);
    expect(response.body.success).toBe(false);
    expect(response.body.message).toMatch(/shutting down/i);
    expect(response.headers['retry-after']).toBe('5');
  });

  /**
   * A refused request is still a request somebody may ask about. It is refused
   * AFTER the correlation id is assigned, which is why `refuseWhenDraining` is
   * mounted after `requestContext` rather than first.
   */
  it('still gives a refused request its correlation id', async () => {
    beginShutdown(50);

    const response = await api().get('/api/v1/catalog/products').set('X-Request-Id', 'drain-1');

    expect(response.status).toBe(503);
    expect(response.body.requestId).toBe('drain-1');
    expect(response.headers['x-request-id']).toBe('drain-1');
  });

  /**
   * The liveness probe is exempt.
   *
   * Failing it while shutting down cleanly invites the orchestrator to SIGKILL
   * an instance that is in the middle of finishing its work — turning a quiet
   * deploy into the burst of failed requests draining exists to prevent.
   */
  it('keeps answering the liveness probe', async () => {
    beginShutdown(50);

    const response = await api().get('/health');
    expect(response.status).toBe(200);
  });

  /**
   * The readiness probe does the opposite, and this is what makes a deploy
   * quiet: the load balancer sees 503 and stops routing here while the instance
   * finishes what it already has.
   */
  it('fails the readiness probe, so the load balancer stops routing here', async () => {
    beginShutdown(50);

    const response = await api().get('/health/ready');

    expect(response.status).toBe(503);
    expect(response.body.data.ready).toBe(false);
    expect(response.body.data.components.process.state).toBe('draining');
    expect(response.body.data.degraded).toContain('process');
  });
});

describe('beginShutdown', () => {
  it('resolves immediately when nothing is in flight', async () => {
    const started = Date.now();
    const result = await beginShutdown(5_000);

    expect(result.completed).toBe(true);
    expect(result.inFlight).toBe(0);
    expect(Date.now() - started).toBeLessThan(500);
  });

  /**
   * The bound that matters. A shutdown waiting forever for one stuck request is
   * worse than one that abandons it: SIGKILL is coming either way, and arriving
   * there without having closed the database is the worse outcome.
   */
  /**
   * Driven through `trackRequests` directly rather than over HTTP.
   *
   * Registering a hanging route on the app is not possible after the fact —
   * `notFound` and `errorHandler` are already mounted, so a late `app.get()`
   * never matches and the request 404s instantly. Rather than restructure the
   * app to make a test possible, the counter is driven with a response object
   * that simply never ends, which is exactly what a stuck request looks like to
   * this middleware.
   */
  function fakeResponse() {
    const listeners = { finish: [], close: [] };
    return {
      on: (event, handler) => listeners[event]?.push(handler),
      end: () => listeners.finish.forEach((handler) => handler()),
    };
  }

  it('gives up after its timeout rather than waiting for ever', async () => {
    const stuck = fakeResponse();
    trackRequests({}, stuck, () => {});

    expect(inFlightCount()).toBe(1);

    const started = Date.now();
    const result = await beginShutdown(200);

    expect(result.completed, 'it waited for a request that never finished').toBe(false);
    expect(result.inFlight).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);

    stuck.end();
  });

  it('resolves as soon as the last in-flight request ends', async () => {
    const slow = fakeResponse();
    trackRequests({}, slow, () => {});

    const draining = beginShutdown(5_000);
    setTimeout(() => slow.end(), 100);

    const result = await draining;

    expect(result.completed, 'it did not notice the request finishing').toBe(true);
    expect(result.durationMs).toBeLessThan(3_000);
  });

  /**
   * A response emits `finish` and then `close`. An unguarded decrement on both
   * drives the counter negative, and a later shutdown would resolve while work
   * was still running.
   */
  it('counts a response that emits both finish and close only once', () => {
    const listeners = { finish: [], close: [] };
    const res = { on: (event, handler) => listeners[event].push(handler) };

    trackRequests({}, res, () => {});
    expect(inFlightCount()).toBe(1);

    listeners.finish.forEach((handler) => handler());
    listeners.close.forEach((handler) => handler());

    expect(inFlightCount()).toBe(0);
  });

  it('marks the process as draining as soon as it is called', () => {
    expect(isShuttingDown()).toBe(false);
    beginShutdown(50);
    expect(isShuttingDown()).toBe(true);
  });
});
