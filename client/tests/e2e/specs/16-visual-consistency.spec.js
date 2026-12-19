import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SIX VISUAL DEFECTS, FOUND BY LOOKING AT RENDERED PAGES — KEPT FIXED
 * ==========================================================================
 *
 * Each of these passed every existing test while being visibly wrong on
 * screen. They were found by photographing the pages, not by reading source.
 * What is asserted here is the GEOMETRY and STATE that made each one wrong,
 * so a regression fails a test instead of waiting for somebody to notice:
 *
 *   1. Cart on a phone: the product image sat alone on its own row.
 *   2. A cancelled payment rendered in the same red as a failed one.
 *   3. The RFQ product picker's Select buttons zig-zagged with SKU length.
 *   4. The RFQ form was squeezed into a sign-in-sized column on desktop.
 *   5. Admin Settings' Maintenance card was laid out unlike its neighbours.
 *   6. An expired payment showed a red "Failed" badge over an amber alert.
 *
 * Tone is asserted through the design system's own tone classes
 * (`text-danger`, `text-warning`, `text-muted`), because the tone IS the thing
 * being tested — not an incidental styling detail.
 */

const API = '/api/v1';
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';

async function addFirstProductToCart(page) {
  await page.goto('/products');
  await settled(page);
  await page.locator('#main-content a[href^="/products/"]').first().click();
  await settled(page);
  await page.getByRole('button', { name: /^add to cart$/i }).click();
  await expect(page.getByText(/added to your cart/i)).toBeVisible();
}

const box = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
});
const overlaps = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);

test('cart: the product image sits beside the product at every width', async ({ page, signIn }) => {
  await signIn('customer');
  await addFirstProductToCart(page);
  await page.goto('/cart');
  await settled(page);

  const line = page.locator('#main-content ul > li').first();
  const image = line.locator('div.size-20');
  const name = line.getByRole('link').first();
  const quantity = line.locator('input[type="number"]');
  const price = line.getByText(/each$/);

  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);

    const [img, nm, qty, pr] = await Promise.all([box(image), box(name), box(quantity), box(price)]);
    // Beside, not above: the name starts to the right of the image, on its row.
    expect(nm.left, `at ${width}px the image is not beside the product name`).toBeGreaterThan(img.right);
    expect(Math.abs(nm.top - img.top), `at ${width}px the image and name are not on one row`).toBeLessThan(12);
    expect(overlaps(pr, qty), `at ${width}px the price collides with the quantity`).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  }

  page.expectClean();
});

