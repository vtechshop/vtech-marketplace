import { test, expect, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE SELLER WORKSPACE OPENS FOR SELLERS — on every seller page
 * ==========================================================================
 *
 * A seller page has two gates. `RoleRoute` asks what the token permits;
 * `SellerRoute` asks whether the account IS a seller (`GET /vendor/me`). The
 * sponsored-ads pages and the supplier side of B2B had only the first, so an
 * account that held the permission with no seller profile behind it — an
 * administrator, or a VENDOR role nobody registered — was shown the page and
 * then refused by every request it made.
 *
 * Both groups now sit behind `SellerRoute`, the same gate the dashboard,
 * catalogue, inventory and settlements already had. The server is unchanged and
 * still authorises every request itself.
 *
 * Every account here is seeded or made through the real endpoints, in this
 * run's own throwaway database.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

/** One page from each group the gate was missing on, and its heading. */
const SELLER_PAGES = [
  ['/vendor/ads', 'Sponsored ads'],
  ['/vendor/ad-auctions', 'Placement auctions'],
  ['/vendor/ad-bookings', null],
  ['/vendor/b2b/rfqs', null],
  ['/vendor/b2b/orders', null],
  ['/vendor/b2b/disputes', null],
];

/** The detail routes of the same groups. The ids are well-formed and belong to nobody. */
const NOBODY = '64b7f0c2a1d3e4f5a6b7c8d9';
const SELLER_DETAIL_PAGES = [
  `/vendor/ads/${NOBODY}`,
  `/vendor/ad-auctions/${NOBODY}`,
  `/vendor/b2b/rfqs/${NOBODY}`,
  `/vendor/b2b/orders/${NOBODY}`,
  `/vendor/b2b/disputes/${NOBODY}`,
];

async function apiSession(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.ok(), await response.text()).toBe(true);
  const { data } = await response.json();
  return { token: data.accessToken, userId: data.user.id ?? data.user._id, roles: data.user.roles };
}

async function vendorMe(request, token) {
  const response = await request.get(`${API}/vendor/me`, { headers: bearer(token) });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data;
}

