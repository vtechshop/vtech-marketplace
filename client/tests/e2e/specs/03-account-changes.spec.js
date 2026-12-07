import { test, expect, settled, PASSWORD } from '../fixtures.mjs';

/**
 * What happens in the browser the moment an account CHANGES.
 *
 * The role specs open every route as an account that already is what it is.
 * These cover the transitions between — a customer becoming a seller, a customer
 * joining the affiliate programme — where the server grants a role and the page
 * the person is still looking at has to catch up. Both used to answer "Access
 * denied" to the person who had just been granted access, until they reloaded.
 */

/** A brand-new customer, signed in through the real registration form. */
async function registerCustomer(page, tag) {
  const email = `e2e.${tag}.${Date.now().toString(36)}@example.test`;
  await page.goto('/register');
  await expect(page.getByLabel(/first name/i), 'the registration form never rendered').toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel(/first name/i).fill('Change');
  await page.getByLabel(/last name/i).fill('Tester');
  await page.getByLabel(/^email/i).fill(email);
  await page.getByLabel(/^password/i).fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /create account/i }).click();
  await expect(page).not.toHaveURL(/\/register/, { timeout: 20_000 });
  return email;
}

/**
 * Selling and the affiliate programme are workspaces, not shopping, so the
 * header keeps them behind its "Workspaces" menu. The links, and their gates,
 * are unchanged; this opens the menu they are in.
 */
async function openWorkspaces(page) {
  const button = page.locator('header').getByRole('button', { name: /^workspaces/i });
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

/** In-app navigation, as a link click would do it — no reload, so no fresh session. */
async function navigateInApp(page, path) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await settled(page);
}

/**
 * The page's own re-read of the signed-in user after a role-granting registration.
 *
 * Registering answers 201 BEFORE the page has re-read who is signed in, so a test
 * that navigates on the 201 races that re-read and can land on /forbidden in a
 * way no person can — the form stays busy until the re-read finishes. Waiting for
 * it keys the test on the same moment the form does. Call it BEFORE the click,
 * so the listener is in place when the response arrives.
 *
 * Tolerant on purpose: with the fix reverted there is no re-read at all, and the
 * test should then fail on the /forbidden assertion that names the defect, not on
 * a timeout here.
 */
async function waitForUserReread(page) {
  const response = await page
    .waitForResponse(
      (r) => /\/api\/v1\/users\/me$/.test(new URL(r.url()).pathname) && r.status() === 200,
      { timeout: 15_000 },
    )
    .catch(() => null);
  if (response) await settled(page);
  return response;
}

test.describe('an account that changes mid-session', () => {
  test('a new seller can open the seller workspace without reloading', async ({ page }) => {
    await registerCustomer(page, 'seller');

    await openWorkspaces(page);
    await page.getByRole('navigation').getByRole('link', { name: /^sell$/i }).click();
    const businessName = page.getByLabel(/business name/i);
    await expect(businessName, 'the Become-a-seller form never rendered').toBeVisible({ timeout: 20_000 });

    /**
     * Only the business name. The contact fields are optional on the form, and
     * leaving them blank used to be refused with "Enter a valid business email"
     * for an email nobody typed.
     */
    await businessName.fill(`Change Tester Traders ${Date.now().toString(36)}`);
    const reread = waitForUserReread(page);
    const [registered] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/vendor/register'), { timeout: 30_000 }),
      page.getByRole('button', { name: /create seller account/i }).click(),
    ]);
    expect(registered.status(), 'seller registration with the optional fields left blank').toBe(201);
    await reread;

    await navigateInApp(page, '/vendor/products');
    await expect(page, 'the new seller was sent to /forbidden').not.toHaveURL(/\/forbidden/);
    await expect(page).toHaveURL(/\/vendor\/products/);
  });

  test('a new affiliate can open their commissions without reloading', async ({ page }) => {
    await registerCustomer(page, 'affiliate');

    // The programme is closed to new members (`config/features.js`), so the
    // header no longer links to it; the page itself still opens.
    await navigateInApp(page, '/affiliate');
    const join = page.locator('form').filter({ has: page.locator('button[type="submit"]') }).last();
    await expect(join.locator('input').first(), 'the join form never rendered').toBeVisible({
      timeout: 20_000,
    });
    await join.locator('input').first().fill(`Change Tester ${Date.now().toString(36)}`);

    const reread = waitForUserReread(page);
    const [joined] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/affiliate/register'), { timeout: 30_000 }),
      join.locator('button[type="submit"]').click(),
    ]);
    expect(joined.status()).toBe(201);
    await reread;

    await navigateInApp(page, '/affiliate/commissions');
    await expect(page, 'the new affiliate was sent to /forbidden').not.toHaveURL(/\/forbidden/);
    await expect(page).toHaveURL(/\/affiliate\/commissions/);
  });

  /**
   * The bell picks its inbox from the URL, so on /vendor it is the SELLER inbox.
   * An account with no seller identity has none, and asking earns a 403 every
   * page view. The component hides itself there — it must also not ask.
   */
  test('a customer on the Become-a-seller page asks for no seller notifications', async ({ page }) => {
    await registerCustomer(page, 'bell');

    const asked = [];
    page.on('request', (request) => {
      if (/\/api\/v1\/vendor\/notifications/.test(request.url())) asked.push(request.url());
    });

    await openWorkspaces(page);
    await page.getByRole('navigation').getByRole('link', { name: /^sell$/i }).click();
    await expect(page.getByLabel(/business name/i)).toBeVisible({ timeout: 20_000 });
    await settled(page);

    expect(asked, `seller-inbox requests from an account with no seller identity:\n${asked.join('\n')}`).toEqual([]);
    page.expectClean();
  });
});
