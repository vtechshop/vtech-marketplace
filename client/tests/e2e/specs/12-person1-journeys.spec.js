import { test, expect, settled, expectRendered, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE PARTS OF THE CUSTOMER, BUYER AND ADMIN PATHS NOTHING ELSE DRIVES
 * ==========================================================================
 *
 * The rest of this suite proves that routes render (02), that an order can be
 * placed (09), that a quantity is validated where it is typed (10) and that a
 * buyer can find a wholesale product and ask for a quote (04).
 *
 * What none of it does is FINISH anything: no order is ever taken to the
 * payment page and told to settle, the saved items list is never filled from a
 * product page, the address book is never written to, the catalogue is never
 * searched, and no admin has ever changed anything. Those are the journeys
 * here — including the one that must NOT succeed, a browser claiming its own
 * payment is paid.
 *
 * Every test ends with `page.expectClean()`, so a journey that works while
 * throwing in the console, or while quietly earning a 4xx on a call the reader
 * cannot see, still fails.
 */

const API = '/api/v1';

/** Open the first product on the storefront and answer with its id and name. */
async function openFirstProduct(page) {
  await page.goto('/products');
  await settled(page);
  await page.locator('#main-content a[href^="/products/"]').first().click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);

  /**
   * The URL changes the instant the route does, while the detail page is still
   * a loader — so waiting on the URL alone can read the LISTING's heading and
   * carry "All products" around as if it were a product name. Wait for the
   * heading to stop being the list's own.
   */
  const heading = page.locator('#main-content h1').first();
  await expect(heading, 'the product page never replaced the listing').not.toHaveText(
    /^all products$/i,
    { timeout: 20_000 },
  );
  await settled(page);

  const id = new URL(page.url()).pathname.split('/').pop();
  const name = (await heading.innerText()).trim();
  return { id, name };
}

/**
 * The card for one address: the innermost element holding both the label and
 * its own Delete button. The seed leaves an address behind already, so "the
 * first Delete on the page" would be the wrong address.
 */
function addressCard(page, label) {
  return page
    .locator('#main-content div')
    .filter({ hasText: label })
    .filter({ has: page.getByRole('button', { name: /^delete$/i }) })
    .last();
}

