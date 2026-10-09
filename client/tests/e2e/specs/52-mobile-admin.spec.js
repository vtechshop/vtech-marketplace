import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE PLATFORM CONSOLE, BY TOUCH
 * ==========================================================================
 *
 * The console's sidebar is hidden below `lg`; a phone gets one "Console" bar
 * that opens the same sections. 43-mobile-navigation takes that bar to
 * Categories and Payments. This takes it everywhere else an administrator's
 * day goes — Orders, Users, Sellers, Products and back to the Overview — and
 * does a piece of real work on the way: it finds one customer's order by its
 * number and records the cash for it, through the Orders screen's own button
 * and confirmation.
 *
 * NOTHING IS REACHED BY ITS ADDRESS. The administrator signs in, opens the
 * console from the header's Workspaces control, and moves between sections
 * with the compact bar. Every one of those is a tap.
 *
 * WHAT IS ARRANGED FIRST, through the real APIs and exactly as
 * 20-cash-on-delivery arranges it: a delivered cash-on-delivery order with the
 * cash still due — placed by the customer, fulfilled by its seller. COD and the
 * stock are put back afterwards.
 *
 * AND IT IS THE ADMINISTRATOR'S ALONE. A customer, signed in on the same phone
 * and asking for the Orders screen, is refused by the router — and by the
 * server, asked directly.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS — see 44-mobile-storefront.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

async function setCod(request, adminToken, cod) {
  const response = await request.patch(`${API}/admin/settings`, { ...bearer(adminToken), data: { cod } });
  expect(response.status(), 'the admin settings API refused the COD change').toBe(200);
}

/** A retail product the seeded vendor owns, with the stock it started with. */
async function vendorProduct(request, vendorToken) {
  const home = (await (await request.get(`${API}/catalog/home`)).json()).data;
  const stock = await request.get(`${API}/vendor/inventory?limit=100`, bearer(vendorToken));
  const owned = new Map((await stock.json()).data.filter((row) => row.product).map((row) => [row.product.id, row]));
  const product = home.newArrivals.find((item) => {
    const row = owned.get(item.id);
    return row && row.mode === 'SHARED' && row.trackInventory;
  });
  expect(product, 'no tracked retail product owned by the seeded vendor').toBeTruthy();
  return { id: product.id, name: product.name, onHand: owned.get(product.id).buckets.ALL.onHand };
}

async function stockOf(request, vendorToken, productId) {
  const response = await request.get(`${API}/vendor/inventory/${productId}`, bearer(vendorToken));
  return (await response.json()).data.inventory.buckets.ALL;
}

async function setAvailable(request, vendorToken, product, available) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + available, reason: 'E2E mobile admin check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E mobile admin check — restore' },
  });
}

/** The customer's own cart, address and COD order, over the customer's own API. */
async function placeCodOrder(request, product) {
  const customerToken = await tokenFor(request, 'customer');
  await request.delete(`${API}/customer/cart`, bearer(customerToken));
  const added = await request.post(`${API}/customer/cart/items`, {
    ...bearer(customerToken),
    data: { productId: product.id, quantity: 1 },
  });
  expect(added.status(), await added.text()).toBe(201);
  const summary = await request.get(`${API}/customer/orders/checkout-summary`, bearer(customerToken));
  const { addresses } = (await summary.json()).data;
  const address = addresses.find((a) => a.isDefault) ?? addresses[0];
  expect(address, 'the seeded customer has no delivery address').toBeTruthy();
  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(customerToken),
    data: { shippingAddressId: address.id },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  const { order } = (await placed.json()).data;
  const cod = await request.post(`${API}/customer/orders/${order.id}/cod`, { ...bearer(customerToken), data: {} });
  expect(cod.status(), await cod.text()).toBe(200);
  return { id: order.id, orderNumber: order.orderNumber };
}

