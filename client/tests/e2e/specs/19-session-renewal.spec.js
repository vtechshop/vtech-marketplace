import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A SIGNED-IN SESSION RENEWS ITSELF, INSTEAD OF FAILING FIRST
 * ==========================================================================
 *
 * The reported symptom, from an administrator's console:
 *
 *     GET  /api/v1/admin/notifications/unread-count -> 401
 *     POST /api/v1/auth/refresh                     -> 401
 *
 * The first line is the one this spec is about. An access token lasts fifteen
 * minutes and the app used to discover that by FAILING: the first request after
 * the quarter hour — usually the notification poll — earned a 401, the
 * interceptor refreshed, and the request was retried. It recovered every time,
 * and it put a 401 in the console of every signed-in person every fifteen
 * minutes, which is exactly the noise a real auth failure hides in.
 *
 * The session now renews a minute before the token lapses. The second test
 * holds the other half of the line: when a session has genuinely ended, the
 * 401 is still a 401 and the person is still signed out. Nothing here makes an
 * invalid token valid, and the server is unchanged.
 *
 * The clock is virtual (`page.clock`), so fifteen minutes pass in a test that
 * takes seconds. No sleeps, no shortened token lifetime.
 */

const API = '/api/v1';

function recordCalls(page) {
  const calls = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith(API)) {
      calls.push({ method: response.request().method(), path, status: response.status() });
    }
  });
  return calls;
}

const refreshes = (calls) => calls.filter((c) => c.path.endsWith('/auth/refresh'));

test('an admin session renews before its access token expires, earning no 401', async ({
  page,
  signIn,
}) => {
  await signIn('admin');

  const calls = recordCalls(page);
  await page.clock.install();
  await page.goto('/admin/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await settled(page);
  calls.length = 0;

  /**
   * Walk the clock forward until the session renews, rather than jumping to a
   * fixed point: the access token's lifetime is configuration (thirty minutes
   * in this harness, fifteen in development) and this test is about the ORDER
   * of events, not the number. A session that only renews on failure produces
   * its first 401 before it ever produces a refresh.
   */
  for (let minutes = 0; minutes < 40 && refreshes(calls).length === 0; minutes += 5) {
    await page.clock.fastForward('05:00');
    await page.waitForTimeout(250);
  }
  expect(refreshes(calls).length, 'the session never renewed itself').toBeGreaterThanOrEqual(1);

  expect(refreshes(calls).every((c) => c.status === 200), JSON.stringify(refreshes(calls))).toBe(true);
  expect(
    calls.filter((c) => c.status === 401),
    'the session renewed by failing first',
  ).toEqual([]);

  // Still signed in, still an administrator.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  page.expectClean();
});

test('a session that has really ended still 401s and signs the person out', async ({
  page,
  context,
  signIn,
}) => {
  await signIn('admin');

  const calls = recordCalls(page);
  await page.clock.install();
  await page.goto('/admin/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await settled(page);

  // The refresh cookie no longer opens a session — revoked, or expired.
  await context.clearCookies();
  calls.length = 0;

  /**
   * And the access token is refused, which is what the server answers a
   * fifteen-minute-old one. Answered once, to the notification poll; every
   * later call goes to the real server.
   */
  let answered = false;
  await page.route(`**${API}/admin/notifications/unread-count`, async (route) => {
    if (answered) return route.fallback();
    answered = true;
    return route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, message: 'Access token expired', code: 'TOKEN_EXPIRED' }),
    });
  });

  await page.clock.fastForward('01:05'); // one poll interval

  // The refusal stands: the browser cannot talk its way back in.
  await expect
    .poll(() => refreshes(calls).filter((c) => c.status === 401).length, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(1);
  await expect(page, 'an ended session was allowed to continue').toHaveURL(/\/login/, { timeout: 20_000 });

  // One refusal, not a storm of them.
  expect(refreshes(calls).length, JSON.stringify(refreshes(calls))).toBeLessThanOrEqual(2);
});

test('a 401 the renewal did not prevent still recovers through one refresh, with the new token', async ({
  page,
  signIn,
}) => {
  await signIn('admin');

  const calls = recordCalls(page);
  await page.clock.install();
  await page.goto('/admin/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await settled(page);
  calls.length = 0;

  // What the retry actually sends, so a header built from the wrong value shows.
  const sentAuth = [];
  page.on('request', (req) => {
    if (req.url().includes('/admin/notifications/unread-count')) sentAuth.push(req.headers().authorization ?? '');
  });

  /**
   * One refused call, as the server answers a token that expired anyway — the
   * machine slept through the renewal, say. The interceptor is still the net
   * under the renewal, and it must still land.
   */
  let answered = false;
  await page.route(`**${API}/admin/notifications/unread-count`, async (route) => {
    if (answered) return route.fallback();
    answered = true;
    return route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, message: 'Access token expired', code: 'TOKEN_EXPIRED' }),
    });
  });

  await page.clock.fastForward('01:05'); // one poll interval

  const counts = () => calls.filter((c) => c.path.endsWith('/admin/notifications/unread-count'));
  await expect.poll(() => counts().map((c) => c.status), { timeout: 20_000 }).toEqual([401, 200]);
  expect(refreshes(calls).map((c) => c.status), 'the recovery took more than one refresh').toEqual([200]);

  // The retry carried a real token, not whatever the refresh call returned.
  expect(sentAuth.length).toBe(2);
  expect(sentAuth[1], 'the retry was not sent with a bearer JWT').toMatch(/^Bearer ey[\w-]+\.[\w-]+\.[\w-]+$/);

  await expect(page).not.toHaveURL(/\/login/);
});
