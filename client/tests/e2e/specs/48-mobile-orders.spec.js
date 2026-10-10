import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';
import { statusLabel } from '../../../src/features/orders/orderStatus.js';

/**
 * ==========================================================================
 *  A CUSTOMER'S ORDERS, BY TOUCH
 * ==========================================================================
 *
 * 21-order-tracking holds what the tracking card must draw at every stage, and
 * 06-order-access holds who is offered order history at all. This holds the
 * walk a shopper on a phone actually takes: Orders from the header, the order
 * in the list, into it, back out — with the number, the lines, the quantities,
 * the totals and the status being the server's, and still the server's after
 * the order is paid and the page is reloaded.
 *
 * THE ORDER IS NOT BOUGHT AGAIN THROUGH THE SCREEN. 47-mobile-checkout already
 * does that by touch. Here the order is placed by the customer over the
 * customer's own API — their cart, their address, their order — and it is paid
 * the only way a payment can be: an attempt the customer opens, settled by the
 * gateway's callback signed with the test stack's secret, exactly as
 * 18-payment-flow and 21-order-tracking deliver it. Nothing sets a status.
 *
 * IT IS THEIR ORDER AND NOBODY ELSE'S. A second account that also has order
 * history signs in on the same phone: the order is not in its list, and its
 * address answers "not found" — from the server, not from the page.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS — see 44-mobile-storefront.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

/** The customer order API's view — the one source the pages draw from. */
async function customerOrder(request, customerToken, orderId) {
  const response = await request.get(`${API}/customer/orders/${orderId}`, bearer(customerToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data.order;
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
    data: { setTo: reserved + available, reason: 'E2E mobile orders check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E mobile orders check — restore' },
  });
}

/** The customer's own cart, address and order, over the customer's own API. */
async function placeOrderAsCustomer(request, customerToken, product, quantity) {
  await request.delete(`${API}/customer/cart`, bearer(customerToken));
  const added = await request.post(`${API}/customer/cart/items`, {
    ...bearer(customerToken),
    data: { productId: product.id, quantity },
  });
  expect(added.status(), await added.text()).toBe(201);

  const summary = await request.get(`${API}/customer/orders/checkout-summary`, bearer(customerToken));
  expect(summary.status()).toBe(200);
  const { addresses } = (await summary.json()).data;
  const address = addresses.find((a) => a.isDefault) ?? addresses[0];
  expect(address, 'the seeded customer has no delivery address').toBeTruthy();

  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(customerToken),
    data: { shippingAddressId: address.id },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  return (await placed.json()).data.order.id;
}

