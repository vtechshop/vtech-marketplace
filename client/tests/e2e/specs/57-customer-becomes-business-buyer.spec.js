import { test, expect, settled, PASSWORD, stockedRetailProduct, productCard } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A CUSTOMER BECOMES A BUSINESS BUYER, ON THE ACCOUNT THEY ALREADY HAVE
 * ==========================================================================
 *
 * A customer could look at the wholesale catalogue and was told, wherever they
 * tried to act, that they "need a business buyer account" — and that was all.
 * The only way to get one was to register a second time under another email
 * address. Each of those notices now carries the action: "Become a business
 * buyer", which adds the role to the account they are signed in to.
 *
 * So this takes a brand-new customer to a wholesale product, has them press
 * that button, and follows them straight into the thing they could not do a
 * moment earlier — sending a request for a quote — without a reload and without
 * signing in again.
 *
 * THE BROWSER DOES THE UPGRADE. Nothing here calls the endpoint itself or
 * touches what the browser has stored; the role exists because a person pressed
 * the button, and what the page then offers is what the server said the account
 * may do.
 *
 * A NEW ACCOUNT EVERY TIME, registered through the real form, as
 * 03-account-changes does: the upgrade is permanent, and doing it to the seeded
 * customer would change what every later spec finds.
 */

const PRODUCT = 'GuardPro Safety Helmet';
const REGISTER_PATH = '/api/v1/customer/b2b/register';