async function registerCustomer(request) {
  const email = `e2e.guard.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const response = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Guard', lastName: 'Check', email, password: PASSWORD, role: 'CUSTOMER' },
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

/**
 * Every request to the seller API, except the two that are not seller-only:
 * `/vendor/me` is the identity question itself and answers anyone signed in.
 */
function watchSellerApi(page) {
  const seen = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/v1/vendor/') && pathname !== '/api/v1/vendor/me') seen.push(pathname);
  });
  return seen;
}

/**
 * Ask for `path` and say where the account ended up, once both gates have
 * answered: the seller check is over and a real page has drawn. A page shows
 * that with its heading, or — where it has nothing to show this account — with
 * a notice in place of one. A loader is neither.
 */
async function landing(page, path) {
  await page.goto(path);
  await expect(page.getByText('Checking your seller account…')).toHaveCount(0);
  await expect(
    page.locator('main').locator('h1, [role="alert"], [role="status"]:not(:has(.animate-spin))').first(),
  ).toBeVisible();
  return new URL(page.url()).pathname;
}

test.describe('an account that is not a seller is stopped before a seller page draws', () => {
  test('a customer is refused every seller page, and asks the seller API for nothing', async ({ page, signIn }) => {
    await signIn('customer');
    const seen = watchSellerApi(page);

    // No permission at all: the first gate answers, as it always did.
    for (const [path, heading] of SELLER_PAGES) {
      expect(await landing(page, path), `a customer was let into ${path}`).toBe('/forbidden');
      if (heading) await expect(page.getByRole('heading', { level: 1, name: heading })).toHaveCount(0);
    }
    for (const path of SELLER_DETAIL_PAGES) {
      expect(await landing(page, path), `a customer was let into ${path}`).toBe('/forbidden');
    }

    expect(seen, 'a customer reached for the seller API').toEqual([]);
    page.expectClean();
  });

  test('an administrator, who holds every permission and sells nothing, is sent to the seller page', async ({
    page,
    request,
    signIn,
  }) => {
    const admin = await apiSession(request, ACCOUNTS.admin);
    expect((await vendorMe(request, admin.token)).isSeller).toBe(false);

    await signIn('admin');
    const seen = watchSellerApi(page);

    for (const [path, heading] of SELLER_PAGES) {
      expect(await landing(page, path), `${path} drew for an account with no seller profile`).toBe('/vendor');
      if (heading) await expect(page.getByRole('heading', { level: 1, name: heading })).toHaveCount(0);
    }
    for (const path of SELLER_DETAIL_PAGES) {
      expect(await landing(page, path), `${path} drew for an account with no seller profile`).toBe('/vendor');
    }

    // The point of the gate: nothing seller-only was asked for, so nothing was refused.
    expect(seen, 'a seller-only request was made before the gate answered').toEqual([]);
    page.expectClean();
  });

  test('an account holding VENDOR with no seller profile is sent to the seller page', async ({ page, request }) => {
    // The legacy shape: the role, and nothing behind it. Made with the real
    // admin endpoint, on an account created for this test.
    const email = await registerCustomer(request);
    const target = await apiSession(request, email);
    const admin = await apiSession(request, ACCOUNTS.admin);
    const changed = await request.patch(`${API}/admin/users/${target.userId}/roles`, {
      headers: bearer(admin.token),
      data: { roles: ['VENDOR'] },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    const fresh = await apiSession(request, email);
    expect(fresh.roles).toEqual(['VENDOR']);
    expect((await vendorMe(request, fresh.token)).isSeller).toBe(false);

    await signInAs(page, email);
    const seen = watchSellerApi(page);

    for (const [path] of SELLER_PAGES) {
      expect(await landing(page, path), `${path} drew for a role with no seller profile`).toBe('/vendor');
    }

    expect(seen, 'a seller-only request was made before the gate answered').toEqual([]);
    page.expectClean();
  });

  test('the server refuses the same accounts itself, whatever the router does', async ({ request }) => {
    // The gate is a courtesy. This is the protection, and it is unchanged.
    for (const account of ['customer', 'admin']) {
      const { token } = await apiSession(request, ACCOUNTS[account]);
      for (const path of ['/vendor/ads/campaigns', '/vendor/ad-auctions', '/vendor/ad-bookings', '/vendor/b2b/rfqs']) {
        const response = await request.get(`${API}${path}`, { headers: bearer(token) });
        expect(response.status(), `${account} read ${path}`).toBe(403);
      }
    }
  });
});

test.describe('a seller still has the whole workspace', () => {
  test('an approved seller opens a page from every group', async ({ page, signIn }) => {
    await signIn('vendor');

    for (const [path, heading] of SELLER_PAGES) {
      expect(await landing(page, path), `the seller was turned away from ${path}`).toBe(path);
      if (heading) await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    }
    page.expectClean();
  });
});

test.describe('the way into selling is not gated', () => {
  for (const role of ['customer', 'admin', 'vendor']) {
    test(`/vendor itself still opens for ${role}`, async ({ page, signIn }) => {
      await signIn(role);
      expect(await landing(page, '/vendor')).toBe('/vendor');
      page.expectClean();
    });
  }

  /**
   * A seller who is pending, rejected or suspended IS a seller: the gate asks
   * whether a profile exists, not what state it is in, and the server decides
   * what such a seller may do. These pages now answer to that same gate, so
   * such an account must be treated on them exactly as it already was on the
   * dashboard — no new status rule was introduced.
   */
  const stays = async (page, path) => (await landing(page, path)) === path;

  for (const [label, email, status] of [
    ['rejected', 'audit.vendor.rej@example.com', 'REJECTED'],
    ['suspended', 'audit.vendor.susp@example.com', 'SUSPENDED'],
  ]) {
    test(`a ${label} seller is treated on these pages as on the dashboard`, async ({ page, request }) => {
      const me = await vendorMe(request, (await apiSession(request, email)).token);
      expect(me.isSeller).toBe(true);
      expect(me.seller.status).toBe(status);

      await signInAs(page, email);
      expect(await landing(page, '/vendor'), `/vendor closed to a ${label} seller`).toBe('/vendor');

      const onDashboard = await stays(page, '/vendor/dashboard');
      for (const [path] of SELLER_PAGES) {
        expect(await stays(page, path), `${path} and the dashboard disagree about a ${label} seller`).toBe(onDashboard);
      }
    });
  }

  test('a pending seller, fresh from Sell, is treated on these pages as on the dashboard', async ({
    page,
    request,
  }) => {
    const email = await registerCustomer(request);
    const session = await apiSession(request, email);
    const registered = await request.post(`${API}/vendor/register`, {
      headers: bearer(session.token),
      data: { businessName: 'Guard Pending Traders', sellerType: 'MANUFACTURER' },
    });
    expect(registered.ok(), await registered.text()).toBe(true);
    const me = await vendorMe(request, (await apiSession(request, email)).token);
    expect(me.isSeller).toBe(true);
    expect(me.seller.status).toBe('PENDING');

    await signInAs(page, email);
    expect(await landing(page, '/vendor'), '/vendor closed to a pending seller').toBe('/vendor');

    const onDashboard = await stays(page, '/vendor/dashboard');
    for (const [path] of SELLER_PAGES) {
      expect(await stays(page, path), `${path} and the dashboard disagree about a pending seller`).toBe(onDashboard);
    }
  });
});
