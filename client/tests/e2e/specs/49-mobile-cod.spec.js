import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  CASH ON DELIVERY, BY TOUCH
 * ==========================================================================
 *
 * 20-cash-on-delivery holds what COD may and may not do, down to the seller's
 * ledger. This holds that it can be done on a phone with a finger: the option
 * can be tapped, the confirmation and what is owed are on the screen, the
 * seller can reach and press "Cash collected" and its confirmation fits, and
 * the customer then reads Paid.
 *
 * NOTHING IS MARKED PAID BY THE TEST. COD is switched on through the admin
 * settings API and the order is moved through the seller's own fulfilment
 * calls — the same controlled setup 20-cash-on-delivery uses — and both are put
 * back afterwards. The cash is recorded only by the order's seller, pressing
 * the seller console's own button.
 *
 * THE ORDER IS NOT BOUGHT AGAIN THROUGH THE SCREEN: 47-mobile-checkout does
 * that by touch. It is placed by the customer over the customer's own API, and
 * the journey here starts where COD starts — on the order's payment page.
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
    data: { setTo: reserved + available, reason: 'E2E mobile COD check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E mobile COD check — restore' },
  });
}

/** The customer's own cart, address and order, over the customer's own API. */
async function placeOrderAsCustomer(request, customerToken, product) {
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
  return (await placed.json()).data.order;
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
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `mobile-cod-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${shipment.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Test Courier', trackingReference: `MCOD-${orderId.slice(-6)}` },
    }),
  );
  await step('confirm delivery', request.post(`${base}/confirm-delivery`, { ...bearer(vendorToken), data: {} }));
}

async function adminOrder(request, adminToken, orderId) {
  const response = await request.get(`${API}/admin/orders/${orderId}`, bearer(adminToken));
  return (await response.json()).data.order;
}

async function paymentsFor(request, adminToken, orderId) {
  const response = await request.get(`${API}/admin/payments?orderId=${orderId}&limit=20`, bearer(adminToken));
  return (await response.json()).data ?? [];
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

/** Sign out the way a person on a phone does — see 20-cash-on-delivery for why it comes first. */
async function signOutByTapping(page) {
  const signOut = page.getByRole('button', { name: /^sign out$/i });
  await expectInsideTheScreen(page, signOut, 'Sign out');
  await signOut.tap();
  await expect(signOut).toHaveCount(0, { timeout: 15_000 });
}

test.describe('cash on delivery on a phone', () => {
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

  test('COD is chosen, confirmed and owed; the seller records the cash; the customer reads Paid — by tapping', async ({
    page,
    signIn,
    request,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    test.setTimeout(180_000);
    await setAvailable(request, vendorToken, product, 20);
    await setCod(request, adminToken, { enabled: true, maxOrderAmount: null });
    const customerToken = await tokenFor(request, 'customer');
    const placed = await placeOrderAsCustomer(request, customerToken, product);
    const orderId = placed.id;
    const due = formatMoney(placed.totals.grandTotal);

    // Anything this page sends to the gateway's routes, other than reading.
    const gateway = [];
    page.on('request', (req) => {
      const { pathname } = new URL(req.url());
      if (!pathname.startsWith('/api/v1/customer/payments')) return;
      if (req.method() === 'GET' && pathname === '/api/v1/customer/payments') return;
      gateway.push(`${req.method()} ${pathname}`);
    });

    // THE PAYMENT PAGE of the customer's own order.
    await signIn('customer');
    await page.goto(`/orders/${orderId}/pay`);
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });
    await expect(main(page).getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();

    // COD is offered beside the online methods, not chosen for the shopper.
    const cod = main(page).getByRole('radio', { name: /cash on delivery/i });
    const codOption = main(page).locator('label').filter({ has: page.getByRole('radio', { name: /cash on delivery/i }) });
    const cont = main(page).getByRole('button', { name: /^continue$/i });
    await expect(main(page).getByRole('radio', { name: /upi/i })).toBeVisible();
    await expect(cod).toBeVisible();
    await expect(cod).not.toBeChecked();
    await expect(cont).toBeDisabled();
    await expectInsideTheScreen(page, codOption, 'the Cash on Delivery option');
    await expectInsideTheScreen(page, cont, 'Continue');
    expect(await sideways(page), 'the payment page scrolls sideways').toBeLessThanOrEqual(1);

    // CHOOSE IT, with a thumb on the option, and confirm.
    await codOption.tap();
    await expect(cod).toBeChecked();
    await expect(cont).toBeEnabled();
    const confirmed = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/customer/orders/${orderId}/cod`);
    await cont.tap();
    expect((await confirmed).status()).toBe(200);

    // CONFIRMED, WITH MONEY DUE — and nothing online to press.
    await expect(main(page).getByText(/order confirmed/i)).toBeVisible();
    await expect(main(page)).toContainText('Cash on Delivery');
    await expect(main(page)).toContainText(/due on delivery/i);
    const amount = main(page).getByText('Amount due on delivery', { exact: true }).locator('xpath=following-sibling::*[1]');
    await expect(amount).toHaveText(due);
    await expectInsideTheScreen(page, amount, 'the amount due');
    await expect(main(page).getByRole('button', { name: /^pay\b|check payment status|try again|cancel payment/i })).toHaveCount(0);
    expect(gateway, 'choosing COD opened a gateway attempt').toEqual([]);
    expect(await sideways(page), 'the COD confirmation scrolls sideways').toBeLessThanOrEqual(1);

    // The server agrees: confirmed, unpaid, one COD payment and no other.
    let order = await adminOrder(request, adminToken, orderId);
    expect(order).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PENDING', payment: { method: 'COD', collectedAt: null } });
    expect((await paymentsFor(request, adminToken, orderId)).map((p) => [p.method, p.status, p.provider])).toEqual([
      ['COD', 'PENDING', 'cod'],
    ]);

    // THE ORDER says what is owed, and offers no way to pay online.
    const viewOrder = main(page).getByRole('button', { name: /view your order/i });
    await expectInsideTheScreen(page, viewOrder, 'View your order');
    await viewOrder.tap();
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await settled(page);
    await expect(main(page)).toContainText(`${due} is due in cash when this order is delivered.`);
    await expect(main(page)).toContainText(/payment status:\s*due on delivery/i);
    await expect(main(page).getByRole('button', { name: /pay now/i })).toHaveCount(0);
    expect(await sideways(page), 'the COD order page scrolls sideways').toBeLessThanOrEqual(1);
    page.expectClean();

    // The seller fulfils it — their own process, ship and deliver calls.
    await fulfil(request, vendorToken, orderId);

    // THE SELLER, on the same phone, in their own console.
    await signOutByTapping(page);
    await signIn('vendor');
    await page.goto(`/vendor/b2b/orders/${orderId}`);
    await settled(page);
    await expect(main(page)).toContainText(/cash due on delivery/i);
    const cashCollected = main(page).getByRole('button', { name: /^cash collected$/i });
    await expectInsideTheScreen(page, cashCollected, 'Cash collected');
    expect(await sideways(page), 'the seller’s order page scrolls sideways').toBeLessThanOrEqual(1);
    await cashCollected.tap();

    // The confirmation fits the phone, and both its ways out can be pressed.
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(/record the cash as collected/i);
    await expectInsideTheScreen(page, dialog, 'the confirmation dialog');
    const confirm = dialog.getByRole('button', { name: /^cash collected$/i });
    await expectInsideTheScreen(page, confirm, 'the dialog’s Cash collected');
    const collected = page.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith(`/vendor/b2b/orders/${orderId}/cod/collect`),
    );
    await confirm.tap();
    expect((await collected).status()).toBe(200);
    await expect(main(page)).toContainText(/cash collected/i);
    await expect(main(page).getByRole('button', { name: /^cash collected$/i })).toHaveCount(0);

    // Paid, once, on the server — by the seller, not by this test.
    order = await adminOrder(request, adminToken, orderId);
    expect(order.paymentStatus).toBe('VERIFIED');
    expect(order.payment.collectedAt).toBeTruthy();
    expect(order.payment.cashHeldBy).toBe('SELLER');
    expect((await paymentsFor(request, adminToken, orderId)).map((p) => [p.method, p.status])).toEqual([['COD', 'PAID']]);

    // THE CUSTOMER now reads Paid — on the order, and on its payment page.
    await signOutByTapping(page);
    await signIn('customer');
    await page.goto(`/orders/${orderId}`);
    await settled(page);
    await expect(main(page)).toContainText('Cash on Delivery');
    await expect(main(page)).toContainText(/payment status:\s*paid/i);
    await expect(main(page)).not.toContainText(/is due in cash/i);
    await page.goto(`/orders/${orderId}/pay`);
    await settled(page);
    await expect(main(page).getByText(/payment received/i)).toBeVisible();
    await expect(main(page).getByText('Amount paid', { exact: true }).locator('xpath=following-sibling::*[1]')).toHaveText(due);
    await expect(main(page).getByRole('radio')).toHaveCount(0);
    expect(gateway, 'a gateway attempt was opened for a COD order').toEqual([]);
    expect(await sideways(page), 'the paid COD page scrolls sideways').toBeLessThanOrEqual(1);

    page.expectClean();
  });
});
