import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { api, registerAndLogin, authed } from '../helpers/api.js';
import logger from '../../src/config/logger.js';
import { FAILURE } from '../../src/constants/observability.js';
import { runWithContext, getRequestId } from '../../src/observability/context.js';
import { requestContext } from '../../src/middleware/requestContext.js';
import {
  capturedEvents,
  capturedFailures,
  clearCapturedEvents,
} from '../../src/observability/providers/memory.provider.js';
import { COMPONENT_STATE } from '../../src/observability/health.js';

/**
 * ==========================================================================
 *  PHASE 7 — OBSERVABILITY
 * ==========================================================================
 *
 * What this suite is for, and what it deliberately is not.
 *
 * It does NOT assert that a payment fails, or that a webhook signature is
 * checked, or that stock runs out — every one of those already has a suite that
 * proves the behaviour against the database. Re-proving them here would be
 * duplication dressed as coverage.
 *
 * It asserts the thing that has no other home: when those failures happen, is
 * anyone able to find out. Four questions:
 *
 *   1. does a correlation id survive from the HTTP edge into a service that
 *      never sees a `req`
 *   2. does a failure become a telemetry event with the right name on it
 *   3. can a secret reach either the log or the tracker
 *   4. do the health endpoints tell the truth about the deployment
 *
 * `TELEMETRY_PROVIDER=memory` is set in tests/setup.js, so these drive the real
 * registry, the real contract check and the real logger wiring rather than a
 * stub. See providers/memory.provider.js for why that distinction matters.
 */

beforeEach(() => {
  clearCapturedEvents();
});

/* ========================================================================== *
 * 1. Request id propagation
 * ========================================================================== */

describe('the correlation id reaches everywhere it has to', () => {
  it('generates one when the client sends none, and echoes it', async () => {
    const response = await api().get('/api/v1/health');

    const id = response.headers['x-request-id'];
    expect(id, 'no X-Request-Id on the response').toBeTruthy();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it('honours a client-supplied id, so a browser trace joins a server trace', async () => {
    const response = await api().get('/api/v1/health').set('X-Request-Id', 'client-abc.123:xyz');

    expect(response.headers['x-request-id']).toBe('client-abc.123:xyz');
  });

  /**
   * Phase N9's rule, re-asserted here because Phase 7 moved the code that
   * enforces it out of app.js and into middleware/requestContext.js. A move is
   * exactly when a security property gets dropped by accident.
   *
   * DRIVEN DIRECTLY, NOT OVER HTTP, and the reason is worth recording.
   *
   * `supertest` cannot send these values at all — superagent validates outgoing
   * header content and throws `Invalid character in header content` before a
   * byte leaves the process. That is a guard in the TEST CLIENT, not in this
   * application, and a suite that leaned on it would be asserting nothing about
   * the server while appearing to pass. A hostile caller uses a socket, not
   * superagent, so the middleware is handed what such a caller would send.
   */
  it.each([
    ['a CRLF injection attempt', 'abc\r\nX-Evil: 1'],
    ['a bare newline', 'abc\ndef'],
    ['a value longer than 64 characters', 'a'.repeat(65)],
    ['a quote and a trailing space', 'abc\"def '],
    ['a NUL byte', 'abc\u0000def'],
    ['an empty value', ''],
  ])('replaces %s rather than reflecting it', (_label, supplied) => {
    const headers = {};
    const req = { get: (name) => (name.toLowerCase() === 'x-request-id' ? supplied : undefined) };
    const res = {
      setHeader: (name, value) => {
        headers[name] = value;
      },
    };

    let reached = false;
    requestContext(req, res, () => {
      reached = true;
    });

    // Corrected, never refused: the caller wanted correlation, and rejecting
    // the request would be a strange way to provide it.
    expect(reached, 'the request was refused rather than corrected').toBe(true);
    expect(req.id).not.toBe(supplied);
    expect(req.id).toMatch(/^[A-Za-z0-9_.:-]{1,64}$/);
    expect(headers['X-Request-Id']).toBe(req.id);
  });

  it('accepts a well-formed client id when driven directly, too', () => {
    const req = { get: () => 'client-abc.123:xyz' };
    const res = { setHeader: () => {} };

    requestContext(req, res, () => {});

    expect(req.id).toBe('client-abc.123:xyz');
  });

  it('puts the id in the error envelope, so a bug report carries its own trace', async () => {
    const response = await api()
      .get('/api/v1/catalog/products/not-a-valid-object-id')
      .set('X-Request-Id', 'trace-me-1');

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.requestId).toBe('trace-me-1');
    expect(response.headers['x-request-id']).toBe('trace-me-1');
  });

  /**
   * THE POINT OF THE WHOLE MECHANISM.
   *
   * Before Phase 7 only code holding a `req` could correlate — which excluded
   * every service, and therefore excluded `payment.service.js`,
   * `payout.service.js` and the delivery worker, the four places whose log
   * lines actually matter during an incident.
   *
   * Asserted through the logger rather than by inspecting the store, because
   * the store being populated is not the claim. The claim is that a line
   * written by code which was never handed the request comes out carrying its
   * id.
   */
  it('reaches a log line written by code that never saw the request', async () => {
    await runWithContext({ requestId: 'deep-trace-9' }, async () => {
      // Something a service does: an await, then a call into another module.
      await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));

      expect(getRequestId(), 'the store did not survive the async hops').toBe('deep-trace-9');

      logger.error('Payout provider threw', {
        failure: FAILURE.PAYOUT,
        payoutId: 'payout-1',
      });
    });

    const [event] = capturedFailures(FAILURE.PAYOUT);
    expect(event, 'the failure was never captured').toBeDefined();
    expect(event.requestId).toBe('deep-trace-9');
    expect(event.context.requestId).toBe('deep-trace-9');
  });

  it('leaves the id absent for background work rather than inventing one', () => {
    logger.error('Settlement release failed', { entryId: 'e1' });

    const [event] = capturedEvents();
    expect(event.requestId).toBeUndefined();
  });

  it('lets an explicit id win over the ambient one', async () => {
    await runWithContext({ requestId: 'ambient' }, () => {
      logger.error('Replayed job failed', { requestId: 'original-request' });
    });

    expect(capturedEvents()[0].context.requestId).toBe('original-request');
  });
});