/** The customer opens a UPI attempt; the gateway confirms it, signed. */
async function payAtGateway(request, { customerToken, adminToken }, orderId) {
  const attempt = await request.post(`${API}/customer/payments`, {
    ...bearer(customerToken),
    data: { orderId, method: 'UPI', idempotencyKey: `mobile-orders-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  expect(attempt.status(), await attempt.text()).toBeLessThan(400);
  const { paymentId } = (await attempt.json()).data.payment;

  const adminView = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  const { providerPaymentId, amount } = (await adminView.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_mobile_orders_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'mobile_orders_ref',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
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
const ordersLink = (page) => page.locator('header nav').getByRole('link', { name: /^orders$/i });
const card = (page, order) => main(page).locator('article').filter({ hasText: order.orderNumber });
const viewOrder = (page, order) => main(page).getByRole('link', { name: `View order ${order.orderNumber}` });
const row = (page, label) => main(page).getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]');
const progress = (page) => main(page).getByRole('list', { name: 'Order progress' });

/** Sign out the way a person on a phone does — see 20-cash-on-delivery for why it comes first. */
async function signOutByTapping(page) {
  const signOut = page.getByRole('button', { name: /^sign out$/i });
  await expectInsideTheScreen(page, signOut, 'Sign out');
  await signOut.tap();
  await expect(signOut).toHaveCount(0, { timeout: 15_000 });
}

/** The list's card for this order says what the server's order says. */
async function expectCardMatches(page, order) {
  const it = card(page, order);
  await expect(it).toHaveCount(1);
  await expect(it).toContainText(`Status: ${statusLabel(order.status)}`);
  await expect(it).toContainText(formatMoney(order.totals.grandTotal));
  for (const item of order.items) {
    const line = it.locator('li').filter({ hasText: item.name });
    await expect(line).toContainText(item.sku);
    await expect(line.locator('dd').first()).toHaveText(String(item.quantity));
  }
}

/** The order's own page says what the server's order says. */
async function expectDetailMatches(page, order) {
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
  await expect(main(page).getByText('Current Status', { exact: true }).locator('xpath=following-sibling::span[1]')).toHaveText(
    statusLabel(order.status),
  );
  // The lines: each one's name, how many, at what price, and what it came to.
  for (const item of order.items) {
    const line = main(page).locator('li').filter({ has: page.getByRole('link', { name: item.name, exact: true }) });
    await expect(line).toContainText(`SKU ${item.sku}`);
    await expect(line).toContainText(`${item.quantity} × ${formatMoney(item.unitPrice)}`);
    await expect(line).toContainText(formatMoney(item.lineTotal));
  }
  // The money.
  const { totals } = order;
  await expect(row(page, 'Subtotal')).toHaveText(formatMoney(totals.subtotal));
  await expect(row(page, 'Tax')).toHaveText(formatMoney(totals.taxTotal));
  await expect(row(page, 'Delivery')).toHaveText(totals.deliveryTotal === 0 ? 'Free' : formatMoney(totals.deliveryTotal));
  await expect(row(page, 'Total')).toHaveText(formatMoney(totals.grandTotal));
  await expect(main(page)).toContainText(`Payment status: ${statusLabel(order.paymentStatus)}`);
  // The track: one current step, and it is the order's status.
  const current = progress(page).locator(':scope > li[aria-current="step"]');
  await expect(current).toHaveCount(1);
  await expect(current).toContainText(statusLabel(order.status));
}

test.describe('a customer’s orders on a phone', () => {
  let vendorToken;
  let product;

  /**
   * The order is for a product whose stock this spec sets itself. The suite
   * shares one database, and by the time this runs the catalogue's own stock is
   * whatever earlier specs left of it — which, for a product seeded with two
   * units, is nothing.
   */
  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    vendorToken = await tokenFor(request, 'vendor');
    product = await vendorProduct(request, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the stock as the other specs expect it.
    const request = await playwright.request.newContext();
    await restore(request, vendorToken, product);
    await request.dispose();
  });

  test('the order is in the list, opens, shows the server’s figures, follows its payment, and is nobody else’s — by tapping', async ({
    page,
    signIn,
    request,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    test.setTimeout(150_000);
    const customerToken = await tokenFor(request, 'customer');
    const adminToken = await tokenFor(request, 'admin');
    const QUANTITY = 2;
    await setAvailable(request, vendorToken, product, 20);
    const orderId = await placeOrderAsCustomer(request, customerToken, product, QUANTITY);
    let order = await customerOrder(request, customerToken, orderId);
    expect(order.status).toBe('PAYMENT_PENDING');
    expect(order.items).toHaveLength(1);
    expect(order.items[0].quantity).toBe(QUANTITY);

    // ORDERS, from the phone header.
    await signIn('customer');
    await page.goto('/');
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });
    await expectInsideTheScreen(page, ordersLink(page), 'the header Orders link');
    await ordersLink(page).tap();
    await expect(page).toHaveURL(/\/orders$/);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();

    // THE NEW ORDER IS THERE, first, and reads as the server holds it.
    await expect(main(page).locator('article').first()).toContainText(order.orderNumber);
    await expectCardMatches(page, order);
    await expectInsideTheScreen(page, card(page, order), 'the order’s card');
    await expectInsideTheScreen(page, viewOrder(page, order), 'View order');
    expect(await sideways(page), 'the orders list scrolls sideways').toBeLessThanOrEqual(1);

    // INTO THE ORDER.
    await viewOrder(page, order).tap();
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await settled(page);
    await expectDetailMatches(page, order);

    // Unpaid: it says so, and what the customer may do is within reach.
    await expect(main(page).getByText(/this order is held until payment is completed/i)).toBeVisible();
    await expectInsideTheScreen(page, main(page).getByRole('button', { name: /^pay now$/i }), 'Pay now');
    await expectInsideTheScreen(page, main(page).getByRole('button', { name: /^cancel order$/i }), 'Cancel order');
    await expectInsideTheScreen(page, main(page).getByRole('link', { name: 'Your orders', exact: true }), 'the way back to the list');
    // The track runs down a phone, one step under the last, and fits it.
    await expectInsideTheScreen(page, progress(page), 'the order’s progress');
    const tops = await progress(page)
      .locator(':scope > li')
      .evaluateAll((items) => items.map((li) => Math.round(li.getBoundingClientRect().top)));
    expect(tops.length).toBeGreaterThan(1);
    expect(tops.every((top, i) => i === 0 || top > tops[i - 1]), 'the steps are not stacked').toBe(true);
    expect(await sideways(page), 'the order page scrolls sideways').toBeLessThanOrEqual(1);

    // THE ORDER IS PAID — at the gateway, not here. A reload shows it.
    await payAtGateway(request, { customerToken, adminToken }, orderId);
    order = await customerOrder(request, customerToken, orderId);
    expect(order.status).toBe('CONFIRMED');
    await page.reload();
    await settled(page);
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await expectDetailMatches(page, order);
    await expect(main(page).getByText(/this order is held until payment is completed/i)).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /^pay now$/i })).toHaveCount(0);

    // And it stays what it is: a second reload changes nothing.
    await page.reload();
    await settled(page);
    await expectDetailMatches(page, order);

    // BACK TO THE LIST by the page's own link: the card has followed the order.
    await main(page).getByRole('link', { name: 'Your orders', exact: true }).tap();
    await expect(page).toHaveURL(/\/orders$/);
    await settled(page);
    await expectCardMatches(page, order);
    // …and in again, and out again with the phone's own back.
    await viewOrder(page, order).tap();
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await page.goBack();
    await expect(page).toHaveURL(/\/orders$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();

    // Nothing so far failed or threw.
    page.expectClean();

    // SOMEBODY ELSE, on the same phone, with order history of their own.
    await signOutByTapping(page);
    await signIn('affiliate');
    await page.goto('/orders');
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();
    await expect(main(page).getByText(order.orderNumber)).toHaveCount(0);

    // The order's address answers "not found" — from the server.
    const refused = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/customer/orders/${orderId}`);
    await page.goto(`/orders/${orderId}`);
    expect((await refused).status(), 'another account was given this order').toBe(404);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Order not found' })).toBeVisible();
    await expect(main(page)).not.toContainText(order.orderNumber);
    await expect(main(page)).not.toContainText(order.items[0].name);
    const back = main(page).getByRole('button', { name: /back to your orders/i });
    await expectInsideTheScreen(page, back, 'Back to your orders');
    await back.tap();
    await expect(page).toHaveURL(/\/orders$/);

    // The only thing that failed is the refusal this test asked for.
    expect(page.consoleErrors).toEqual([]);
    expect(page.networkFailures.length).toBeGreaterThan(0);
    for (const failure of page.networkFailures) {
      expect(failure).toMatch(new RegExp(`^GET \\S+/api/v1/customer/orders/${orderId} — HTTP 404$`));
    }
  });
});
