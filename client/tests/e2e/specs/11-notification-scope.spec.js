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

/* ========================================================================== *
 * "All notifications" opens the inbox the bell was showing
 *
 * There is one inbox page for every audience. The bell's link used to be a bare
 * /account/notifications, and the page then opened Shopping whatever workspace
 * the reader had come from — a seller and an administrator both landed in the
 * wrong inbox. The link now carries the bell's own scope and the page reads it.
 *
 * Asking for an inbox by URL grants nothing: the page offers only the inboxes
 * the account holds, and the server authorises every request as before.
 * ========================================================================== */

test.describe('"All notifications" opens the inbox of the workspace it was clicked in', () => {
  const INBOX = /^\/api\/v1\/(customer|vendor|affiliate|admin)\/notifications(\/|$)/;

  /** Every notification request the page makes, to any inbox, with its answer. */
  function watchInboxRequests(page) {
    const seen = [];
    page.on('response', (response) => {
      const match = INBOX.exec(new URL(response.url()).pathname);
      if (match) seen.push({ scope: match[1], status: response.status() });
    });
    return seen;
  }

  const panel = (page) => page.getByRole('dialog', { name: 'Notifications' });
  const allLink = (page) => panel(page).getByRole('link', { name: 'All notifications' });
  const switcher = (page) => page.getByLabel('Notifications for');
  const inboxHeading = (page) => page.getByRole('heading', { level: 1, name: 'Notifications' });

  /** Open the bell on `path` and return where its "All notifications" link points. */
  async function openBellOn(page, path) {
    await page.goto(path);
    await expect(bell(page)).toBeVisible();
    await bell(page).click();
    await expect(allLink(page)).toBeVisible();
    return allLink(page).getAttribute('href');
  }

  test('from shopping, it opens the shopping inbox, as it always did', async ({ page, signIn }) => {
    await signIn('customer');
    expect(await openBellOn(page, '/dashboard')).toBe('/account/notifications');
    expect(await panel(page).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe(
      '/account/notifications#preferences',
    );

    const seen = watchInboxRequests(page);
    await allLink(page).click();
    await expect(page).toHaveURL(/\/account\/notifications$/);
    await expect(inboxHeading(page)).toBeVisible();
    // One inbox, so nothing to switch between.
    await expect(switcher(page)).toHaveCount(0);
    await expect(page.locator('#preferences')).toBeVisible();

    expect(seen.filter((entry) => entry.scope !== 'customer'), 'a customer asked for another inbox').toEqual([]);
    page.expectClean();
  });

  for (const [role, workspace, scope, label] of [
    ['vendor', '/vendor', 'vendor', 'Selling'],
    ['admin', '/admin/dashboard', 'admin', 'Platform'],
  ]) {
    test(`from the ${scope} workspace, it opens the ${label} inbox`, async ({ page, signIn }) => {
      await signIn(role);
      expect(await openBellOn(page, workspace)).toBe(`/account/notifications?scope=${scope}`);
      expect(await panel(page).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe(
        `/account/notifications?scope=${scope}#preferences`,
      );

      const listed = page.waitForResponse(
        (response) => new URL(response.url()).pathname === `/api/v1/${scope}/notifications`,
      );
      await allLink(page).click();
      await expect(page).toHaveURL(new RegExp(`/account/notifications\\?scope=${scope}$`));
      await expect(inboxHeading(page)).toBeVisible();
      await expect(switcher(page)).toHaveValue(scope);
      await expect(switcher(page).locator('option:checked')).toHaveText(label);
      // The list on the page is that inbox's, and the server let this account read it.
      expect(OK).toContain((await listed).status());
      page.expectClean();
    });
  }

  test('the link follows the workspace, and the page follows the link', async ({ page, signIn }) => {
    await signIn('vendor');

    expect(await openBellOn(page, '/vendor')).toBe('/account/notifications?scope=vendor');
    // The same account, now shopping: the link is not left on the seller inbox.
    expect(await openBellOn(page, '/dashboard')).toBe('/account/notifications');
    expect(await openBellOn(page, '/vendor')).toBe('/account/notifications?scope=vendor');

    await allLink(page).click();
    await expect(switcher(page)).toHaveValue('vendor');

    // The inbox page is itself a shopping surface. Its bell opens Shopping, and
    // the page that is already open moves with it rather than staying on Selling.
    await bell(page).click();
    await expect(allLink(page)).toHaveAttribute('href', '/account/notifications');
    await allLink(page).click();
    await expect(page).toHaveURL(/\/account\/notifications$/);
    await expect(switcher(page)).toHaveValue('customer');

    // The switcher and the URL are one choice, in both directions.
    await switcher(page).selectOption('vendor');
    await expect(page).toHaveURL(/\/account\/notifications\?scope=vendor$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/account\/notifications$/);
    await expect(switcher(page)).toHaveValue('customer');
    page.expectClean();
  });

  for (const [role, held, refused] of [
    ['customer', [], ['admin', 'vendor', 'affiliate', 'nonsense']],
    ['vendor', ['Shopping', 'Selling'], ['admin', 'affiliate']],
  ]) {
    test(`${role} asking by URL for an inbox it does not hold gets Shopping and nothing else`, async ({
      page,
      signIn,
    }) => {
      await signIn(role);
      const seen = watchInboxRequests(page);

      for (const scope of refused) {
        const listed = page.waitForResponse(
          (response) => new URL(response.url()).pathname === '/api/v1/customer/notifications',
        );
        await page.goto(`/account/notifications?scope=${scope}`);
        await expect(inboxHeading(page)).toBeVisible();
        await listed;
        await expect(page.locator('#preferences')).toBeVisible();

        if (held.length) {
          await expect(switcher(page)).toHaveValue('customer');
          await expect(switcher(page).getByRole('option')).toHaveText(held);
        } else {
          await expect(switcher(page)).toHaveCount(0);
        }
      }

      // The page never asked for an inbox this account does not hold, and was never refused one.
      const allowed = role === 'vendor' ? ['customer', 'vendor'] : ['customer'];
      expect(seen.filter((entry) => !allowed.includes(entry.scope)), `${role} reached for another inbox`).toEqual([]);
      expect(seen.filter((entry) => !OK.includes(entry.status)), 'an inbox request was refused').toEqual([]);
    });
  }

  test('the seller home row for unread seller notifications opens the Selling inbox', async ({
    page,
    request,
    signIn,
  }) => {
    // The row is drawn only when something is unread, so give the seller something
    // real to read: a business buyer asks for a quote on one of their products.
    const api = `${API_URL}/api/v1`;
    const buyer = await apiSession(request, ACCOUNTS.b2bBuyer);
    const found = await request.get(`${api}/customer/b2b/products?q=GuardPro&limit=10`, { headers: bearer(buyer.token) });
    expect(found.ok(), await found.text()).toBe(true);
    const product = (await found.json()).data.find((entry) => entry.sku === 'AUD-A-HELM-01');
    expect(product, 'the seeded GuardPro helmet').toBeTruthy();
    const raised = await request.post(`${api}/customer/b2b/rfqs`, {
      headers: bearer(buyer.token),
      data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: product.id, quantity: 100, targetUnitPrice: 50000 }], requirements: 'ISI marked.' },
    });
    expect(raised.status(), await raised.text()).toBe(201);

    const seller = await apiSession(request, ACCOUNTS.vendor);
    await expect
      .poll(
        async () => {
          const response = await request.get(`${api}/vendor/notifications/unread-count`, { headers: bearer(seller.token) });
          return (await response.json()).data?.count ?? 0;
        },
        { message: 'the seller was never told about the request', timeout: 15_000 },
      )
      .toBeGreaterThan(0);

    await signIn('vendor');
    await page.goto('/vendor');
    const row = page.getByRole('link', { name: /Unread seller notifications/ });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('href', '/account/notifications?scope=vendor');

    const lists = [];
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (/^\/api\/v1\/(customer|vendor|affiliate|admin)\/notifications$/.test(path)) lists.push(path);
    });
    const listed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/v1/vendor/notifications',
    );
    await row.click();
    await expect(page).toHaveURL(/\/account\/notifications\?scope=vendor$/);
    await expect(inboxHeading(page)).toBeVisible();
    await expect(switcher(page)).toHaveValue('vendor');
    await expect(switcher(page).locator('option:checked')).toHaveText('Selling');
    expect(OK).toContain((await listed).status());

    // The Shopping LIST was never asked for. (Its unread count is the header
    // bell's own poll on this page, and is not what the page is showing.)
    await expect(page.locator('#preferences')).toBeVisible();
    expect(lists, 'an inbox other than Selling was opened').toEqual(['/api/v1/vendor/notifications']);
    page.expectClean();
  });

  test('the server still refuses an inbox the account does not hold, whatever the page shows', async ({ request }) => {
    const customer = await apiSession(request, ACCOUNTS.customer);
    // The affiliate inbox is not in this list on purpose: the server opens it to
    // any signed-in account and scopes it to the caller, so it has no one else's
    // notifications to give away.
    for (const scope of ['admin', 'vendor']) {
      const response = await request.get(`${API_URL}/api/v1/${scope}/notifications`, {
        headers: bearer(customer.token),
      });
      expect(response.status(), `a customer read the ${scope} inbox`).toBe(403);
    }
  });
});
