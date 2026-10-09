import { devices } from '@playwright/test';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE WAYS IN THAT ONLY A PHONE HAS
 * ==========================================================================
 *
 * Three things are reached differently on a phone, and the specs that cover
 * them were written for the wide layout:
 *
 *   - Searching. The header's search field is hidden below `lg`; a phone gets
 *     a search icon that opens the catalogue, whose own field does the
 *     searching (23-storefront-modes types into the header field).
 *   - The admin console's sections. The sidebar is hidden below `lg`; a phone
 *     gets one "Console" bar that opens the same links (34-admin-categories
 *     and 35-admin-payments click the sidebar).
 *
 * So these are the same journeys, taken the way a phone takes them. Nothing
 * here replaces or loosens the desktop specs.
 *
 * THIS FILE IS A PHONE WHEREVER IT RUNS. The device profile is set here, not
 * left to the project, so the tests mean the same thing under the default
 * desktop project and under a mobile one: Playwright's built-in Pixel 5 —
 * 393 × 727, touch, a mobile user agent, a device scale factor of 2.75. Each
 * test first checks that is really what the page is running as, and every
 * action a finger would make is a tap.
 */
test.use({ ...devices['Pixel 5'] });

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

/** The page really is running as the phone this file asks for. */
async function expectPixel5(page) {
  expect(page.viewportSize()).toEqual({ width: 393, height: 727 });
  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    touch: navigator.maxTouchPoints > 0,
    scale: window.devicePixelRatio,
    agent: navigator.userAgent,
  }));
  // 393 CSS pixels at a 2.75 scale is not a whole number of device pixels, so
  // a visible browser window can report the width one pixel either side.
  expect(Math.abs(seen.width - 393), `the page is ${seen.width}px wide`).toBeLessThanOrEqual(1);
  expect(seen.touch, 'the page has no touch input').toBe(true);
  // The browser holds the scale as a 32-bit float (2.7500000596…).
  expect(seen.scale).toBeCloseTo(2.75, 3);
  expect(seen.agent).toMatch(/Android.*Pixel 5.*Mobile/);
}

/** How far the page can be scrolled sideways. A phone page should not be at all. */
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The console's compact bar: one button naming the section, opening the rest. */
const consoleBar = (page) => page.getByRole('navigation', { name: 'Console sections' });

/** Open the compact Console menu and tap one of its sections. */
async function openConsoleSection(page, name) {
  // The wide layout's sidebar is not what a phone is shown.
  await expect(consoleBar(page)).toHaveCount(1);
  const toggle = consoleBar(page).getByRole('button', { name: /^Console/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(consoleBar(page).getByRole('link', { name, exact: true })).toHaveCount(0);

  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const link = consoleBar(page).getByRole('link', { name, exact: true });
  await expect(link).toBeVisible();
  await link.tap();
}

test.describe('on a phone', () => {
  test('the header search icon opens the catalogue, and its search finds a product', async ({ page }) => {
    await page.goto('/');
    await settled(page);
    await expectPixel5(page);

    // The wide layout's field is in the page but not shown; the icon is.
    await expect(page.locator('header #header-search')).toBeHidden();
    const icon = page.locator('header').getByRole('link', { name: 'Search products', exact: true });
    await expect(icon).toBeVisible();

    await icon.tap();
    await expect(page).toHaveURL(/\/products$/);
    await settled(page);

    // The catalogue's own field does the searching; results follow the typing.
    const field = page.locator('#main-content #catalog-search');
    await expect(field).toBeVisible();
    await field.tap();
    // The page's own search request for the finished word.
    const searched = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.pathname === '/api/v1/catalog/search' && url.searchParams.get('q') === 'Drill';
    });
    await field.fill('Drill');
    await expect(page).toHaveURL(/\/products\?q=Drill$/);
    const answer = await searched;
    expect(answer.status()).toBe(200);
    await settled(page);

    // What the server found for that word is what the page lists.
    const found = (await answer.json()).data;
    expect(found.length, 'the seeded catalogue has nothing matching "Drill"').toBeGreaterThan(0);
    const listed = page.locator('#main-content a[href^="/products/"]');
    for (const product of found) {
      await expect(listed.filter({ hasText: product.name }).first()).toBeVisible();
    }
    // And something that does not match is gone.
    await expect(page.locator('#main-content').getByText('GuardPro Safety Helmet')).toHaveCount(0);

    expect(await sideways(page), 'the search results scroll sideways').toBeLessThanOrEqual(1);
    page.expectClean();
  });

  test('an administrator reaches Categories from the compact Console menu', async ({ page, signIn, request }) => {
    await signIn('admin');
    await page.goto('/admin/dashboard');
    await settled(page);
    await expectPixel5(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Platform console' })).toBeVisible();

    const listed = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/admin/categories' && r.request().method() === 'GET',
    );
    await openConsoleSection(page, 'Categories');

    await expect(page).toHaveURL(/\/admin\/categories$/);
    expect((await listed).status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Categories' })).toBeVisible();
    // The bar now names where the administrator is, and has closed.
    await expect(consoleBar(page).getByRole('button', { name: /^Console/ })).toContainText('Categories');
    await expect(consoleBar(page).getByRole('button', { name: /^Console/ })).toHaveAttribute('aria-expanded', 'false');

    // Every category the server has, as 34-admin-categories checks on a wide screen.
    const response = await request.get(`${API}/admin/categories`, bearer(await tokenFor(request, 'admin')));
    expect(response.status()).toBe(200);
    const onServer = (await response.json()).data.categories;
    expect(onServer.length).toBeGreaterThan(0);
    const rows = page.getByRole('list', { name: 'Categories' }).getByRole('listitem');
    await expect(rows).toHaveCount(onServer.length);
    for (const category of onServer.slice(0, 5)) {
      await expect(rows.filter({ hasText: category.name }).first()).toBeVisible();
    }

    expect(await sideways(page), 'the category screen scrolls sideways').toBeLessThanOrEqual(1);
    page.expectClean();
  });

  test('an administrator reaches Payments from the compact Console menu', async ({ page, signIn }) => {
    await signIn('admin');
    await page.goto('/admin/dashboard');
    await settled(page);
    await expectPixel5(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Platform console' })).toBeVisible();

    const listed = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/admin/payments' && r.request().method() === 'GET',
    );
    await openConsoleSection(page, 'Payments');

    await expect(page).toHaveURL(/\/admin\/payments$/);
    const answer = await listed;
    expect(answer.status()).toBe(200);
    expect(Array.isArray((await answer.json()).data), 'the payments answer is not a list').toBe(true);
    await expect(page.getByRole('heading', { level: 1, name: 'Payments' })).toBeVisible();
    await expect(page.getByLabel('Status')).toBeVisible();
    await expect(consoleBar(page).getByRole('button', { name: /^Console/ })).toContainText('Payments');
    await expect(consoleBar(page).getByRole('button', { name: /^Console/ })).toHaveAttribute('aria-expanded', 'false');

    expect(await sideways(page), 'the payments screen scrolls sideways').toBeLessThanOrEqual(1);
    page.expectClean();
  });
});
