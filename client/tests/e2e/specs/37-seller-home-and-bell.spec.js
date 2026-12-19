import { test, expect, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * The seller home and the notification panel, after their redesign.
 *
 * The redesign changed how these look and nothing about what they do, so every
 * expectation here is taken from what the server answered in this run: the
 * seller's own name and status, their own notifications, their own count. No
 * figure or name is written into this file.
 */

const API = `${API_URL}/api/v1`;
const VENDOR_LIST = '/api/v1/vendor/notifications';
const WIDTHS = [390, 768, 1024, 1280, 1440];

/** The same grouping the panel draws its chips from, by label. */
const GROUP_OF = {
  ORDER: 'Orders',
  PAYMENT: 'Payments',
  SETTLEMENT: 'Payments',
  PAYOUT: 'Payments',
  CATALOG: 'Products',
  B2B: 'Wholesale',
  DISPUTE: 'Wholesale',
};
const groupOf = (category) => GROUP_OF[category] ?? 'Other';

const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const main = (page) => page.locator('main');
const bell = (page) => page.locator('header').getByRole('button', { name: /^notifications/i });
const panel = (page) => page.getByRole('dialog', { name: 'Notifications' });
const rows = (page) => panel(page).getByRole('listitem');
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function apiSession(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.accessToken;
}

async function unreadCount(request, token) {
  const response = await request.get(`${API}/vendor/notifications/unread-count`, { headers: bearer(token) });
  return (await response.json()).data?.count ?? 0;
}

/** Something real for the seller to read: a business buyer asks for a quote. */
async function raiseRequest(request) {
  const buyer = await apiSession(request, ACCOUNTS.b2bBuyer);
  const found = await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, { headers: bearer(buyer) });
  expect(found.ok(), await found.text()).toBe(true);
  const product = (await found.json()).data.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();
  const raised = await request.post(`${API}/customer/b2b/rfqs`, {
    headers: bearer(buyer),
    data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: product.id, quantity: 100, targetUnitPrice: 50000 }] },
  });
  expect(raised.status(), await raised.text()).toBe(201);
}

/** The seller, with at least `atLeast` unread notifications waiting. */
async function sellerWithUnread(request, atLeast) {
  const token = await apiSession(request, ACCOUNTS.vendor);
  const before = await unreadCount(request, token);
  const wanted = Math.max(atLeast, before + 1);
  for (let i = before; i < wanted; i += 1) await raiseRequest(request);
  await expect
    .poll(() => unreadCount(request, token), { message: 'the seller was never told', timeout: 15_000 })
    .toBeGreaterThanOrEqual(wanted);
  return token;
}

/** Open the panel and hand back the list the server gave it. */
async function openPanel(page) {
  const listed = page.waitForResponse((r) => new URL(r.url()).pathname === VENDOR_LIST);
  await bell(page).click();
  await expect(panel(page)).toBeVisible();
  const items = (await (await listed).json()).data;
  await expect(rows(page)).toHaveCount(items.length);
  return items;
}

test.describe('the seller home', () => {
  test('shows the seller’s own name and status, and its actions go where they say', async ({
    page,
    request,
    signIn,
  }) => {
    const token = await apiSession(request, ACCOUNTS.vendor);
    const me = await request.get(`${API}/vendor/me`, { headers: bearer(token) });
    const seller = (await me.json()).data.seller ?? (await me.json()).data;
    expect(seller.status).toBe('APPROVED');

    await signIn('vendor');
    await page.goto('/vendor');
    const hero = main(page).locator('header').first();
    await expect(hero.getByRole('heading', { level: 1, name: seller.businessName })).toBeVisible();
    await expect(hero.getByText('Approved seller', { exact: true })).toBeVisible();

    // The balance is the earnings page's own figure, from the same answer.
    const balance = await request.get(`${API}/vendor/settlements/balance`, { headers: bearer(token) });
    if (balance.ok()) {
      const card = hero.getByRole('link', { name: /payout balance/i });
      await expect(card).toHaveAttribute('href', '/vendor/settlements');
      await expect(card.getByText(/₹/)).toBeVisible();
    }

    await expect(hero.getByRole('link', { name: 'Add product' })).toHaveAttribute('href', '/vendor/products/new');
    await expect(main(page).locator('#recent-orders')).toBeVisible();

    await hero.getByRole('link', { name: 'Go to dashboard' }).click();
    await expect(page).toHaveURL(/\/vendor\/dashboard$/);
    await page.goBack();
    await main(page).locator('header').first().getByRole('link', { name: 'Add product' }).click();
    await expect(page).toHaveURL(/\/vendor\/products\/new$/);
    page.expectClean();
  });

  for (const width of WIDTHS) {
    test(`does not scroll sideways at ${width}px, with the panel open or closed`, async ({
      page,
      request,
      signIn,
    }) => {
      await sellerWithUnread(request, 1);
      await page.setViewportSize({ width, height: 900 });
      await signIn('vendor');
      await page.goto('/vendor');
      await expect(main(page).locator('#recent-orders')).toBeVisible();
      expect(await sideways(page), 'the page is wider than the screen').toBe(0);

      await openPanel(page);
      const box = await panel(page).boundingBox();
      expect(box.x, 'the panel runs off the left edge').toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, 'the panel runs off the right edge').toBeLessThanOrEqual(width);
      expect(await sideways(page), 'the open panel widened the page').toBe(0);
      // Every row is inside the panel, not clipped past its edge.
      for (const row of await rows(page).all()) {
        const inner = await row.boundingBox();
        expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
      }
    });
  }
});