test('payment: failed, cancelled, expired and paid each look like what they are', async ({
  page,
  signIn,
  request,
}) => {
  test.setTimeout(180_000);
  await signIn('customer');
  await addFirstProductToCart(page);
  await page.goto('/checkout');
  await settled(page);
  await page.getByRole('button', { name: /^place order$/i }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();

  /** The status badge: the only Badge in the page header's actions. */
  const badge = page.locator('#main-content header span.rounded-md').first();

  /** Choose a method when one is being asked for, then open the attempt. */
  const openAttempt = async () => {
    const choosing = page.getByRole('button', { name: /^continue$/i });
    if (await choosing.count()) await page.getByRole('radio', { name: /upi/i }).check();
    const [opened] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `${API}/customer/payments` && r.request().method() === 'POST'),
      page.getByRole('button', { name: /^continue$|^try again$/i }).first().click(),
    ]);
    await expect(page.getByText(/waiting for your payment/i)).toBeVisible({ timeout: 15_000 });
    return (await opened.json()).data.payment.paymentId;
  };

  /**
   * Settle an attempt the way the gateway does: a webhook signed with the
   * harness's test secret, carrying the provider reference that only the admin
   * reconciliation endpoint exposes. The same HMAC the server verifies for a
   * real gateway — nothing is bypassed.
   */
  const login = await request.post(`${API_URL}${API}/auth/login`, {
    data: { email: ACCOUNTS.admin, password: PASSWORD },
  });
  const adminToken = (await login.json()).data.accessToken;
  const settleAtGateway = async (paymentId, status, extra = {}) => {
    const adminView = await request.get(`${API_URL}${API}/admin/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const { providerPaymentId, amount } = (await adminView.json()).data.payment;
    const raw = JSON.stringify({
      id: `evt_visual_${status.toLowerCase()}_${Date.now()}`,
      type: status === 'PAID' ? 'payment.captured' : 'payment.failed',
      paymentId: providerPaymentId,
      status,
      amount,
      currency: 'INR',
      ...extra,
    });
    const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
    const delivered = await request.post(`${API_URL}${API}/payments/webhook/mock`, {
      headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
      data: raw,
    });
    expect(delivered.status(), 'the signed webhook was refused').toBe(200);
  };

  /**
   * FAILED — the gateway declining, through its signed callback. Red.
   *
   * This used to be produced by pressing "Check payment status", which posted
   * an unsigned claim the server refused as a failure. That button now only
   * reads, so a failure comes from where real ones come from.
   */
  const declined = await openAttempt();
  await settleAtGateway(declined, 'FAILED', {
    failure: { code: 'DECLINED', message: 'The payment was declined.' },
  });
  await expect(page.getByText(/the payment was declined/i)).toBeVisible({ timeout: 20_000 });
  await expect(badge).toHaveText('Failed');
  await expect(badge).toHaveClass(/text-danger/);
  await expect(page.getByRole('alert').filter({ hasText: /payment failed/i })).toBeVisible();

  // CANCELLED — the customer's own decision. Neutral, and not announced as an alert.
  await openAttempt();
  await page.getByRole('button', { name: /cancel payment/i }).click();
  await expect(page.getByText(/payment cancelled/i)).toBeVisible({ timeout: 15_000 });
  await expect(badge).toHaveText('Cancelled');
  await expect(badge, 'a cancellation was painted in the failure colour').not.toHaveClass(/text-danger/);
  await expect(badge).toHaveClass(/text-muted/);
  await expect(page.getByRole('alert').filter({ hasText: /payment cancelled/i })).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /payment cancelled/i })).toBeVisible();

  /**
   * EXPIRED — PRESENTATION ONLY, FROM A RESPONSE FIXTURE.
   *
   * This stack has no genuine expiry path in a browser: the sweep is disabled
   * and the attempt TTL cannot go below a minute. So this rewrites ONE response
   * into the exact shape the server sends after a real expiry (status FAILED,
   * failure.code EXPIRED) and checks the page presents it consistently. The
   * expiry TRANSITION itself is proven by paymentExpiry.api.test.js and
   * maintenanceScheduler.test.js on the server side, not here.
   */
  const expiring = await openAttempt();
  await page.route(`**${API}/customer/payments/${expiring}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.payment.status = 'FAILED';
    body.data.payment.failure = { code: 'EXPIRED', message: 'The payment attempt expired.' };
    await route.fulfill({ response, json: body });
  });
  await expect(page.getByText(/this payment attempt expired/i)).toBeVisible({ timeout: 20_000 });
  await expect(badge, 'the header contradicts the alert about an expired attempt').toHaveText('Expired');
  await expect(badge).toHaveClass(/text-warning/);
  await expect(badge).not.toHaveClass(/text-danger/);
  await page.unroute(`**${API}/customer/payments/${expiring}`);

  /**
   * PAID — through the gateway's real signed path, not a fixture.
   *
   * The provider reference comes from the existing admin reconciliation
   * endpoint, and the webhook is signed with the harness's test secret — the
   * same HMAC the server verifies for a real gateway. Nothing is bypassed.
   */
  await page.reload();
  // The attempt above is still open on the server — only one response was
  // rewritten to LOOK expired — so the reloaded page resumes it rather than
  // offering the choice of method again.
  await expect(page.getByText(/waiting for your payment/i)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /^continue$/i })).toHaveCount(0);
  const paying = expiring;

  await settleAtGateway(paying, 'PAID', { reference: 'visual_ref_001' });

  await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
  await expect(badge).toHaveText('Paid');
  await expect(badge).toHaveClass(/text-success/);

  expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
});

