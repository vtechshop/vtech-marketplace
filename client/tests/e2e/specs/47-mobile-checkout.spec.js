import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL, stockedRetailProduct, productCard } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  CHECKOUT AND PAYMENT, BY TOUCH
 * ==========================================================================
 *
 * 18-payment-flow holds what a payment may and may not do; this holds that a
 * shopper on a phone can get through it with a finger — that the totals are on
 * the screen, that the ways to pay can be tapped, that nothing opens before one
 * is chosen, and that the buttons a payment page offers are within reach.
 *
 * THE PAYMENT IS SETTLED THE ONLY WAY IT CAN BE. Nothing here marks a payment
 * paid. The gateway's confirmation is a callback signed with the test stack's
 * own secret (`stack.mjs` fixes it so a test can act as the gateway), exactly
 * as 18-payment-flow delivers it and exactly as the server verifies a real
 * gateway's — and the page finds out by asking, not by being told.
 *
 * THE FIGURES ARE THE SERVER'S: the checkout page is compared with what the
 * checkout-summary endpoint answered, formatted with the application's own
 * `formatMoney`.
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

/** The payment as the server holds it, read through admin reconciliation. */
async function serverPayment(request, adminToken, paymentId) {
  const response = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data.payment;
}

/** Deliver the gateway's "paid" callback, signed with the harness's test secret. */
async function gatewayConfirms(request, adminToken, paymentId) {
  const { providerPaymentId, amount } = await serverPayment(request, adminToken, paymentId);
  const raw = JSON.stringify({
    id: `evt_mobile_paid_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'mobile_ref_paid',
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
const on = (page, method, path) =>
  page.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname));

test.describe('checkout and payment on a phone', () => {
  test('the totals are the server’s, a method must be chosen, and the signed gateway callback settles it — by tapping', async ({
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
    const adminToken = await tokenFor(request, 'admin');
    // A product that can be bought, whatever earlier specs bought before this one.
    const retail = await stockedRetailProduct(request, { quantity: 5 });
    await signIn('customer');

    // One product in a clean cart, put there the way a shopper does.
    await page.goto('/cart');
    await settled(page);
    const clear = main(page).getByRole('button', { name: /^clear cart$/i });
    if (await clear.count()) {
      await clear.tap();
      await expect(main(page).getByText('Your cart is empty')).toBeVisible();
    }
    await page.goto('/products');
    await settled(page);
    await productCard(page, retail).tap();
    await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
    await settled(page);
    const heading = main(page).getByRole('heading', { level: 1 }).first();
    await expect(heading).not.toHaveText(/^all products$/i);
    const name = (await heading.innerText()).trim();
    await main(page).getByRole('button', { name: /^add to cart$/i }).tap();
    await expect(main(page).getByText(/added to your cart/i)).toBeVisible();

    // CHECKOUT, from the cart's own button.
    await page.locator('header').getByRole('button', { name: /cart/i }).tap();
    await expect(page).toHaveURL(/\/cart$/);
    await settled(page);
    const summarised = on(page, 'GET', /^\/api\/v1\/customer\/orders\/checkout-summary$/);
    await main(page).getByRole('button', { name: /^proceed to checkout$/i }).tap();
    await expect(page).toHaveURL(/\/checkout$/);
    const summaryAnswer = await summarised;
    expect(summaryAnswer.status()).toBe(200);
    const summary = (await summaryAnswer.json()).data;
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });

    // The page says what the server priced: the item, and every total.
    await expect(main(page).getByRole('heading', { level: 1, name: 'Checkout' })).toBeVisible();
    await expect(main(page)).toContainText(name);
    expect(summary.lines.map((line) => line.name ?? line.product?.name)).toContain(name);
    const { totals } = summary;
    expect(totals.grandTotal).toBe(totals.subtotal + totals.taxTotal + totals.deliveryTotal - (totals.discountTotal ?? 0));
    const row = (label) => main(page).getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]');
    await expect(row('Subtotal')).toHaveText(formatMoney(totals.subtotal));
    await expect(row('Tax')).toHaveText(formatMoney(totals.taxTotal));
    await expect(row('Delivery')).toHaveText(totals.deliveryTotal === 0 ? 'Free' : formatMoney(totals.deliveryTotal));
    await expect(main(page)).toContainText(formatMoney(totals.grandTotal));

    // Where it is going, and the one button, are on the screen.
    await expect(main(page).getByText('Delivery address', { exact: true })).toBeVisible();
    const placeOrder = main(page).getByRole('button', { name: /^place order$/i });
    await expect(placeOrder).toBeEnabled();
    await expectInsideTheScreen(page, placeOrder, 'Place order');
    await expectInsideTheScreen(page, main(page).getByLabel('Order note'), 'the order note');
    expect(await sideways(page), 'the checkout page scrolls sideways').toBeLessThanOrEqual(1);

    // PLACE THE ORDER.
    const placed = on(page, 'POST', /^\/api\/v1\/customer\/orders$/);
    await placeOrder.tap();
    const placedAnswer = await placed;
    expect(placedAnswer.status(), 'the order was not created').toBe(201);
    const order = (await placedAnswer.json()).data.order;
    expect(order.totals.grandTotal, 'the order was created at a different total than the summary showed').toBe(totals.grandTotal);
    await expect(page).toHaveURL(new RegExp(`/orders/${order.id}/pay$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();

    // THE WAYS TO PAY: offered, none chosen for the shopper, and within reach.
    const opened = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/v1/customer/payments' && req.method() === 'POST') opened.push(req.postDataJSON());
    });
    const upi = main(page).getByRole('radio', { name: /upi/i });
    const card = main(page).getByRole('radio', { name: /card/i });
    const cont = main(page).getByRole('button', { name: /^continue$/i });
    // The whole option is the target a thumb lands on, not the small radio in it.
    const option = (name) => main(page).locator('label').filter({ has: page.getByRole('radio', { name }) });
    const upiOption = option(/upi/i);
    const cardOption = option(/card/i);
    await expect(upi).toBeVisible();
    await expect(card).toBeVisible();
    await expect(upi).not.toBeChecked();
    await expect(card).not.toBeChecked();
    await expectInsideTheScreen(page, upiOption, 'the UPI option');
    await expectInsideTheScreen(page, cardOption, 'the Card option');
    await expectInsideTheScreen(page, cont, 'Continue');
    await expect(main(page)).toContainText(formatMoney(totals.grandTotal));
    expect(await sideways(page), 'the payment page scrolls sideways').toBeLessThanOrEqual(1);

    // Nothing opens until a method is chosen.
    await expect(cont).toBeDisabled();
    expect(opened, 'an attempt was opened with no method chosen').toEqual([]);

    // Choose by tapping the option itself, as a thumb does; change mind once.
    await cardOption.tap();
    await expect(card).toBeChecked();
    await upiOption.tap();
    await expect(upi).toBeChecked();
    await expect(card).not.toBeChecked();
    await expect(cont).toBeEnabled();

    const attempt = on(page, 'POST', /^\/api\/v1\/customer\/payments$/);
    await cont.tap();
    const attemptAnswer = await attempt;
    expect(attemptAnswer.status(), 'the payment attempt was refused').toBeLessThan(400);
    const paymentId = (await attemptAnswer.json()).data.payment.paymentId;
    expect(opened).toEqual([expect.objectContaining({ orderId: order.id, method: 'UPI' })]);

    // WAITING: the server holds it pending, and the page's controls are usable.
    await expect(main(page).getByText(/waiting for your payment to be confirmed/i)).toBeVisible();
    expect((await serverPayment(request, adminToken, paymentId)).status).toBe('PENDING');
    const check = main(page).getByRole('button', { name: /check payment status/i });
    await expectInsideTheScreen(page, check, 'Check payment status');
    await expectInsideTheScreen(page, main(page).getByRole('button', { name: /^cancel payment$/i }), 'Cancel payment');

    // Checking only reads: no claim is sent, and the payment stays pending.
    const claims = [];
    page.on('request', (req) => {
      if (/\/customer\/payments\/[0-9a-f]{24}\/verify$/.test(new URL(req.url()).pathname)) claims.push(req.url());
    });
    await check.tap();
    await expect(main(page).getByRole('status').filter({ hasText: /checked at/i })).toBeVisible();
    expect(claims, 'checking the status sent a payment claim').toEqual([]);
    expect((await serverPayment(request, adminToken, paymentId)).status).toBe('PENDING');

    // THE GATEWAY CONFIRMS, signed. The page finds out by itself.
    await gatewayConfirms(request, adminToken, paymentId);
    await expect(main(page).getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    const paid = await serverPayment(request, adminToken, paymentId);
    expect(paid.status).toBe('PAID');
    expect(paid.amount).toBe(totals.grandTotal);
    expect(await sideways(page), 'the paid page scrolls sideways').toBeLessThanOrEqual(1);

    // On to the order, and the cart the order emptied.
    const viewOrder = main(page).getByRole('button', { name: /view your order/i });
    await expectInsideTheScreen(page, viewOrder, 'View your order');
    await viewOrder.tap();
    await expect(page).toHaveURL(new RegExp(`/orders/${order.id}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);

    await page.goto('/cart');
    await settled(page);
    await expect(main(page).getByText('Your cart is empty')).toBeVisible();

    page.expectClean();
  });
});
