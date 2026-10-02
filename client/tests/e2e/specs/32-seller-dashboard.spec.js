import { test, expect, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE SELLER DASHBOARD SAYS WHAT IS TRUE
 * ==========================================================================
 *
 * Two things on it were not read from anything:
 *
 *   · the pill beside the business name read "Verified seller" whatever the
 *     seller's status was — true only because the server refuses the dashboard
 *     to a seller who is not approved;
 *   · the foot of the page read "Payouts are next", long after the earnings
 *     page existed.
 *
 * The pill is now the seller's own `status` from the dashboard response, in the
 * words the seller home page uses, and the placeholder is a way in to earnings.
 *
 * Every account here is seeded or made through the real endpoints. No seller
 * status is invented: approved, rejected and suspended are seeded sellers, and
 * the pending one registers through the real "become a seller" endpoint.
 */

const API = `${API_URL}/api/v1`;
const DASHBOARD = '/vendor/dashboard';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function apiSession(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.accessToken;
}

async function sellerStatus(request, email) {
  const response = await request.get(`${API}/vendor/me`, { headers: bearer(await apiSession(request, email)) });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.seller.status;
}

async function signInAs(page, email) {
  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** A brand-new seller, exactly as "Sell" makes one: registered, and awaiting review. */
async function pendingSeller(request) {
  const email = `e2e.dashboard.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Dash', lastName: 'Pending', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const applied = await request.post(`${API}/vendor/register`, {
    headers: bearer(await apiSession(request, email)),
    data: { businessName: 'Dashboard Pending Traders', sellerType: 'MANUFACTURER' },
  });
  expect(applied.ok(), await applied.text()).toBe(true);
  return email;
}

/** Open the dashboard and wait for the server's answer about it. */
async function openDashboard(page) {
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/dashboard');
  await page.goto(DASHBOARD);
  return answered;
}

const main = (page) => page.locator('main');
const pill = (page) => main(page).locator('[data-seller-status]');

test.describe('an approved seller', () => {
  test('is shown their real status, in the seller home’s own words', async ({ page, signIn }) => {
    const sellerCalls = [];
    page.on('request', (req) => {
      const { pathname } = new URL(req.url());
      if (pathname.startsWith('/api/v1/vendor/')) sellerCalls.push(pathname);
    });

    await signIn('vendor');
    const answered = await openDashboard(page);
    expect(answered.status()).toBe(200);
    const { seller } = (await answered.json()).data;
    expect(seller.status).toBe('APPROVED');

    await expect(main(page).getByRole('heading', { level: 1, name: seller.businessName })).toBeVisible();
    await expect(pill(page)).toHaveText('Approved seller');
    await expect(pill(page)).toHaveAttribute('data-seller-status', 'APPROVED');
    await expect(pill(page)).toHaveClass(/text-success/);
    await expect(main(page).getByText('Verified seller')).toHaveCount(0);

    // The same words the seller home uses for the same seller.
    await page.goto('/vendor');
    await expect(main(page).getByText('Approved seller', { exact: true }).first()).toBeVisible();

    // The status came with the dashboard itself: one dashboard request, and no
    // other seller-profile read made on its behalf.
    await openDashboard(page);
    await expect(pill(page)).toHaveText('Approved seller');
    const dashboardReads = sellerCalls.filter((path) => path === '/api/v1/vendor/dashboard');
    expect(dashboardReads).toHaveLength(2); // one per visit above
    const others = new Set(sellerCalls.filter((path) => path !== '/api/v1/vendor/dashboard'));
    for (const path of others) {
      // What the shell and the seller home ask for on their own account — nothing new for the pill.
      expect(path, `an unexpected seller request: ${path}`).toMatch(
        /^\/api\/v1\/vendor\/(me|notifications\/unread-count|documents|products|inventory|b2b\/|settlements|ads|ad-)/,
      );
    }
    page.expectClean();
  });

  test('is pointed at earnings, not told that payouts are still to come', async ({ page, signIn }) => {
    await signIn('vendor');
    await openDashboard(page);
    await expect(pill(page)).toBeVisible();

    await expect(main(page).getByText(/payouts are next/i)).toHaveCount(0);
    await expect(main(page).getByText(/arrive with their own module/i)).toHaveCount(0);

    await expect(main(page).getByRole('heading', { level: 2, name: 'Earnings' })).toBeVisible();
    const link = main(page).getByRole('link', { name: 'Earnings and payouts' });
    await expect(link).toHaveAttribute('href', '/vendor/settlements');

    // The dashboard invents no figures of its own.
    await expect(main(page).getByText(/₹/)).toHaveCount(0);

    // And the destination is the earnings page that already exists.
    await link.click();
    await expect(page).toHaveURL(/\/vendor\/settlements$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Earnings' })).toBeVisible();
    page.expectClean();
  });

  test('still has every other way into their work', async ({ page, signIn }) => {
    await signIn('vendor');
    await openDashboard(page);
    await expect(pill(page)).toBeVisible();

    for (const title of ['Catalogue', 'Stock', 'Retail', 'Wholesale', 'Advertising', 'Earnings']) {
      await expect(main(page).getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
    }
    for (const href of [
      '/vendor/products',
      '/vendor/products/new',
      '/vendor/inventory',
      '/vendor/b2b/orders?channel=B2C',
      '/vendor/b2b/rfqs',
      '/vendor/b2b/orders',
      '/vendor/b2b/disputes',
      '/vendor/ads',
      '/vendor/ad-bookings',
      '/vendor/ad-auctions',
      '/vendor/ad-auctions?tab=bids',
      '/vendor/settlements',
    ]) {
      await expect(main(page).locator(`a[href="${href}"]`), href).toHaveCount(1);
    }
    await expect(main(page).getByRole('heading', { name: 'Setup' })).toBeVisible();
    await expect(main(page).getByRole('link', { name: 'Account settings' })).toHaveAttribute('href', '/vendor');
    page.expectClean();
  });
});

test.describe('a seller who is not approved', () => {
  /**
   * The server refuses the dashboard to these sellers and says why; the page
   * shows that answer and the way back to onboarding. That behaviour is not
   * new and is not changed — what matters here is that none of them is ever
   * told they are a verified or approved seller.
   */
  for (const [label, emailFor, status, says] of [
    ['pending', (request) => pendingSeller(request), 'PENDING', /still under review/i],
    ['rejected', async () => 'audit.vendor.rej@example.com', 'REJECTED', /was not approved/i],
    ['suspended', async () => 'audit.vendor.susp@example.com', 'SUSPENDED', /has been suspended/i],
  ]) {
    test(`a ${label} seller is told their real state, and never that they are verified`, async ({ page, request }) => {
      const email = await emailFor(request);
      expect(await sellerStatus(request, email)).toBe(status);

      await signInAs(page, email);
      const answered = await openDashboard(page);
      expect(answered.status()).toBe(403);

      // The server's own account of where this seller stands.
      await expect(main(page).getByText(says)).toBeVisible();
      await expect(main(page).getByRole('link', { name: /go to onboarding/i })).toHaveAttribute('href', '/vendor');

      // No status pill at all, and no claim of approval in any wording.
      await expect(pill(page)).toHaveCount(0);
      await expect(main(page).getByText(/verified seller|approved seller/i)).toHaveCount(0);
      await expect(main(page).getByRole('heading', { level: 2, name: 'Earnings' })).toHaveCount(0);

      // Their real status is what the seller home shows them.
      await main(page).getByRole('link', { name: /go to onboarding/i }).click();
      await expect(page).toHaveURL(/\/vendor$/);
      await expect(main(page).getByText(/approved seller/i)).toHaveCount(0);
    });
  }
});