/* ========================================================================== *
 * 2. Error capture
 * ========================================================================== */

describe('failures become telemetry events', () => {
  it('forwards error and warn, and never info or debug', () => {
    logger.error('an error', {});
    logger.warn('a warning', {});
    logger.info('an info line', {});
    logger.debug('a debug line', {});

    expect(capturedEvents().map((event) => event.severity)).toEqual(['error', 'warn']);
  });

  /**
   * `LOG_LEVEL` must not be able to silence an alert.
   *
   * `WEBHOOK_FAILURE` is logged at warn — a callback for an unknown payment is
   * not a crash — so a production deployment running `LOG_LEVEL=error` would
   * lose every forged-signature event if capture happened after the level
   * check. Turning the log volume down must not turn the pager off.
   */
  it('captures below the log-level threshold', async () => {
    vi.resetModules();
    process.env.LOG_LEVEL = 'error';

    const { default: quietLogger } = await import('../../src/config/logger.js');
    const memory = await import('../../src/observability/providers/memory.provider.js');

    memory.clearCapturedEvents();
    quietLogger.warn('Webhook signature verification failed', { failure: FAILURE.WEBHOOK });

    expect(memory.capturedFailures(FAILURE.WEBHOOK)).toHaveLength(1);

    process.env.LOG_LEVEL = 'error';
    vi.resetModules();
  });

  it('carries the stack when the thrown Error is passed', () => {
    const error = new TypeError('cannot read properties of undefined');
    logger.error('Something went wrong', { failure: FAILURE.UNEXPECTED }, error);

    const [event] = capturedEvents();
    // Security Fix 5: a sanitised COPY, never the thrown object itself — but
    // still an Error, with the same name, message and stack frames to group on.
    expect(event.error).not.toBe(error);
    expect(event.error).toBeInstanceOf(Error);
    expect(event.error.name).toBe('TypeError');
    expect(event.error.message).toBe(error.message);
    expect(event.error.stack).toContain('TypeError');
    expect(event.error.stack.split('\n').slice(1)).toEqual(error.stack.split('\n').slice(1));
  });

  /**
   * The six kinds, each asserted at the shape a real call site produces. The
   * value of a closed taxonomy is that an alert rule matches a constant rather
   * than a message somebody may reword; this is the test that fails if one is
   * renamed.
   */
  it.each([
    [FAILURE.PAYMENT, 'Payment provider failed to open an attempt'],
    [FAILURE.WEBHOOK, 'Webhook reported a mismatched amount'],
    [FAILURE.PAYOUT, 'Payout provider threw'],
    [FAILURE.NOTIFICATION, 'Email provider threw'],
    [FAILURE.INVENTORY_RESERVATION, 'Inventory reservation refused'],
    [FAILURE.UNEXPECTED, 'Something went wrong'],
  ])('tags %s onto the event, not just into the context', (failure, message) => {
    logger.error(message, { failure });

    const [event] = capturedEvents();
    expect(event.failure).toBe(failure);
    expect(event.message).toBe(message);
    // Kept in the context too, so the log line and the event agree.
    expect(event.context.failure).toBe(failure);
  });

  it('records the timestamp and severity every adapter needs', () => {
    logger.error('boom', { failure: FAILURE.PAYMENT });

    const [event] = capturedEvents();
    expect(event.severity).toBe('error');
    expect(new Date(event.timestamp).toString()).not.toBe('Invalid Date');
  });

  /**
   * An unexpected 5xx, end to end through the real Express stack.
   *
   * A route is made to throw a TypeError — not an ApiError — so it travels the
   * `isOperational: false` branch of the error handler, which is the branch
   * that produces the taxonomy tag.
   */
  it('captures an unexpected 5xx from a real request, with its correlation id', async () => {
    const spy = vi
      .spyOn(mongoose.Model, 'findById')
      .mockImplementationOnce(() => {
        throw new TypeError('simulated driver fault');
      });

    const response = await api()
      .get('/api/v1/catalog/products/65f0c0ffee0c0ffee0c0ffe1')
      .set('X-Request-Id', 'five-hundred-1');

    spy.mockRestore();

    expect(response.status).toBe(500);

    const [event] = capturedFailures(FAILURE.UNEXPECTED);
    expect(event, 'an unexpected 5xx produced no telemetry event').toBeDefined();
    expect(event.requestId).toBe('five-hundred-1');
    expect(event.context.method).toBe('GET');
    expect(event.context.statusCode).toBe(500);
  });

  /**
   * The inverse, and the more important half: a 404 is the API working. An
   * error tracker fed every 4xx is an error tracker nobody reads.
   */
  it('does not tag an ordinary 4xx as an unexpected failure', async () => {
    await api().get('/api/v1/catalog/products/65f0c0ffee0c0ffee0c0ffe1');

    expect(capturedFailures(FAILURE.UNEXPECTED)).toHaveLength(0);
  });
});

