import { test, expect, settled, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  BECOMING A BUSINESS BUYER, ON A PHONE
 * ==========================================================================
 *
 * 57-customer-becomes-business-buyer follows the whole journey on a wide
 * screen. This holds that the new action fits a phone wherever it appears: on
 * the wholesale home's panel, on the workspace that is not yet theirs, and on a
 * wholesale product — reachable, inside the screen, and not making any of those
 * pages scroll sideways. Then it is pressed, by touch, and the workspace opens.
 *
 * A NEW CUSTOMER EVERY TIME. The upgrade is permanent, so it is never done to a
 * seeded account. The account is created over the registration API — signing up
 * through the form is 57's and 03-account-changes' business — and signed in
 * through the real form. The upgrade itself is a tap in the page.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS — see 44-mobile-storefront.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

const API = `${API_URL}/api/v1`;
const REGISTER_PATH = '/api/v1/customer/b2b/register';

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A control the person must press is fully inside the screen's width. */
async function expectInsideTheScreen(page, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${what} has no box`).not.toBeNull();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

/** A brand-new customer account, and that customer signed in through the real form. */
async function signInAsNewCustomer(page, request, tag) {
  const email = `e2e.${tag}.${Date.now().toString(36)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Phone', lastName: 'Newcomer', email, password: PASSWORD },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  expect((await registered.json()).data.user.roles).toEqual(['CUSTOMER']);

  await page.goto('/login');
  const emailField = page.getByLabel(/email/i);
  await expect(emailField, 'the login form never rendered').toBeVisible({ timeout: 30_000 });
  await emailField.fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).tap();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
  return email;
}

const main = (page) => page.locator('#main-content');
const becomeBuyer = (page) => main(page).getByRole('button', { name: 'Become a business buyer', exact: true });

test.describe('becoming a business buyer on a phone', () => {
  test('the action fits wherever it is offered, and a tap opens the workspace', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signInAsNewCustomer(page, request, `phone-${test.info().project.name}`);

    // THE WHOLESALE HOME: the browse-only prompt under the banners, with the way to change that.
    await page.goto('/b2b');
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Wholesale home' })).toBeAttached();
    await expectInsideTheScreen(page, becomeBuyer(page), 'Become a business buyer, on the wholesale home');
    await expectInsideTheScreen(
      page,
      main(page).getByText(/adds wholesale buying to this account/i),
      'what the action says it does',
    );
    expect(await sideways(page), 'the wholesale home scrolls sideways').toBeLessThanOrEqual(1);

    // A WHOLESALE PRODUCT: the notice, and the action under it.
    await page.goto('/b2b/products?q=GuardPro');
    await settled(page);
    await main(page).getByRole('link', { name: /GuardPro Safety Helmet/i }).first().tap();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'GuardPro Safety Helmet' })).toBeVisible({
      timeout: 20_000,
    });
    await settled(page);
    await expectInsideTheScreen(page, becomeBuyer(page), 'Become a business buyer, on a product');
    await expect(main(page).getByRole('link', { name: /request a quote/i })).toHaveCount(0);
    expect(await sideways(page), 'the wholesale product page scrolls sideways').toBeLessThanOrEqual(1);

    // THE WORKSPACE THAT IS NOT YET THEIRS.
    await page.goto('/b2b?tab=rfqs');
    await settled(page);
    await expect(main(page).getByText('You need a business buyer account')).toBeVisible();
    await expectInsideTheScreen(page, becomeBuyer(page), 'Become a business buyer, on the workspace');
    expect(await sideways(page), 'the unavailable workspace scrolls sideways').toBeLessThanOrEqual(1);

    // TAP IT. One request, naming nobody; the workspace opens in place.
    const sent = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (url.pathname === REGISTER_PATH) sent.push({ method: r.method(), query: url.search, body: r.postData() });
    });
    const answered = page.waitForResponse(
      (r) => new URL(r.url()).pathname === REGISTER_PATH && r.request().method() === 'POST',
    );
    await becomeBuyer(page).tap();
    const answer = await answered;
    expect(answer.status(), await answer.text()).toBe(200);
    expect((await answer.json()).data.user.roles).toEqual(['CUSTOMER', 'B2B_BUYER']);
    expect(sent).toEqual([{ method: 'POST', query: '', body: null }]);

    await expect(main(page).getByText('You need a business buyer account')).toHaveCount(0);
    await expect(becomeBuyer(page)).toHaveCount(0);
    const requests = main(page).getByRole('link', { name: 'Requests', exact: true }).first();
    await expectInsideTheScreen(page, requests, 'the Requests tab of the workspace');
    expect(await sideways(page), 'the opened workspace scrolls sideways').toBeLessThanOrEqual(1);

    // The product now offers the real action, within reach.
    await page.goBack();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await settled(page);
    const ask = main(page).getByRole('link', { name: /request a quote/i }).filter({ visible: true }).first();
    await expectInsideTheScreen(page, ask, 'Request a quote');
    await expect(becomeBuyer(page)).toHaveCount(0);
    expect(await sideways(page), 'the product page scrolls sideways after the upgrade').toBeLessThanOrEqual(1);

    page.expectClean();
  });
});