/** Move an order through the seller's real fulfilment: process, ship, deliver. */
async function fulfil(request, vendorToken, orderId) {
  const base = `${API}/vendor/b2b/orders/${orderId}`;
  const step = async (label, promise) => {
    const response = await promise;
    expect(response.status(), `${label}: ${await response.text()}`).toBeLessThan(300);
    return response.json();
  };
  await step('process', request.post(`${base}/process`, { ...bearer(vendorToken), data: {} }));
  await step('ready to ship', request.post(`${base}/ready-to-ship`, { ...bearer(vendorToken), data: {} }));
  const shipment = await step(
    'create shipment',
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `mobile-admin-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${shipment.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Test Courier', trackingReference: `MADM-${orderId.slice(-6)}` },
    }),
  );
  await step('confirm delivery', request.post(`${base}/confirm-delivery`, { ...bearer(vendorToken), data: {} }));
}

async function adminOrder(request, adminToken, orderId) {
  const response = await request.get(`${API}/admin/orders/${orderId}`, bearer(adminToken));
  return (await response.json()).data.order;
}

/** The page really is running as the device this project asks for. */
async function expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch }) {
  expect(hasTouch, 'this project has no touch').toBe(true);
  expect(page.viewportSize()).toEqual(viewport);

  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    scale: window.devicePixelRatio,
    agent: navigator.userAgent,
    vendor: navigator.vendor,
    touchEvents: 'ontouchstart' in window,
    chrome: typeof window.chrome,
  }));

  // A fractional scale can round a visible window's width by a pixel.
  expect(Math.abs(seen.width - viewport.width), `the page is ${seen.width}px wide`).toBeLessThanOrEqual(1);
  expect(seen.scale).toBeCloseTo(deviceScaleFactor, 3);
  expect(seen.agent).toBe(userAgent);
  expect(seen.agent).toMatch(/Mobile/);
  expect(seen.touchEvents, 'the page has no touch events').toBe(true);
  if (browserName === 'webkit') {
    expect(seen.vendor).toBe('Apple Computer, Inc.');
    expect(seen.chrome, 'a Chromium page is answering as WebKit').toBe('undefined');
  }
  if (browserName === 'chromium') expect(seen.vendor).toBe('Google Inc.');
}

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A control the shopper must press is fully inside the screen's width. */
async function expectInsideTheScreen(page, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${what} has no box`).not.toBeNull();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

const main = (page) => page.locator('#main-content');
/** The console's compact bar: one button naming the section, opening the rest. */
const consoleBar = (page) => page.getByRole('navigation', { name: 'Console sections' }).filter({ visible: true });
const consoleToggle = (page) => consoleBar(page).getByRole('button', { name: /^Console/ });

/** Open the compact Console menu, tap one of its sections, and arrive there. */
async function tapConsoleSection(page, name, { path, heading, api }) {
  await expect(consoleBar(page)).toHaveCount(1);
  const toggle = consoleToggle(page);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expectInsideTheScreen(page, toggle, 'the Console control');
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // The opened menu fits the phone, and the section is in it to be pressed.
  await expectInsideTheScreen(page, consoleBar(page), 'the open Console menu');
  const link = consoleBar(page).getByRole('link', { name, exact: true });
  await expect(link).toBeVisible();
  await expectInsideTheScreen(page, link, `the Console menu's ${name}`);
  const answered = api
    ? page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === api)
    : null;
  await link.tap();
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  if (answered) expect((await answered).status(), `${api} did not answer the ${name} screen`).toBe(200);
  await settled(page);
  await expect(main(page).getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
  // The bar has closed, and names where the administrator now is.
  await expect(consoleToggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(consoleToggle(page)).toContainText(name);
  expect(await sideways(page), `the ${name} screen scrolls sideways`).toBeLessThanOrEqual(1);
}

async function expectDialogFits(page, dialog, what) {
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

async function signOutByTapping(page) {
  const signOut = page.getByRole('button', { name: /^sign out$/i });
  await expectInsideTheScreen(page, signOut, 'Sign out');
  await signOut.tap();
  await expect(signOut).toHaveCount(0, { timeout: 15_000 });
}

test.describe('an administrator on a phone', () => {
  let adminToken;
  let vendorToken;
  let product;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    product = await vendorProduct(request, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the platform as the other specs expect it: COD off, stock restored.
    const request = await playwright.request.newContext();
    await setCod(request, adminToken, { enabled: false, maxOrderAmount: null });
    await restore(request, vendorToken, product);
    await request.dispose();
  });

  test('opens the console from the header, works through its sections with the Console menu, and records an order’s cash — by tapping', async ({
    page,
    signIn,
    request,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    test.setTimeout(240_000);
    await setAvailable(request, vendorToken, product, 20);
    await setCod(request, adminToken, { enabled: true, maxOrderAmount: null });
    const order = await placeCodOrder(request, product);
    await fulfil(request, vendorToken, order.id);
    expect(await adminOrder(request, adminToken, order.id)).toMatchObject({ status: 'DELIVERED', paymentStatus: 'PENDING' });

    // ------------------------------------------------------ THE ADMINISTRATOR
    await signIn('admin');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Welcome back');
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });

    // THE CONSOLE, from the phone header's Workspaces control.
    const workspaces = page.locator('header ul button[aria-expanded]');
    await expectInsideTheScreen(page, workspaces, 'the Workspaces control');
    await workspaces.tap();
    await expect(workspaces).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByRole('navigation', { name: 'Workspaces' });
    await expectDialogFits(page, panel, 'the Workspaces panel');
    const toConsole = panel.locator('a[href="/admin/dashboard"]');
    await expectInsideTheScreen(page, toConsole, 'the Platform console link');
    await toConsole.tap();
    await expect(page).toHaveURL(/\/admin\/dashboard$/);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Platform console' })).toBeVisible();
    expect(await sideways(page), 'the console overview scrolls sideways').toBeLessThanOrEqual(1);

    // ORDERS, from the compact Console menu.
    await tapConsoleSection(page, 'Orders', { path: '/admin/orders', heading: 'Orders', api: '/api/v1/admin/orders' });

    // Found by its number: the server answers with that order alone.
    const search = main(page).getByLabel(/order number/i);
    await expectInsideTheScreen(page, search, 'the order-number field');
    const found = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.pathname === '/api/v1/admin/orders' && url.searchParams.get('search') === order.orderNumber;
    });
    await search.tap();
    await search.fill(order.orderNumber);
    const foundAnswer = await found;
    expect(foundAnswer.status()).toBe(200);
    expect((await foundAnswer.json()).data.map((row) => row.id)).toEqual([order.id]);
    const card = main(page).locator('.rounded-card').filter({ hasText: order.orderNumber });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('Delivered');
    await expect(card).toContainText(/COD · cash due/);
    await expectInsideTheScreen(page, card, 'the order’s card');
    expect(await sideways(page), 'the filtered orders screen scrolls sideways').toBeLessThanOrEqual(1);

    // THE CASH IS RECORDED, with the screen's own button and confirmation.
    const cashCollected = card.getByRole('button', { name: /^cash collected$/i });
    await expectInsideTheScreen(page, cashCollected, 'Cash collected');
    await cashCollected.tap();
    const dialog = page.getByRole('dialog');
    await expectDialogFits(page, dialog, 'the confirmation dialog');
    const confirm = dialog.getByRole('button', { name: /^cash collected$/i });
    await expectInsideTheScreen(page, confirm, 'the dialog’s Cash collected');
    const collected = page.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith(`/admin/orders/${order.id}/cod/collect`),
    );
    await confirm.tap();
    expect((await collected).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    await expect(card).toContainText(/COD · collected/);
    await expect(card.getByRole('button', { name: /^cash collected$/i })).toHaveCount(0);
    const after = await adminOrder(request, adminToken, order.id);
    expect(after.paymentStatus).toBe('VERIFIED');
    expect(after.payment.cashHeldBy).toBe('PLATFORM');

    // USERS: the list loads, and its search finds a seeded account.
    await tapConsoleSection(page, 'Users', { path: '/admin/users', heading: 'Users', api: '/api/v1/admin/users' });
    const userSearch = main(page).getByLabel(/^search$/i);
    await expectInsideTheScreen(page, userSearch, 'the user search field');
    await userSearch.tap();
    await userSearch.fill('audit.b2b');
    const user = main(page).getByText(ACCOUNTS.b2bBuyer).first();
    await expect(user).toBeVisible({ timeout: 15_000 });
    await expectInsideTheScreen(page, user, 'the found user');
    expect(await sideways(page), 'the filtered users screen scrolls sideways').toBeLessThanOrEqual(1);

    // SELLERS and PRODUCTS: the review queues.
    await tapConsoleSection(page, 'Sellers', { path: '/admin/sellers', heading: 'Seller verification' });
    await tapConsoleSection(page, 'Products', { path: '/admin/products', heading: 'Product review' });

    // And back to the OVERVIEW.
    await tapConsoleSection(page, 'Overview', { path: '/admin/dashboard', heading: 'Platform console' });

    page.expectClean();

    // ------------------------------------------------------------ A CUSTOMER
    await signOutByTapping(page);
    await signIn('customer');
    const adminCalls = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/v1/admin/')) adminCalls.push(req.url());
    });
    await page.goto('/admin/orders');
    await settled(page);
    // Refused by the router: no console, no bar, no order.
    await expect(main(page).getByRole('heading', { level: 1, name: 'Orders', exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Console sections' }).filter({ visible: true })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(order.orderNumber);
    await expect(page.locator('body')).toContainText(/access denied|forbidden|not have permission/i);
    expect(adminCalls, 'a customer’s page asked the admin API for something').toEqual([]);
    expect(await sideways(page), 'the refusal page scrolls sideways').toBeLessThanOrEqual(1);
    // And by the server, asked directly: the list, and the cash action.
    const customerToken = await tokenFor(request, 'customer');
    expect((await request.get(`${API}/admin/orders`, bearer(customerToken))).status()).toBe(403);
    expect(
      (await request.post(`${API}/admin/orders/${order.id}/cod/collect`, { ...bearer(customerToken), data: {} })).status(),
    ).toBe(403);

    page.expectClean();
  });
});