/** A brand-new customer, signed in through the real registration form. */
async function registerCustomer(page, tag) {
  const email = `e2e.${tag}.${Date.now().toString(36)}@example.test`;
  await page.goto('/register');
  await expect(page.getByLabel(/first name/i), 'the registration form never rendered').toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel(/first name/i).fill('Wholesale');
  await page.getByLabel(/last name/i).fill('Newcomer');
  await page.getByLabel(/^email/i).fill(email);
  await page.getByLabel(/^password/i).fill(PASSWORD);
  await page.locator('input[name="confirmPassword"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /create account/i }).click();
  await expect(page).not.toHaveURL(/\/register/, { timeout: 20_000 });
  return email;
}

const main = (page) => page.locator('#main-content');
const becomeBuyer = (page) => main(page).getByRole('button', { name: 'Become a business buyer', exact: true });
const requestQuote = (page) => main(page).getByRole('link', { name: /request a quote/i });

/** The wholesale product page, reached through the catalogue as a shopper reaches it. */
async function openWholesaleProduct(page) {
  await page.goto('/b2b/products?q=GuardPro');
  await settled(page);
  await main(page).getByRole('link', { name: new RegExp(PRODUCT, 'i') }).first().click();
  await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
  await expect(main(page).getByRole('heading', { level: 1, name: PRODUCT })).toBeVisible({ timeout: 20_000 });
  await settled(page);
}

test.describe('a customer becomes a business buyer', () => {
  test('from a wholesale product: one button, the same session, and a request for a quote sent', async ({ page, request: apiRequest }) => {
    test.setTimeout(150_000);
    const email = await registerCustomer(page, 'buyer');

    // Everything this page sends to the upgrade endpoint, exactly as sent.
    const upgrades = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname === REGISTER_PATH) {
        upgrades.push({ method: request.method(), query: url.search, body: request.postData() });
      }
    });

    // BEFORE: a customer. The workspace says what is missing — and now how to get it.
    await page.goto('/b2b?tab=rfqs');
    await settled(page);
    await expect(main(page).getByText('You need a business buyer account')).toBeVisible();
    await expect(becomeBuyer(page)).toBeVisible();

    // The product: readable, and not yet theirs to ask a price for.
    await openWholesaleProduct(page);
    const productUrl = page.url();
    await expect(main(page).getByText(/^minimum order$/i)).toBeVisible();
    await expect(requestQuote(page)).toHaveCount(0);
    await expect(main(page).getByText(/requesting a quote needs a\s+business buyer account/i)).toBeVisible();
    await expect(becomeBuyer(page)).toBeEnabled();
    expect(upgrades, 'the upgrade was requested before anybody asked for it').toEqual([]);

    // A mark on THIS document. If it is still here afterwards, the page did not
    // reload — whatever changes, changed in place.
    await page.evaluate(() => {
      window.__sameDocument = true;
    });

    // BECOME A BUSINESS BUYER.
    const answered = page.waitForResponse(
      (r) => new URL(r.url()).pathname === REGISTER_PATH && r.request().method() === 'POST',
    );
    const reread = page.waitForResponse(
      (r) => /\/api\/v1\/(users|auth)\/me$/.test(new URL(r.url()).pathname) && r.status() === 200,
    );
    await becomeBuyer(page).click();
    const answer = await answered;
    expect(answer.status(), await answer.text()).toBe(200);
    const upgraded = (await answer.json()).data;
    expect(upgraded.changed).toBe(true);
    expect(upgraded.user.email).toBe(email);
    // Added to what they had: still a customer, now also a business buyer.
    expect(upgraded.user.roles).toEqual(['CUSTOMER', 'B2B_BUYER']);
    // And the page asked the server who it is now, rather than deciding for itself.
    expect((await (await reread).json()).data.user.roles).toEqual(['CUSTOMER', 'B2B_BUYER']);

    // Exactly one request, to exactly that address, naming nobody and nothing.
    expect(upgrades).toEqual([{ method: 'POST', query: '', body: null }]);

    // AFTER, IN PLACE: the notice has gone and the real action is there.
    await expect(requestQuote(page)).toBeVisible();
    await expect(becomeBuyer(page)).toHaveCount(0);
    await expect(main(page).getByText(/needs a\s+business buyer account/i)).toHaveCount(0);
    expect(page.url()).toBe(productUrl);
    expect(await page.evaluate(() => window.__sameDocument), 'the page reloaded to pick up the role').toBe(true);

    // AND THE THING THAT WAS BLOCKED NOW WORKS: a request for a quote, sent.
    await requestQuote(page).first().click();
    await expect(page).toHaveURL(/\/b2b\/rfqs\/new\?productId=[0-9a-f]{24}/);
    await expect(main(page).getByText(/selected product/i)).toBeVisible({ timeout: 20_000 });
    await page.getByLabel(/^quantity/i).fill('120');
    // Delivery city, state (from the list) and PIN code are required.
    await page.getByLabel(/^delivery city/i).fill('Chennai');
    await page.getByLabel(/^state/i).selectOption('Tamil Nadu');
    await page.getByLabel(/^pin code/i).fill('600001');
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) => /\/api\/v1\/customer\/b2b\/rfqs$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
      ),
      main(page).getByRole('button', { name: /send request/i }).click(),
    ]);
    expect(created.status(), 'the server refused the request for a quote').toBe(201);
    const { rfq } = (await created.json()).data;
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/${rfq.id}$`), { timeout: 20_000 });
    await settled(page);
    await expect(main(page)).toContainText(rfq.rfqNumber);
    // Still the document the upgrade happened in: no reload, no second sign-in.
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);

    // The workspace that answered "you need a business buyer account" is theirs.
    await page.goto('/b2b?tab=rfqs');
    await settled(page);
    await expect(main(page).getByText('You need a business buyer account')).toHaveCount(0);
    await expect(main(page)).toContainText(rfq.rfqNumber);
    await expect(becomeBuyer(page)).toHaveCount(0);
    // And the wholesale home no longer offers what they already have.
    await page.goto('/b2b');
    await settled(page);
    await expect(becomeBuyer(page)).toHaveCount(0);

    // THEY ARE STILL A CUSTOMER. The retail side is exactly where it was.
    await page.goto('/orders');
    await settled(page);
    await expect(page).toHaveURL(/\/orders$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();
    await page.goto('/account/profile');
    await settled(page);
    await expect(page).toHaveURL(/\/account\/profile$/);
    await expect(main(page)).toContainText(email);
    // A product that can be bought, whatever earlier specs bought before this one.
    const retail = await stockedRetailProduct(apiRequest, { quantity: 5 });
    await page.goto('/products');
    await settled(page);
    await productCard(page, retail).click();
    await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
    await settled(page);
    await main(page).getByRole('button', { name: /^add to cart$/i }).click();
    await expect(main(page).getByText(/added to your cart/i)).toBeVisible();

    // Nothing else was ever sent to the upgrade endpoint.
    expect(upgrades).toHaveLength(1);
    page.expectClean();
  });

  test('when the server refuses, nothing is pretended: the error is shown and the account is as it was', async ({ page }) => {
    test.setTimeout(120_000);
    await registerCustomer(page, 'refused');
    await openWholesaleProduct(page);
    await expect(becomeBuyer(page)).toBeEnabled();

    // The server's answer for this one request is a failure. Only this address,
    // only while this is in place — the application is not changed.
    let refusals = 0;
    await page.route(`**${REGISTER_PATH}`, async (route) => {
      refusals += 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, message: 'Business buyer access could not be added right now.' }),
      });
    });

    await becomeBuyer(page).click();

    // The failure, in the server's own words — and no business buyer features.
    await expect(main(page).getByText('Could not add business buyer access')).toBeVisible();
    await expect(main(page).getByText('Business buyer access could not be added right now.')).toBeVisible();
    await expect(requestQuote(page)).toHaveCount(0);
    await expect(becomeBuyer(page)).toBeEnabled();
    expect(refusals).toBe(1);

    // The account really is unchanged: the workspace still says what is missing.
    await page.unroute(`**${REGISTER_PATH}`);
    await page.goto('/b2b?tab=rfqs');
    await settled(page);
    await expect(main(page).getByText('You need a business buyer account')).toBeVisible();
    await expect(becomeBuyer(page)).toBeVisible();

    // And it can simply be tried again — this time the real server answers.
    const answered = page.waitForResponse(
      (r) => new URL(r.url()).pathname === REGISTER_PATH && r.request().method() === 'POST',
    );
    await becomeBuyer(page).click();
    expect((await answered).status()).toBe(200);
    await expect(main(page).getByText('You need a business buyer account')).toHaveCount(0);
    await expect(becomeBuyer(page)).toHaveCount(0);
    await expect(main(page).getByRole('link', { name: 'Requests', exact: true }).first()).toBeVisible();

    // The only thing that failed is the one failure this test arranged.
    expect(page.consoleErrors).toEqual([]);
    expect(page.networkFailures).toHaveLength(1);
    expect(page.networkFailures[0]).toMatch(new RegExp(`^POST \\S+${REGISTER_PATH} — HTTP 500$`));
  });
});