test('rfq: the picker keeps every Select in line, the form has room, and a sent request renders', async ({
  page,
  signIn,
}) => {
  await signIn('b2bBuyer');
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/b2b/rfqs/new');
  await settled(page);

  const rows = page.locator('ul.divide-y > li');
  await expect(rows.first()).toBeVisible();

  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);

    const geometry = await rows.evaluateAll((items) =>
      items.map((li) => {
        const text = li.querySelector('div').getBoundingClientRect();
        const button = li.querySelector('button').getBoundingClientRect();
        return { beside: button.left >= text.right - 1, inset: Math.round(li.getBoundingClientRect().right - button.right) };
      }),
    );
    expect(geometry.length).toBeGreaterThan(1);
    expect(geometry.every((row) => row.beside), `at ${width}px a Select button dropped below its product`).toBe(true);
    expect(new Set(geometry.map((row) => row.inset)).size, `at ${width}px the Select buttons are not in one column`).toBe(1);
  }

  // Desktop: the delivery fields are usable, not ~115px slivers.
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.waitForTimeout(150);
  const cityWidth = await page.getByLabel(/^delivery city/i).evaluate((el) => el.getBoundingClientRect().width);
  expect(cityWidth, 'the delivery city field is squeezed again').toBeGreaterThan(160);

  // A real request, sent through the form, renders its detail page.
  await page.getByRole('button', { name: /^select /i }).first().click();
  // Above any seeded listing's minimum order (the largest is 100).
  await page.getByLabel(/^quantity/i).fill('120');
  // Delivery city, state (from the list) and PIN code are required.
  await page.getByLabel(/^delivery city/i).fill('Chennai');
  await page.getByLabel(/^state/i).selectOption('Tamil Nadu');
  await page.getByLabel(/^pin code/i).fill('600001');
  const [created] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === `${API}/customer/b2b/rfqs` && r.request().method() === 'POST'),
    page.getByRole('button', { name: /send request/i }).click(),
  ]);
  expect(created.status()).toBeLessThan(400);
  await expect(page).toHaveURL(/\/b2b\/rfqs\/[0-9a-f]{24}$/, { timeout: 20_000 });
  await settled(page);
  // The request page is now its conversation: the product is the heading, the
  // RFQ number sits above it, and the request opens the negotiation.
  const sent = (await created.json()).data.rfq;
  await expect(page.getByRole('heading', { level: 1, name: sent.lines[0].name })).toBeVisible();
  await expect(page.locator('#main-content').getByText(sent.rfqNumber, { exact: true }).first()).toBeVisible();
  await expect(page.getByText('You requested a quotation')).toBeVisible();

  page.expectClean();
});

test('admin settings: the maintenance card is laid out like its neighbours', async ({ page, signIn }) => {
  await signIn('admin');
  await page.goto('/admin/settings');
  await settled(page);

  const card = (title) =>
    page.locator('#main-content .rounded-card').filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });

  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);

    const measure = (locator) =>
      locator.evaluate((el) => ({
        descriptionInHeader: !!el.querySelector('h2 + p'),
        inputWidth: Math.round(el.querySelector('input').getBoundingClientRect().width),
        buttonInset: Math.round(el.getBoundingClientRect().right - el.querySelector('button').getBoundingClientRect().right),
      }));

    const general = await measure(card('General'));
    const maintenance = await measure(card('Maintenance mode'));

    expect(maintenance.descriptionInHeader, `at ${width}px the maintenance explanation left the header`).toBe(true);
    expect(maintenance.inputWidth, `at ${width}px the maintenance input is not capped like General's`).toBe(general.inputWidth);
    expect(maintenance.buttonInset, `at ${width}px the maintenance action is not aligned like Save`).toBe(general.buttonInset);
  }

  page.expectClean();
});
