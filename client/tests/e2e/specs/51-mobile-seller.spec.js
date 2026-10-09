import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A SELLER'S WORK, BY TOUCH
 * ==========================================================================
 *
 * 25-seller-catalog and 12-seller-stock-update hold the seller's product and
 * stock screens; 32 and 37 hold the dashboard and the bell. Nothing in the
 * suite fulfils an order through the seller's own order screen — 20 and 21 move
 * their orders with the seller API — and nothing reaches the seller workspace
 * the way a phone does, from the header's own Workspaces control. This does
 * both, with taps:
 *
 *   sign in → Workspaces → the seller home → the dashboard → the seller's own
 *   products → Retail orders → the order → Start processing → Mark ready to
 *   ship → Create a shipment → Mark dispatched
 *
 * and then looks at the result from both sides that matter: the customer sees
 * their order Shipped, and ANOTHER seller, signed in on the same phone, is
 * refused that order by the server.
 *
 * WHAT IS ARRANGED FIRST, through the real APIs: the order to fulfil. It has to
 * be a real, confirmed order for this seller, so the seeded customer places one
 * — a product this seller owns, their own address, cash on delivery — exactly
 * as 20-cash-on-delivery arranges its own. Placing an order is the customer's
 * action, not the seller's. Every fulfilment step is the seller's own tap; the
 * test calls no fulfilment endpoint. COD and the stock are put back afterwards.
 *
 * It stops at Shipped: no delivery is recorded and no cash collected.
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
    data: { setTo: reserved + available, reason: 'E2E mobile seller check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E mobile seller check — restore' },
  });
}

/** The customer's own cart, address and COD order, over the customer's own API. */
async function placeConfirmedOrder(request, product) {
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
  return { id: order.id, orderNumber: order.orderNumber, recipientName: address.recipientName };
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
/** The status badge beside the order number on the seller's order page. */
const orderStatus = (page) => main(page).locator('h1 + *').first();
const action = (page, name) => main(page).getByRole('button', { name, exact: true });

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

/** Tap one of the seller's fulfilment buttons and wait for the server's answer to it. */
async function tapAndAwait(page, button, what, path, expected = 200) {
  await expect(button).toBeEnabled();
  await expectInsideTheScreen(page, button, what);
  const answered = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith(path),
  );
  await button.tap();
  const answer = await answered;
  expect(answer.status(), `${what}: ${await answer.text()}`).toBe(expected);
  return answer;
}

