import { test, expect, PASSWORD, API_URL, settled, stockedRetailProduct } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ONE ACCOUNT'S DATA NEVER OUTLIVES ITS SESSION — IN THE BROWSER
 * ==========================================================================
 *
 * Two fresh customers per test, A and B, each with their own address; A also
 * has an order and an item in the cart. Every switch here happens WITHOUT a
 * page reload — the case a single-page app gets wrong, because whatever the
 * previous account loaded is still in memory.
 *
 * After A's session ends, a watcher in the page records any of A's details
 * (address, recipient name, order number) or any cart count (B's cart is empty)
 * that ever reaches the screen or the tab title. It must record nothing.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

/** A customer of our own, with a distinctive address, over the API. */
async function customer(request, label, run) {
  const email = `${label.toLowerCase()}-${run}@e2e-session.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: label, lastName: 'Tester', email, password: PASSWORD },
  });
  expect(registered.status(), await registered.text()).toBe(201);
  const { accessToken: token, user } = (await registered.json()).data;

  const street = `${run} ${label} Avenue`;
  // Still unique to this run, but in letters: a person's name takes no digits.
  const recipient = `${label} Recipient ${run.replace(/\d/g, (d) => 'abcdefghij'[d])}`;
  const address = await request.post(`${API}/customer/addresses`, {
    ...bearer(token),
    data: {
      label: 'Home', type: 'HOME', recipientName: recipient, recipientPhone: '+91 98765 43210',
      line1: street, city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
    },
  });
  expect(address.status(), await address.text()).toBe(201);

  return { email, token, id: user.id, name: `${label} Tester`, street, recipient, addressId: (await address.json()).data.address.id };
}

/** An order of A's, and one more item left in the cart (so the badge shows). */
async function withOrderAndCart(request, person, product) {
  const add = () => request.post(`${API}/customer/cart/items`, { ...bearer(person.token), data: { productId: product.id, quantity: 1 } });
  expect((await add()).status()).toBeLessThan(300);
  const placed = await request.post(`${API}/customer/orders`, { ...bearer(person.token), data: { shippingAddressId: person.addressId } });
  expect(placed.status(), await placed.text()).toBe(201);
  const { order } = (await placed.json()).data;
  expect((await add()).status()).toBeLessThan(300);
  return { ...person, orderId: order.id, orderNumber: order.orderNumber };
}

async function setUp(request, { orders = true } = {}) {
  const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const product = orders ? await stockedRetailProduct(request, { quantity: 2 }) : null;
  let a = await customer(request, 'Alpha', run);
  const b = await customer(request, 'Bravo', run);
  if (orders) a = await withOrderAndCart(request, a, product);
  return { a, b, product };
}

/** Sign in through the form already on screen — no reload, no cookie clearing. */
async function signInHere(page, email) {
  await expect(page).toHaveURL(/\/login/);
  const field = page.getByLabel(/email/i);
  await expect(field).toBeVisible({ timeout: 30_000 });
  await field.fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** Move inside the app the way a link does: no reload, the cache stays in memory. */
async function go(page, path) {
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await expect(page).toHaveURL(new RegExp(`${path.replace(/[/]/g, '\\/')}$`));
  await settled(page);
}

/**
 * From now on, record any of `markers` — or any cart count — that reaches the
 * page text or the tab title. Lives as long as the page is not reloaded.
 */
async function watchForLeaks(page, markers) {
  await page.evaluate((list) => {
    window.__leaks = [];
    const note = (what) => {
      if (!window.__leaks.includes(what)) window.__leaks.push(what);
    };
    const check = () => {
      const text = `${document.body?.innerText ?? ''} ${document.title}`;
      for (const marker of list) if (text.includes(marker)) note(marker);
      for (const button of document.querySelectorAll('button')) {
        if (/^\s*Cart\s*\(\s*\d+\s*\)\s*$/.test(button.textContent ?? '')) note('cart badge');
      }
    };
    new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true });
    check();
  }, markers);
}

const leaks = (page) => page.evaluate(() => window.__leaks);
const signOut = (page) => page.getByRole('button', { name: 'Sign out' }).click();

/** Failures this spec causes on purpose, removed before the page is checked clean. */
function forgive(page, patterns) {
  const before = page.networkFailures.length;
  page.networkFailures.splice(0, page.networkFailures.length, ...page.networkFailures.filter((line) => !patterns.some((p) => p.test(line))));
  return before - page.networkFailures.length;
}

test.describe('switching accounts in one tab', () => {
  test('after A signs out and B signs in, nothing of A is shown: cart badge, cart, addresses, orders, order page', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a, b, product } = await setUp(request);

    await page.goto('/login');
    await signInHere(page, a.email);

    // A's own data, loaded into this tab's memory.
    await go(page, '/account/addresses');
    await expect(page.getByText(a.street)).toBeVisible();
    await go(page, '/cart');
    await expect(page.locator('#main-content').getByText(product.name).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^Cart\s*\(\s*\d+\s*\)$/ })).toBeVisible();
    await go(page, '/orders');
    await expect(page.getByText(a.orderNumber).first()).toBeVisible();
    await go(page, `/orders/${a.orderId}`);
    await expect(page.getByRole('heading', { name: a.orderNumber })).toBeVisible();

    await signOut(page);
    await expect(page).toHaveURL(/\/login/);
    await watchForLeaks(page, [a.street, a.recipient, a.orderNumber]);

    await signInHere(page, b.email);
    await expect(page).toHaveURL(/\/dashboard/);

    await go(page, '/cart');
    await go(page, '/account/addresses');
    await expect(page.getByText(b.street)).toBeVisible();
    await go(page, '/orders');
    await go(page, `/orders/${a.orderId}`);
    await expect(page.getByText('Order not found')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Cart$/ })).toBeVisible();

    expect(await leaks(page)).toEqual([]);
    // B asking for A's order is refused by the server — the one failure expected.
    expect(forgive(page, [new RegExp(`GET .*/customer/orders/${a.orderId} — HTTP 404`)])).toBe(1);
    page.expectClean();
  });
});

test.describe('signing out when the server cannot be reached', () => {
  test('this browser is signed out and cleared at once, it says the server session may still be live, and the next load ends it', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a } = await setUp(request, { orders: false });

    await page.goto('/login');
    await signInHere(page, a.email);
    await go(page, '/account/addresses');
    await expect(page.getByText(a.street)).toBeVisible();

    await page.route('**/api/v1/auth/logout', (route) => route.abort('failed'));
    await signOut(page);

    await expect(page).toHaveURL(/\/login/);
    const notice = page.getByTestId('session-notice');
    await expect(notice).toContainText('could not reach the server to end the session');
    await expect(notice).not.toContainText(/signed out successfully/i);
    await watchForLeaks(page, [a.street, a.recipient]);

    // Nothing of A's is reachable here any more.
    await go(page, '/account/addresses').catch(() => {});
    await expect(page).toHaveURL(/\/login/);
    expect(await page.evaluate(() => localStorage.getItem('vtech.auth.logoutPending'))).toBe('1');
    expect(await leaks(page)).toEqual([]);

    // Back online: the next load ends the session instead of restoring it.
    await page.unroute('**/api/v1/auth/logout');
    const loggedOut = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/logout'));
    await page.goto('/account/addresses');
    expect((await loggedOut).status()).toBe(200);
    await expect(page).toHaveURL(/\/login/);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('vtech.auth.logoutPending'))).toBeNull();
    await expect(page.getByText(a.street)).toHaveCount(0);

    // And the server agrees: the refresh cookie no longer restores anybody.
    const status = await page.evaluate(() => fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' }).then((r) => r.status));
    expect(status).toBe(401);

    // The one failure this test caused on purpose: the sign-out it cut off. (A
    // refused refresh is already an expected answer to the page recorder.)
    expect(forgive(page, [/POST .*\/auth\/logout — net::ERR_FAILED/])).toBe(1);
    // …which the browser also reports in the console, without a URL. Exactly once.
    const aborted = page.consoleErrors.filter((line) => line === 'Failed to load resource: net::ERR_FAILED');
    expect(aborted).toHaveLength(1);
    page.consoleErrors.splice(page.consoleErrors.indexOf(aborted[0]), 1);
    page.expectClean();
  });
});

test.describe('a session that expires', () => {
  test('when B signs in after A expired, B starts at their own dashboard and never sees A’s page', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a, b } = await setUp(request);

    await page.goto('/login');
    await signInHere(page, a.email);
    await go(page, `/orders/${a.orderId}`);
    await expect(page.getByRole('heading', { name: a.orderNumber })).toBeVisible();

    // A's sessions are ended elsewhere ("sign out everywhere"): this tab's token is now refused.
    const elsewhere = await request.post(`${API}/auth/login`, { data: { email: a.email, password: PASSWORD } });
    const everywhere = await request.post(`${API}/auth/logout-all`, bearer((await elsewhere.json()).data.accessToken));
    expect(everywhere.status()).toBe(200);

    // The next thing A's tab asks for discovers it.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/orders');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
    await watchForLeaks(page, [a.street, a.recipient, a.orderNumber]);

    await signInHere(page, b.email);
    // Not A's last page.
    await expect(page).toHaveURL(/\/dashboard/);
    await go(page, `/orders/${a.orderId}`);
    await expect(page.getByText('Order not found')).toBeVisible();

    expect(await leaks(page)).toEqual([]);
    forgive(page, [
      /GET .*\/customer\/orders.* — HTTP 401/,
      /POST .*\/auth\/refresh — HTTP 401/,
      new RegExp(`GET .*/customer/orders/${a.orderId} — HTTP 404`),
    ]);
    page.expectClean();
  });
});

test.describe('two tabs of one browser', () => {
  test('signing out in one tab signs the other out; signing in as B there brings the other tab to B', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a, b } = await setUp(request, { orders: false });
    const other = await page.context().newPage();

    await page.goto('/login');
    await signInHere(page, a.email);
    await other.goto('/account/addresses');
    await expect(other.getByText(a.street)).toBeVisible();

    await signOut(page);
    await expect(other).toHaveURL(/\/login/, { timeout: 15_000 });
    await expect(other.getByTestId('session-notice')).toContainText('You signed out in another tab.');
    await watchForLeaks(other, [a.street, a.recipient]);

    await signInHere(page, b.email);
    // The other tab follows to B, without a reload.
    await expect(other).not.toHaveURL(/\/login/, { timeout: 15_000 });
    await go(other, '/account/addresses');
    await expect(other.getByText(b.street)).toBeVisible();

    expect(await leaks(other)).toEqual([]);
    await other.close();
    page.expectClean();
  });

  test('if a tab misses the message, its next renewal notices the different account: cleared, and it says so', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a, b } = await setUp(request, { orders: false });
    const deaf = await page.context().newPage();
    // This tab hears nothing from the others: no BroadcastChannel, no storage events.
    await deaf.addInitScript(() => {
      window.BroadcastChannel = undefined;
      const add = window.addEventListener;
      window.addEventListener = function addEventListener(type, ...rest) {
        if (type === 'storage') return undefined;
        return add.call(this, type, ...rest);
      };
    });

    await page.goto('/login');
    await signInHere(page, a.email);
    await deaf.goto('/account/addresses');
    await expect(deaf.getByText(a.street)).toBeVisible();

    // In the first tab: A out, B in. The deaf tab still shows A.
    await signOut(page);
    await signInHere(page, b.email);
    await expect(deaf.getByText(a.street)).toBeVisible();

    // Its next request (the order list, not yet loaded here) finds its token
    // refused and renews — as B.
    let refused = false;
    await deaf.route('**/api/v1/customer/orders*', async (route) => {
      if (refused) return route.continue();
      refused = true;
      return route.fulfill({ status: 401, json: { success: false, message: 'expired' } });
    });
    await deaf.evaluate(() => {
      window.history.pushState({}, '', '/orders');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    const notice = deaf.getByTestId('session-notice');
    await expect(notice).toContainText(`You are now signed in as ${b.name}`, { timeout: 15_000 });
    // A's data went with the switch, at once.
    await expect(deaf.getByText(a.street)).toHaveCount(0);
    await watchForLeaks(deaf, [a.street, a.recipient]);

    await go(deaf, '/account/addresses');
    await expect(deaf.getByText(b.street)).toBeVisible();
    expect(await leaks(deaf)).toEqual([]);
    await deaf.close();
    page.expectClean();
  });
});

test.describe('a slow answer for A', () => {
  test('arriving after B has signed in, it is never shown', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a, b } = await setUp(request, { orders: false });

    await page.goto('/login');
    await signInHere(page, a.email);

    // Hold A's address list in flight until B is signed in.
    let release;
    const released = new Promise((resolve) => {
      release = resolve;
    });
    let heldStarted;
    const held = new Promise((resolve) => {
      heldStarted = resolve;
    });
    let holding = true;
    await page.route('**/api/v1/customer/addresses*', async (route) => {
      if (!holding) return route.continue();
      holding = false;
      const response = await route.fetch();
      heldStarted();
      await released;
      return route.fulfill({ response });
    });

    await page.evaluate(() => {
      window.history.pushState({}, '', '/account/addresses');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await held;

    await signOut(page);
    await expect(page).toHaveURL(/\/login/);
    await watchForLeaks(page, [a.street, a.recipient]);
    await signInHere(page, b.email);

    // A's answer finally arrives — as B is using the app.
    release();
    await go(page, '/account/addresses');
    await expect(page.getByText(b.street)).toBeVisible();
    // Give a late write every chance to show.
    await page.waitForTimeout(1_500);
    expect(await leaks(page)).toEqual([]);
    page.expectClean();
  });
});

test.describe('one account, as normal', () => {
  test('a reload restores the session, and a silent renewal keeps the same account with no notice', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { a } = await setUp(request, { orders: false });

    await page.goto('/login');
    await signInHere(page, a.email);
    await page.goto('/account/addresses');
    await expect(page.getByText(a.street)).toBeVisible();

    // One refused request (the order list, not yet loaded): the client renews
    // once and replays it, as A.
    let refused = false;
    const refreshes = [];
    page.on('request', (r) => r.url().endsWith('/api/v1/auth/refresh') && refreshes.push(r));
    await page.route('**/api/v1/customer/orders*', async (route) => {
      if (refused) return route.continue();
      refused = true;
      return route.fulfill({ status: 401, json: { success: false, message: 'expired' } });
    });
    await go(page, '/orders');
    await go(page, '/account/addresses');
    await expect(page.getByText(a.street)).toBeVisible();
    expect(refreshes).toHaveLength(1);
    await expect(page.getByTestId('session-notice')).toHaveCount(0);

    forgive(page, [/GET .*\/customer\/orders.* — HTTP 401/]);
    page.expectClean();
  });
});
