import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

/**
 * ==========================================================================
 *  THE PASSWORD RESET LIMITER COUNTS SUCCESSES
 * ==========================================================================
 *
 * This exists because the obvious implementation — reuse `authLimiter` on the
 * reset routes — is silently broken, and broken in a way no integration test
 * would catch.
 *
 * `authLimiter` sets `skipSuccessfulRequests: true`, which is right for sign-in:
 * only failed attempts indicate spraying. The reset request endpoint answers
 * 200 to EVERYTHING, because answering anything else would reveal whether an
 * address has an account. Put those two facts together and `authLimiter` counts
 * exactly nothing there — the endpoint looks guarded, reports 200 forever, and
 * is an unmetered way to send mail to any address on earth.
 *
 * So the property under test is not "a limiter is mounted" but "a SUCCESSFUL
 * request still moves the counter". The middleware is re-imported with its own
 * low ceiling, because `tests/setup.js` deliberately raises the real one so the
 * suite does not throttle itself.
 */

const LIMIT = 3;

let passwordResetLimiter;
let authLimiter;

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('PASSWORD_RESET_RATE_LIMIT_MAX', String(LIMIT));
  vi.stubEnv('AUTH_RATE_LIMIT_MAX', String(LIMIT));

  ({ passwordResetLimiter, authLimiter } = await import('../../src/middleware/rateLimiter.js'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** A tiny app that always succeeds, so only the limiter can produce a 429. */
function appWith(limiter) {
  const app = express();
  app.use(express.json());
  app.post('/probe', limiter, (_req, res) => res.status(200).json({ success: true }));
  return app;
}

async function fire(app, times, body = {}) {
  const statuses = [];
  for (let attempt = 0; attempt < times; attempt += 1) {
    // Sequential on purpose: the counter is what is being observed, and
    // concurrent requests make the boundary non-deterministic.
    // eslint-disable-next-line no-await-in-loop
    const response = await request(app).post('/probe').send(body);
    statuses.push(response.status);
  }
  return statuses;
}

describe('passwordResetLimiter', () => {
  it('counts successful requests and refuses once the ceiling is reached', async () => {
    const statuses = await fire(appWith(passwordResetLimiter), LIMIT + 1, {
      email: 'someone@example.test',
    });

    expect(statuses.slice(0, LIMIT)).toEqual(Array(LIMIT).fill(200));
    expect(statuses.at(-1)).toBe(429);
  });

  it('is not authLimiter, which would never fire on this endpoint', async () => {
    /**
     * The control that makes the assertion above meaningful. Every request here
     * succeeds, exactly as every reset request does, and `authLimiter` lets all
     * of them through no matter how many there are.
     */
    const statuses = await fire(appWith(authLimiter), LIMIT * 3, {
      email: 'someone@example.test',
    });

    expect(statuses.every((status) => status === 200)).toBe(true);
  });

  it('meters each address separately, so one target cannot exhaust another', async () => {
    const app = appWith(passwordResetLimiter);

    const first = await fire(app, LIMIT + 1, { email: 'first@example.test' });
    expect(first.at(-1)).toBe(429);

    // A different address on the same connection still has its own budget: the
    // key is address AND source, so an attacker cannot lock a shared office
    // NAT out of password recovery by spending one bucket.
    const second = await fire(app, 1, { email: 'second@example.test' });
    expect(second).toEqual([200]);
  });

  it('answers with the platform error envelope rather than a bare 429', async () => {
    const app = appWith(passwordResetLimiter);
    await fire(app, LIMIT, { email: 'envelope@example.test' });

    const refused = await request(app)
      .post('/probe')
      .send({ email: 'envelope@example.test' });

    expect(refused.status).toBe(429);
    expect(refused.body.success).toBe(false);
    expect(refused.body.code).toBe('RATE_LIMITED');
  });
});