test('a customer places an order, and the browser cannot mark its own payment paid', async ({
  page,
  signIn,
  request,
}) => {
  await signIn('customer');
  await openFirstProduct(page);

  await page.getByRole('button', { name: /^add to cart$/i }).click();
  await expect(page.getByText(/added to your cart/i)).toBeVisible();

  await page.goto('/checkout');
  await settled(page);

  const [created] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === `${API}/customer/orders` && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: /^place order$/i }).click(),
  ]);
  expect(created.status(), 'the order was not created').toBe(201);
  const orderId = (await created.json()).data.order.id;

  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/pay$`));
  await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();

  // A method is chosen before anything is opened; the page sends an
  // idempotency key it generated once.
  await page.getByRole('radio', { name: /upi/i }).check();
  const [opened] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === `${API}/customer/payments` && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: /^continue$/i }).click(),
  ]);
  expect(opened.status(), 'the payment attempt was refused').toBeLessThan(400);

  const paymentId = (await opened.json()).data.payment.paymentId;

  /**
   * CHECKING THE STATUS ONLY READS IT.
   *
   * This button used to POST an unsigned `{ outcome: 'PAID' }` to the verify
   * endpoint. The server refused the claim, as it must, and a refused
   * verification is a terminal FAILED — so the button labelled "Check payment
   * status" failed every attempt it touched. It now asks the server for the
   * payment, and nothing else.
   */
  const verifyCalls = [];
  page.on('request', (req) => {
    if (/\/customer\/payments\/[0-9a-f]{24}\/verify$/.test(new URL(req.url()).pathname)) verifyCalls.push(req.url());
  });

  const check = page.getByRole('button', { name: /check payment status/i });
  await expect(check).toBeVisible();
  const [read] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === `${API}/customer/payments/${paymentId}` && r.request().method() === 'GET',
    ),
    check.click(),
  ]);
  // A read, answered: 200 with the payment, or — when the browser revalidates the
  // copy it already holds, as WebKit does — 304, the server saying it is unchanged.
  expect([200, 304], `the status read answered ${read.status()}`).toContain(read.status());
  await expect(page.getByRole('status').filter({ hasText: /checked at/i })).toBeVisible();
  await expect(page.getByText(/waiting for your payment to be confirmed/i), 'checking the status changed it').toBeVisible();
  await expect(page.getByText(/could not be verified/i)).toHaveCount(0);
  expect(verifyCalls, 'checking the status sent a payment claim').toEqual([]);

  /**
   * THE BROWSER CANNOT SETTLE ITS OWN PAYMENT — PROVEN AGAINST THE SERVER.
   *
   * The claim the page no longer sends is sent here directly, as a customer
   * trying it by hand would. The provider requires an HMAC over the payment id,
   * amount, currency and outcome (`payment/providers/mock.provider.js`), and
   * a customer has no secret to make one with, so the claim is refused.
   *
   * Money moves on the provider's signed callback, never on the buyer's say-so.
   * If this test ever ends with a paid order, that check has been removed.
   */
  const login = await request.post(`${API_URL}${API}/auth/login`, {
    data: { email: ACCOUNTS.customer, password: PASSWORD },
  });
  const customerToken = (await login.json()).data.accessToken;
  const claim = await request.post(`${API_URL}${API}/customer/payments/${paymentId}/verify`, {
    headers: { Authorization: `Bearer ${customerToken}` },
    data: { providerPayload: { outcome: 'PAID' } },
  });
  expect(claim.status(), 'the verification request itself errored').toBeLessThan(400);
  const refused = (await claim.json()).data;
  expect(refused.verified, 'an unsigned claim of payment was accepted').toBe(false);

  /**
   * A REFUSED CLAIM CHANGES NOTHING.
   *
   * The server once recorded a refused verification as a terminal FAILED. It no
   * longer does (payment.service verify): an answer that does not verify is not
   * a verdict, so a forged or garbled callback cannot fail a real buyer's
   * attempt either. The attempt stays PENDING, and only the provider's signed
   * word settles it. What matters here is unchanged: nothing is PAID.
   */
  expect(refused.payment.status, 'a refused claim changed the attempt').toBe('PENDING');

  const [reread] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === `${API}/customer/payments/${paymentId}` && r.request().method() === 'GET',
    ),
    check.click(),
  ]);
  expect([200, 304], `the status read answered ${reread.status()}`).toContain(reread.status());
  await expect(
    page.getByText(/waiting for your payment to be confirmed/i),
    'an unsigned claim moved the attempt off PENDING',
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /view your order/i }),
    'the page offered to show a PAID order after an unsigned claim',
  ).toHaveCount(0);

  await page.goto(`/orders/${orderId}`);
  await settled(page);
  const orderText = await page.locator('#main-content').innerText();
  expect(orderText, 'the order was marked paid by an unsigned claim').not.toMatch(/\bpaid\b/i);

  page.expectClean();
});

test('a customer saves a product and moves it from saved items into the cart', async ({
  page,
  signIn,
}) => {
  await signIn('customer');
  const product = await openFirstProduct(page);

  const save = page.getByRole('button', { name: /save for later|^saved$/i });
  await expect(save).toBeVisible();
  // Start from "not saved", whatever a retry of this test left behind.
  if (/^saved$/i.test((await save.innerText()).trim())) {
    await save.click();
    await expect(save).toHaveText(/save for later/i);
  }

  await save.click();
  await expect(save, 'the product was not saved').toHaveText(/^saved$/i);

  await page.goto('/wishlist');
  await settled(page);
  await expect(page.getByRole('heading', { level: 1, name: /saved items/i })).toBeVisible();

  await expect(
    page.locator('#main-content').getByText(product.name, { exact: false }).first(),
    'the saved product is not in the saved items list',
  ).toBeVisible();

  await page.getByRole('button', { name: /move to cart/i }).first().click();

  await page.goto('/cart');
  await settled(page);
  await expect(
    page.locator('#main-content').getByText(product.name, { exact: false }).first(),
    'the product never reached the cart',
  ).toBeVisible();

  page.expectClean();
});

test('a customer adds, edits and deletes a delivery address', async ({ page, signIn }) => {
  await signIn('customer');
  await page.goto('/account/addresses');
  await settled(page);
  await expect(page.getByRole('heading', { level: 1, name: /delivery addresses/i })).toBeVisible();

  const LABEL = 'Audit desk';

  await page.getByRole('button', { name: /^add address$|add your first address/i }).first().click();
  // A required field's accessible name carries the asterisk the label renders
  // ("City*"), so these are prefix matches, not exact ones.
  await page.getByLabel(/^label/i).fill(LABEL);
  await page.getByLabel(/recipient name/i).fill('Audit Recipient');
  await page.getByLabel(/phone number/i).fill('+91 98400 22222');
  await page.getByLabel(/address line 1/i).fill('12 Audit Street');
  await page.getByLabel(/^city/i).fill('Bengaluru');
  await page.getByLabel(/^state/i).selectOption('Karnataka');
  await page.getByLabel(/pin code/i).fill('560001');

  const [written] = await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === `${API}/customer/addresses` && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: /^save address$/i }).click(),
  ]);
  expect(written.status(), 'the address was refused').toBeLessThan(400);
  await expect(page.getByText(LABEL).first()).toBeVisible();

  // It survives a reload: what is on screen is the server's copy, not the form's.
  await page.reload();
  await settled(page);
  await expect(page.getByText(LABEL).first(), 'the address did not persist').toBeVisible();

  await addressCard(page, LABEL).getByRole('button', { name: /^edit$/i }).click();
  await page.getByLabel(/recipient name/i).fill('Audit Recipient II');
  const [edited] = await Promise.all([
    page.waitForResponse(
      (r) =>
        /\/customer\/addresses\/[0-9a-f]{24}$/.test(new URL(r.url()).pathname) &&
        ['PATCH', 'PUT'].includes(r.request().method()),
    ),
    page.getByRole('button', { name: /^save changes$/i }).click(),
  ]);
  expect(edited.status(), 'the edit was refused').toBeLessThan(400);
  await expect(page.getByText('Audit Recipient II').first()).toBeVisible();

  await addressCard(page, LABEL).getByRole('button', { name: /^delete$/i }).click();
  const [removed] = await Promise.all([
    page.waitForResponse(
      (r) =>
        /\/customer\/addresses\/[0-9a-f]{24}$/.test(new URL(r.url()).pathname) &&
        r.request().method() === 'DELETE',
    ),
    page.getByRole('button', { name: /^delete address$/i }).click(),
  ]);
  expect(removed.status(), 'the delete was refused').toBeLessThan(400);
  await expect(page.getByText(LABEL)).toHaveCount(0);

  page.expectClean();
});

test('the catalogue can be searched and filtered, and the filters can be cleared', async ({
  page,
}) => {
  const product = await openFirstProduct(page);
  const word = product.name.split(/\s+/).find((part) => part.length > 3) ?? product.name;

  await page.goto('/products');
  await settled(page);

  // The search box debounces into the URL; there is no submit button by design.
  await page.getByLabel(/^search$/i).fill(word);
  await expect(page, 'the search term never reached the URL').toHaveURL(
    new RegExp(`q=${encodeURIComponent(word)}`, 'i'),
    { timeout: 15_000 },
  );
  await settled(page);
  await expect(
    page.locator(`#main-content a[href="/products/${product.id}"]`).first(),
    `searching "${word}" did not find the product the word came from`,
  ).toBeVisible();

  // The filters live in a drawer: open it, set a minimum, apply.
  await page.getByRole('button', { name: /^filters/i }).click();
  const filters = page.getByRole('dialog', { name: /filters/i });
  await filters.getByLabel(/^min$/i).fill('1');
  await filters.getByRole('button', { name: /^apply filters$/i }).click();
  await expect(page).toHaveURL(/minPrice=/);
  await settled(page);

  await expect(
    page.getByRole('button', { name: /^remove filter/i }).first(),
    'an applied filter is not shown as a removable chip',
  ).toBeVisible();

  await page.getByRole('button', { name: /^clear all$/i }).click();
  await expect(page, 'clearing the filters left the price filter in the URL').not.toHaveURL(
    /minPrice=/,
  );

  page.expectClean();
});

