import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * Which notification inboxes an account polls.
 *
 * The bell used to decide on the VENDOR role whether to poll
 * /vendor/notifications/unread-count, but the server mounts that inbox behind
 * `requireSellerIdentity` — a SellerProfile, in any status. An account holding
 * VENDOR with no profile behind it was refused (403) on every poll. The client
 * now decides on seller identity: the same `/vendor/me` answer the navbar uses.
 *
 * Every account here is either seeded or made through the real endpoints, in
 * this run's own throwaway database.
 */

const UNREAD = /^\/api\/v1\/(customer|vendor|affiliate|admin)\/notifications\/unread-count$/;
const OK = [200, 304];

/** Every unread-count answer the page receives, by inbox. */
function watchInboxes(page) {
  const seen = [];
  page.on('response', (response) => {
    const match = UNREAD.exec(new URL(response.url()).pathname);
    if (match) seen.push({ scope: match[1], status: response.status() });
  });
  return seen;
}

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function apiSession(request, email) {
  const response = await request.post(`${API_URL}/api/v1/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.ok(), await response.text()).toBe(true);
  const { data } = await response.json();
  return { token: data.accessToken, userId: data.user.id ?? data.user._id, roles: data.user.roles };
}

async function vendorMe(request, token) {
  const response = await request.get(`${API_URL}/api/v1/vendor/me`, { headers: bearer(token) });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data;
}

async function registerCustomer(request) {
  const email = `e2e.inbox.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const response = await request.post(`${API_URL}/api/v1/auth/register`, {
    data: { firstName: 'Inbox', lastName: 'Scope', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return email;
}

async function signInAs(page, email) {
  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

async function expectPolled(seen, scope) {
  await expect
    .poll(() => seen.some((entry) => entry.scope === scope), { message: `the ${scope} inbox was never polled`, timeout: 15_000 })
    .toBe(true);
  expect(seen.filter((entry) => entry.scope === scope && !OK.includes(entry.status)), `the ${scope} inbox was refused`).toEqual([]);
}

const bell = (page) => page.locator('header').getByRole('button', { name: /^notifications/i });

test.describe('which notification inboxes an account polls', () => {
  test('an approved seller polls the vendor inbox', async ({ page, signIn }) => {
    const seen = watchInboxes(page);
    await signIn('vendor');

    await page.goto('/vendor');
    await settled(page);

    await expectPolled(seen, 'vendor');
    await expect(bell(page)).toBeVisible();
    page.expectClean();
  });

  test('a pending seller, fresh from Sell, polls the vendor inbox', async ({ page, request }) => {
    const email = await registerCustomer(request);
    const session = await apiSession(request, email);
    const registered = await request.post(`${API_URL}/api/v1/vendor/register`, {
      headers: bearer(session.token),
      data: { businessName: 'Inbox Pending Traders', sellerType: 'MANUFACTURER' },
    });
    expect(registered.ok(), await registered.text()).toBe(true);
    const me = await vendorMe(request, (await apiSession(request, email)).token);
    expect(me.isSeller).toBe(true);
    expect(me.seller.status).toBe('PENDING');

    const seen = watchInboxes(page);
    await signInAs(page, email);
    await page.goto('/vendor');
    await settled(page);

    await expectPolled(seen, 'vendor');
  });

  for (const [label, email, status] of [
    ['rejected', 'audit.vendor.rej@example.com', 'REJECTED'],
    ['suspended', 'audit.vendor.susp@example.com', 'SUSPENDED'],
  ]) {
    test(`a ${label} seller still polls the vendor inbox — identity, not capability`, async ({ page, request }) => {
      // A seller in any status keeps the inbox that explains that status.
      const me = await vendorMe(request, (await apiSession(request, email)).token);
      expect(me.isSeller).toBe(true);
      expect(me.seller.status).toBe(status);

      const seen = watchInboxes(page);
      await signInAs(page, email);
      await page.goto('/vendor');
      await settled(page);

      await expectPolled(seen, 'vendor');
    });
  }

  test('an account holding VENDOR with no seller profile never polls the vendor inbox', async ({ page, request }) => {
    // The legacy shape: the role, and nothing behind it. Made with the real
    // admin endpoint, on an account created for this test.
    const email = await registerCustomer(request);
    const target = await apiSession(request, email);
    const admin = await apiSession(request, ACCOUNTS.admin);
    const changed = await request.patch(`${API_URL}/api/v1/admin/users/${target.userId}/roles`, {
      headers: bearer(admin.token),
      data: { roles: ['VENDOR'] },
    });
    expect(changed.ok(), await changed.text()).toBe(true);

    const fresh = await apiSession(request, email);
    expect(fresh.roles).toEqual(['VENDOR']);
    expect((await vendorMe(request, fresh.token)).isSeller).toBe(false);

    const seen = watchInboxes(page);
    await signInAs(page, email);

    await page.goto('/account/notifications');
    await settled(page);
    await expect(page.getByRole('option', { name: 'Selling' })).toHaveCount(0);

    await page.goto('/dashboard');
    await settled(page);

    // Last on the vendor surface itself, where the bell used to poll.
    await page.goto('/vendor');
    await settled(page);
    await expect(bell(page)).toHaveCount(0);

    expect(seen.filter((entry) => entry.scope === 'vendor'), 'the vendor inbox was polled without a seller profile').toEqual([]);
    page.expectClean();
  });

  for (const [role, home, inbox] of [
    ['customer', '/dashboard', 'customer'],
    ['b2bBuyer', '/b2b', 'customer'],
    ['admin', '/admin/dashboard', 'admin'],
  ]) {
    test(`${role} polls its own inbox and never the vendor one`, async ({ page, signIn }) => {
      const seen = watchInboxes(page);
      await signIn(role);

      await page.goto(home);
      await settled(page);
      await expectPolled(seen, inbox);

      await page.goto('/vendor');
      await settled(page);
      await expect(bell(page)).toHaveCount(0);

      expect(seen.filter((entry) => entry.scope === 'vendor'), `${role} polled the vendor inbox`).toEqual([]);
      page.expectClean();
    });
  }
});