test.describe('a seller on a phone', () => {
  let adminToken;
  let vendorToken;
  let product;
  let othersProductName;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    product = await vendorProduct(request, vendorToken);
    // One product that is the OTHER seeded seller's, by that seller's own list.
    const others = await request.get(`${API}/vendor/products?limit=5`, bearer(await tokenFor(request, 'vendorB')));
    othersProductName = (await others.json()).data[0]?.name;
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the platform as the other specs expect it: COD off, stock restored.
    const request = await playwright.request.newContext();
    await setCod(request, adminToken, { enabled: false, maxOrderAmount: null });
    await restore(request, vendorToken, product);
    await request.dispose();
  });

  test('reaches the workspace from the header, sees their own products, and ships a customer’s order — by tapping', async ({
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
    expect(othersProductName, 'the other seeded seller has no products').toBeTruthy();
    await setAvailable(request, vendorToken, product, 20);
    await setCod(request, adminToken, { enabled: true, maxOrderAmount: null });
    const order = await placeConfirmedOrder(request, product);
    const orderPath = `/vendor/b2b/orders/${order.id}`;

    // ----------------------------------------------------------- THE SELLER
    await signIn('vendor');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Welcome back');
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });

    // WORKSPACES, from the phone header: the control opens, and its panel fits.
    const workspaces = page.locator('header ul button[aria-expanded]');
    await expectInsideTheScreen(page, workspaces, 'the Workspaces control');
    await workspaces.tap();
    await expect(workspaces).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByRole('navigation', { name: 'Workspaces' });
    await expectDialogFits(page, panel, 'the Workspaces panel');
    const selling = panel.locator('a[href="/vendor"]');
    await expectInsideTheScreen(page, selling, 'the seller workspace link');
    await selling.tap();
    await expect(page).toHaveURL(/\/vendor$/);
    await settled(page);
    await expect(panel).toHaveCount(0);
    expect(await sideways(page), 'the seller home scrolls sideways').toBeLessThanOrEqual(1);

    // THE DASHBOARD.
    const toDashboard = main(page).getByRole('link', { name: 'Go to dashboard' }).first();
    await expectInsideTheScreen(page, toDashboard, 'Go to dashboard');
    await toDashboard.tap();
    await expect(page).toHaveURL(/\/vendor\/dashboard$/);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
    expect(await sideways(page), 'the seller dashboard scrolls sideways').toBeLessThanOrEqual(1);

    // THEIR OWN PRODUCTS — the server's list for this seller, and nobody else's.
    const toProducts = main(page).locator('a[href="/vendor/products"]').first();
    await expectInsideTheScreen(page, toProducts, 'the way to the seller’s products');
    const listed = page.waitForResponse(
      (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/v1/vendor/products',
    );
    await toProducts.tap();
    await expect(page).toHaveURL(/\/vendor\/products$/);
    const listAnswer = await listed;
    expect(listAnswer.status()).toBe(200);
    const mine = (await listAnswer.json()).data;
    expect(mine.length, 'the seller has no products').toBeGreaterThan(0);
    await settled(page);
    await expect(main(page)).toContainText(mine[0].name);
    await expect(main(page).getByText(othersProductName, { exact: true })).toHaveCount(0);
    expect(mine.map((p) => p.name)).not.toContain(othersProductName);
    expect(await sideways(page), 'the seller’s product list scrolls sideways').toBeLessThanOrEqual(1);

    // RETAIL ORDERS, from the dashboard's own link.
    await page.goBack();
    await expect(page).toHaveURL(/\/vendor\/dashboard$/);
    await settled(page);
    const toOrders = main(page).locator('a[href="/vendor/b2b/orders?channel=B2C"]').first();
    await expectInsideTheScreen(page, toOrders, 'the way to retail orders');
    await toOrders.tap();
    await expect(page).toHaveURL(/\/vendor\/b2b\/orders\?channel=B2C$/);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Retail orders');
    const orderLink = main(page).getByRole('link', { name: order.orderNumber });
    await expectInsideTheScreen(page, orderLink, 'the customer’s order in the list');
    expect(await sideways(page), 'the seller’s order list scrolls sideways').toBeLessThanOrEqual(1);

    // THE ORDER: what to send, to whom, and only the next step offered.
    await orderLink.tap();
    await expect(page).toHaveURL(new RegExp(`${orderPath}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(orderStatus(page)).toHaveText('Confirmed');
    await expect(main(page)).toContainText(product.name);
    await expect(main(page)).toContainText(order.recipientName);
    await expect(main(page)).toContainText(/cash due on delivery/i);
    await expect(action(page, 'Mark ready to ship')).toHaveCount(0);
    await expect(action(page, 'Create a shipment')).toHaveCount(0);
    expect(await sideways(page), 'the seller’s order page scrolls sideways').toBeLessThanOrEqual(1);

    // START PROCESSING.
    await tapAndAwait(page, action(page, 'Start processing'), 'Start processing', `${orderPath}/process`);
    await expect(orderStatus(page)).toHaveText('Processing');
    await expect(action(page, 'Start processing')).toHaveCount(0);

    // READY TO SHIP — which is also where the application records Packed.
    await tapAndAwait(page, action(page, 'Mark ready to ship'), 'Mark ready to ship', `${orderPath}/ready-to-ship`);
    await expect(orderStatus(page)).toHaveText('Ready To Ship');
    // The order's own history — a consignment, once there is one, keeps a list of its own.
    const history = main(page).locator('ol').filter({ hasText: 'Order placed' });
    await expect(history).toContainText('Packed');
    await expect(history).toContainText('Ready To Ship');

    // A SHIPMENT, in the application's own dialog, which fits the phone.
    const create = action(page, 'Create a shipment');
    await expectInsideTheScreen(page, create, 'Create a shipment');
    await create.tap();
    const dialog = page.getByRole('dialog');
    await expectDialogFits(page, dialog, 'the shipment dialog');
    await expect(dialog).toContainText('Create a shipment');
    const tracking = `MOB-${order.id.slice(-6).toUpperCase()}`;
    for (const [label, value] of [
      ['Carrier', 'Test Courier'],
      ['Tracking reference', tracking],
      ['Number of packages', '1'],
    ]) {
      const field = dialog.getByLabel(label, { exact: true });
      await expectInsideTheScreen(page, field, `the shipment's ${label} field`);
      await field.tap();
      await field.fill(value);
    }
    const created = await tapAndAwait(
      page,
      dialog.getByRole('button', { name: 'Create the shipment', exact: true }),
      'Create the shipment',
      `${orderPath}/shipments`,
      201,
    );
    const { shipment } = (await created.json()).data;
    await expect(dialog).toHaveCount(0);
    await expect(main(page).getByRole('heading', { name: 'Consignments' })).toBeVisible();
    await expect(main(page)).toContainText(shipment.shipmentNumber);
    await expect(orderStatus(page)).toHaveText('Ready To Ship');

    // DISPATCHED.
    await tapAndAwait(page, action(page, 'Mark dispatched'), 'Mark dispatched', `${orderPath}/shipments/${shipment.id}/ship`);
    await expect(orderStatus(page)).toHaveText('Shipped');
    await expect(action(page, 'Mark dispatched')).toHaveCount(0);
    await expect(main(page)).toContainText('Test Courier');
    await expect(main(page)).toContainText(tracking);
    await expect(history).toContainText('Shipped');
    // The next step is offered, within reach — and deliberately not taken.
    await expectInsideTheScreen(page, action(page, 'Record delivery'), 'Record delivery');
    expect(await sideways(page), 'the shipped order page scrolls sideways').toBeLessThanOrEqual(1);
    page.expectClean();

    // --------------------------------------------------------- THE CUSTOMER
    await signOutByTapping(page);
    await signIn('customer');
    await page.goto(`/orders/${order.id}`);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(
      main(page).getByText('Current Status', { exact: true }).locator('xpath=following-sibling::span[1]'),
    ).toHaveText('Shipped');
    // The seller's tracking reference is theirs: it is not in the customer's order.
    await expect(main(page)).not.toContainText(tracking);
    page.expectClean();

    // ---------------------------------------------------- ANOTHER SELLER
    await signOutByTapping(page);
    await signIn('vendorB');
    const refused = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1${orderPath}`);
    await page.goto(orderPath);
    const refusal = await refused;
    expect([403, 404], `another seller was answered ${refusal.status()} for this order`).toContain(refusal.status());
    await settled(page);
    await expect(main(page)).not.toContainText(order.orderNumber);
    await expect(main(page)).not.toContainText(order.recipientName);
    await expect(action(page, 'Record delivery')).toHaveCount(0);
    expect(await sideways(page), 'the refused order page scrolls sideways').toBeLessThanOrEqual(1);

    // The only thing that failed is the refusal this test asked for.
    expect(page.consoleErrors).toEqual([]);
    expect(page.networkFailures.length).toBeGreaterThan(0);
    for (const failure of page.networkFailures) {
      expect(failure).toMatch(new RegExp(`^GET \\S+/api/v1${orderPath} — HTTP (403|404)$`));
    }
  });
});