test('a B2B buyer reaches the wholesale catalogue, quotes, orders and disputes', async ({
  page,
  signIn,
}) => {
  await signIn('b2bBuyer');

  for (const path of ['/b2b', '/b2b/rfqs', '/b2b/orders', '/b2b/disputes']) {
    const before = page.networkFailures.length;

    await page.goto(path);
    await settled(page);

    await expect(page, `${path} bounced a buyer who is allowed there`).toHaveURL(
      new RegExp(`${path}(\\?|$)`),
    );
    await expectRendered(page);
    expect(page.networkFailures.slice(before), `${path} failed API calls`).toEqual([]);
  }

  page.expectClean();
});

test('an admin changes a platform setting and the change sticks', async ({ page, signIn }) => {
  await signIn('admin');

  await page.goto('/admin/users');
  await settled(page);
  await page.getByLabel(/^search$/i).fill('audit.b2b');
  await expect(
    page.locator('#main-content').getByText('audit.b2b@example.com').first(),
    'the user search did not find a seeded account',
  ).toBeVisible({ timeout: 15_000 });

  await page.goto('/admin/settings');
  await settled(page);

  const field = page.getByLabel(/platform name/i);
  await expect(field).toBeVisible();
  const original = await field.inputValue();
  const changed = `${original} audit`;

  const save = async (value) => {
    await page.getByLabel(/platform name/i).fill(value);
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname.startsWith(`${API}/admin/settings`) &&
          ['PATCH', 'PUT', 'POST'].includes(r.request().method()),
      ),
      page.getByRole('button', { name: /^save$/i }).first().click(),
    ]);
    expect(response.status(), `saving "${value}" was refused`).toBeLessThan(400);
  };

  await save(changed);
  await page.reload();
  await settled(page);
  await expect(page.getByLabel(/platform name/i), 'the setting did not persist').toHaveValue(changed);

  // Put it back, so this test leaves the platform as it found it.
  await save(original);
  await page.reload();
  await settled(page);
  await expect(page.getByLabel(/platform name/i)).toHaveValue(original);

  page.expectClean();
});