test.describe('the notification panel', () => {
  test('opens on the seller’s unread notifications, with the server’s count', async ({ page, request, signIn }) => {
    const token = await sellerWithUnread(request, 2);
    const count = await unreadCount(request, token);

    await signIn('vendor');
    await page.goto('/vendor');
    await expect(bell(page)).toHaveAccessibleName(`Notifications, ${count} unread`);

    const lists = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (/^\/api\/v1\/(customer|vendor|affiliate|admin)\/notifications$/.test(url.pathname)) {
        lists.push(`${url.pathname}${url.search}`);
      }
    });
    const items = await openPanel(page);

    // The Selling inbox, unread only — and no other inbox.
    expect(lists).toHaveLength(1);
    expect(lists[0]).toMatch(/^\/api\/v1\/vendor\/notifications\?/);
    expect(lists[0]).toContain('unreadOnly=true');
    await expect(panel(page).getByText(`${count} unread`, { exact: true })).toBeVisible();
    await expect(panel(page).getByRole('tab', { selected: true })).toHaveText(`Unread (${count})`);
    for (const item of items) {
      await expect(rows(page).filter({ hasText: item.title }).first()).toBeVisible();
    }
    await expect(panel(page).getByRole('link', { name: 'All notifications' })).toHaveAttribute(
      'href',
      '/account/notifications?scope=vendor',
    );
    await expect(panel(page).getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/account/notifications?scope=vendor#preferences',
    );
    page.expectClean();
  });

  test('the chips narrow what is already loaded, and ask the server for nothing', async ({
    page,
    request,
    signIn,
  }) => {
    await sellerWithUnread(request, 2);
    await signIn('vendor');
    await page.goto('/vendor');
    const items = await openPanel(page);

    const expected = new Map();
    for (const item of items) expected.set(groupOf(item.category), (expected.get(groupOf(item.category)) ?? 0) + 1);
    const chips = panel(page).getByRole('group', { name: 'Filter by type' });

    if (expected.size < 2) {
      // One kind of thing: nothing to tell apart, so no chips are drawn.
      await expect(chips).toHaveCount(0);
      return;
    }

    const calls = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.includes('/notifications')) calls.push(req.url());
    });

    await expect(chips.getByRole('button')).toHaveCount(expected.size + 1);
    await expect(chips.getByRole('button', { name: `All ${items.length}`, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    for (const [label, count] of expected) {
      const chip = chips.getByRole('button', { name: `${label} ${count}`, exact: true });
      await chip.click();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(rows(page)).toHaveCount(count);
      for (const item of items.filter((entry) => groupOf(entry.category) === label)) {
        await expect(rows(page).filter({ hasText: item.title }).first()).toBeVisible();
      }
    }
    await chips.getByRole('button', { name: `All ${items.length}`, exact: true }).click();
    await expect(rows(page)).toHaveCount(items.length);

    expect(calls, 'a chip made a request').toEqual([]);
    page.expectClean();
  });

  test('opening a notification marks that one read and goes where it points', async ({ page, request, signIn }) => {
    const token = await sellerWithUnread(request, 2);
    const before = await unreadCount(request, token);

    await signIn('vendor');
    await page.goto('/vendor');
    const items = await openPanel(page);
    const index = items.findIndex((item) => item.link);
    expect(index, 'an unread notification with somewhere to go').toBeGreaterThanOrEqual(0);
    const target = items[index];

    const marked = page.waitForResponse((r) => new URL(r.url()).pathname === `${VENDOR_LIST}/${target.id}/read`);
    await rows(page).nth(index).getByRole('link').click();
    expect((await marked).ok()).toBe(true);

    const destination = new URL(target.link, 'http://local.test');
    await expect(page).toHaveURL((url) => url.pathname === destination.pathname && url.search === destination.search);
    await expect(panel(page)).toHaveCount(0);

    // Exactly that one: the count went down by one, on the server and on the bell.
    await expect.poll(() => unreadCount(request, token)).toBe(before - 1);
    await expect(bell(page)).toHaveAccessibleName(`Notifications, ${before - 1} unread`);
    page.expectClean();
  });

  test('"Mark all as read" empties the unread list and clears the count', async ({ page, request, signIn }) => {
    const token = await sellerWithUnread(request, 2);

    await signIn('vendor');
    await page.goto('/vendor');
    await openPanel(page);

    const cleared = page.waitForResponse((r) => new URL(r.url()).pathname === `${VENDOR_LIST}/read-all`);
    await panel(page).getByRole('button', { name: 'Mark all as read' }).click();
    expect((await cleared).ok()).toBe(true);

    await expect(bell(page)).toHaveAccessibleName('Notifications');
    await expect(panel(page).getByText('You are all caught up')).toBeVisible();
    await expect(panel(page).getByText('No unread notifications.')).toBeVisible();
    await expect(panel(page).getByRole('button', { name: 'Mark all as read' })).toHaveCount(0);
    expect(await unreadCount(request, token)).toBe(0);

    // Nothing was deleted: it is all under Read.
    await panel(page).getByRole('tab', { name: 'Read', exact: true }).click();
    await expect(rows(page).first()).toBeVisible();
    page.expectClean();
  });
});