/* ========================================================================== *
 * 3. No secret leakage — through the real logger, not the redactor
 * ========================================================================== */

describe('no secret reaches the tracker', () => {
  /**
   * `tests/unit/redaction.test.js` proves the redactor. This proves it is
   * actually WIRED — that a call site cannot reach a provider with a raw
   * context by going through the ordinary logger.
   */
  it('redacts before the provider ever sees the event', () => {
    logger.error('Payout provider threw', {
      failure: FAILURE.PAYOUT,
      payoutId: 'p1',
      providerResponse: {
        beneficiary: { accountNumber: '000123456789', ifsc: 'HDFC0001234' },
        headers: { Authorization: 'Bearer sk_live_secret' },
      },
    });

    const [event] = capturedEvents();
    const printed = JSON.stringify(event.context);

    expect(printed).not.toContain('000123456789');
    expect(printed).not.toContain('HDFC0001234');
    expect(printed).not.toContain('sk_live_secret');
    expect(event.context.payoutId).toBe('p1');
  });

  it('never puts a password into telemetry, even on a failed login', async () => {
    await api()
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: 'SuperSecret123' });

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain('SuperSecret123');
  });

  it('never puts a bearer token into telemetry, even on a rejected request', async () => {
    await api()
      .get('/api/v1/users/me')
      .set('Authorization', 'Bearer forged.token.value')
      .set('X-Request-Id', 'auth-fail-1');

    const printed = JSON.stringify(capturedEvents());
    expect(printed).not.toContain('forged.token.value');
  });
});