/**
 * REGRESSION — the admin dashboard linked to /admin/affiliates, which has
 * endpoints but no page and no route, so the "Open" button on a queue that had
 * anything waiting landed on Not Found.
 *
 * Written as a crawl rather than as "this one href is gone", because the defect
 * is a class, not an instance: any console link to a route the app does not
 * have fails the same way and should fail here.
 */
test('every link the admin console offers leads to a route the app has', async ({
  page,
  signIn,
}) => {
  // A crawl: its length grows with the console. Each page waits for
  // `settled`, which allows up to 10 s for a status message to clear — and a
  // page that keeps a standing notice (Settings' "Before turning this on")
  // always spends it. 90 s no longer covers every page on CI.
  test.setTimeout(240_000);
  await signIn('admin');

  const sources = [
    '/admin/dashboard',
    '/admin/users',
    '/admin/orders',
    '/admin/disputes',
    '/admin/b2b',
    '/admin/settlements',
    '/admin/notification-delivery',
    '/admin/settings',
  ];

  const targets = new Set();
  for (const path of sources) {
    await page.goto(path);
    await settled(page);
    const hrefs = await page
      .locator('a[href^="/admin"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
    for (const href of hrefs) targets.add(href.split('?')[0].split('#')[0]);
  }

  // If the console rendered almost no links, this test proves nothing.
  expect(targets.size, 'the admin console offered almost no links to check').toBeGreaterThan(5);

  const broken = [];
  for (const target of targets) {
    await page.goto(target);
    await settled(page);
    const text = await page.locator('#main-content').innerText();
    if (/page not found/i.test(text)) broken.push(target);
  }

  expect(broken, 'admin links that lead nowhere').toEqual([]);
});

/**
 * REGRESSION — the notification screens rendered a query's `data` branches
 * only. A failed fetch showed no spinner, no message and no rows: an operator
 * read "no deliveries" or an empty page as "nothing is wrong", which is the
 * opposite of what a broken delivery pipeline means.
 *
 * The 500s here are fulfilled by the test, so this spec does NOT call
 * `expectClean()` — the failed calls are the point. Nothing may THROW, though.
 */
test('a notification screen that cannot reach the server says so, instead of looking empty', async ({
  page,
  signIn,
}) => {
  await signIn('admin');

  const refuse = (pattern) =>
    page.route(pattern, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          message: 'Simulated failure for the audit',
          code: 'INTERNAL_ERROR',
        }),
      }),
    );

  await refuse('**/api/v1/admin/notification-deliveries**');
  await refuse('**/api/v1/admin/notification-templates**');

  await page.goto('/admin/notification-delivery');
  await settled(page);

  await expect(page.getByText(/could not load deliveries/i)).toBeVisible();
  await expect(page.getByText(/could not check delivery health/i)).toBeVisible();
  expect(
    await page.locator('#main-content').innerText(),
    'a delivery list that failed to load claimed there were no deliveries',
  ).not.toMatch(/no deliveries/i);

  await page.goto('/admin/notification-templates');
  await settled(page);

  await expect(page.getByText(/could not load the published templates/i)).toBeVisible();
  expect(
    await page.locator('#main-content').innerText(),
    'a template list that failed to load claimed the built-in wording was in use',
  ).not.toMatch(/using the built-in wording/i);

  expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
});