/* ========================================================================== *
 * 4. Health responses
 * ========================================================================== */

describe('health endpoints', () => {
  it('keeps the liveness probe cheap and unchanged', async () => {
    const response = await api().get('/health');

    expect(response.status).toBe(200);
    expect(response.body.data.database.status).toBe('connected');
    expect(response.body.data.environment).toBe('test');
    // The contract Render and the E2E stack rely on.
    expect(response.body.data).toHaveProperty('uptime');
    expect(response.body.data).toHaveProperty('timestamp');
  });

  it('reports database, queue and every provider on the readiness probe', async () => {
    const response = await api().get('/health/ready');

    expect(response.status).toBe(200);
    expect(response.body.data.ready).toBe(true);

    const { components } = response.body.data;

    expect(components.database.state).toBe(COMPONENT_STATE.OK);
    expect(components.database.latencyMs).toBeGreaterThanOrEqual(0);

    expect(components.queue.state).toBe(COMPONENT_STATE.OK);
    expect(components.queue.waiting).toBe(0);
    expect(components.queue).toHaveProperty('oldestWaitingMinutes');

    for (const rail of ['payment', 'payout', 'email', 'push', 'media', 'telemetry']) {
      expect(components.providers[rail], `${rail} missing from the report`).toBeDefined();
      expect(components.providers[rail].state).toBeDefined();
    }
  });

  it('names the mock rails as degraded rather than pretending they work', async () => {
    const { components, degraded } = (await api().get('/health/ready')).body.data;

    expect(components.providers.payment.configured).toBe('mock');
    expect(components.providers.payment.state).toBe(COMPONENT_STATE.DEGRADED);
    expect(degraded).toContain('payment');
    expect(degraded).toContain('payout');
  });

  /**
   * The rule that keeps this endpoint safe to expose without a token.
   *
   * It reports STATES, never VALUES. A readiness probe that helpfully printed
   * the Mongo URI to explain a connection problem has published the credential
   * to every monitor that polls it.
   */
  it('reports states, never configuration values', async () => {
    const body = JSON.stringify((await api().get('/health/ready')).body);

    expect(body).not.toContain(process.env.MONGODB_URI);
    expect(body).not.toContain(process.env.JWT_ACCESS_SECRET);
    expect(body).not.toContain(process.env.JWT_REFRESH_SECRET);
    expect(body).not.toMatch(/mongodb(\+srv)?:\/\//);
  });

  it('reports which telemetry provider actually resolved, not which was asked for', async () => {
    const { telemetry } = (await api().get('/health/ready')).body.data.components.providers;

    expect(telemetry.configured).toBe('memory');
    expect(telemetry.active).toBe('memory');
    expect(telemetry.state).toBe(COMPONENT_STATE.OK);
  });

  it('answers 503 when the database cannot be queried', async () => {
    const spy = vi
      .spyOn(mongoose.connection.db.admin(), 'ping')
      .mockRejectedValueOnce(new Error('connection reset'));

    // `.admin()` returns a new object each call, so patch the factory instead.
    const adminSpy = vi.spyOn(mongoose.connection.db, 'admin').mockReturnValue({
      ping: () => Promise.reject(new Error('connection reset')),
    });

    const response = await api().get('/health/ready');

    adminSpy.mockRestore();
    spy.mockRestore();

    expect(response.status).toBe(503);
    expect(response.body.data.ready).toBe(false);
    expect(response.body.data.components.database.state).toBe(COMPONENT_STATE.DOWN);
    // The driver's message can carry the connection string; only the name is kept.
    expect(JSON.stringify(response.body)).not.toContain('connection reset');
  });

  it('is reachable without a token, because a probe cannot hold one', async () => {
    const anonymous = await api().get('/health/ready');
    expect(anonymous.status).toBe(200);

    const { token } = await registerAndLogin();
    const authenticated = await api().get('/health/ready').set(authed(token));
    expect(authenticated.status).toBe(200);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
