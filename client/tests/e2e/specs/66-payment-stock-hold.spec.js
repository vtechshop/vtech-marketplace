import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';
import { SERVER_DIR, STATE_FILE } from '../stack.mjs';

/**
 * ==========================================================================
 *  A PAYMENT WHOSE STOCK HOLD RAN OUT WHILE IT WAS IN PROGRESS — the page
 * ==========================================================================
 *
 * The server now never confirms a paid order on stock it does not have: if the
 * hold lapsed mid-payment it takes the stock again, and if someone else has
 * bought it meanwhile it cancels the order and refunds the payment. This spec
 * is what the CUSTOMER sees on the payment page, watching a payment the
 * gateway settles by webhook — the page sees it only through its poll.
 *
 *   - units still there: "Payment received", the order confirmed, as ever;
 *   - units sold elsewhere: "This order was cancelled", with the reason that
 *     says the payment is being refunded — never "Payment received".
 *
 * The lapse and the other sale are written by `server/scripts/e2e/stock-hold.mjs`
 * (nothing in the API makes thirty minutes pass), and the stock it takes is put
 * back afterwards. Each customer is a fresh account.
 */

const API = `${API_URL}/api/v1`;
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const { mongoUri } = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

function stockHold(command) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('node', ['scripts/e2e/stock-hold.mjs', mongoUri, JSON.stringify(command)], {
      cwd: SERVER_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = [];
    child.stdout.on('data', (d) => output.push(String(d)));
    child.stderr.on('data', (d) => output.push(String(d)));
    child.on('close', (code) => {
      const match = /DONE (.+)/.exec(output.join(''));
      if (code === 0 && match) resolvePromise(JSON.parse(match[1]));
      else rejectPromise(new Error(`stock-hold exited ${code}\n${output.join('')}`));
    });
  });
}

async function tokenFor(request, email) {
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.status(), `${email} could not sign in over the API`).toBe(200);
  return (await login.json()).data.accessToken;
}

/** A seeded vendor's published, retail, stock-tracked product, topped up only upwards if short. */
async function productOf(request, vendorEmail, { quantity = 3 } = {}) {
  const auth = bearer(await tokenFor(request, vendorEmail));
  const rows = (await (await request.get(`${API}/vendor/inventory?limit=100`, auth)).json()).data;
  const [row] = rows
    .filter(
      (entry) =>
        entry.product?.status === 'PUBLISHED' &&
        entry.product.channels.includes('B2C') &&
        entry.mode === 'SHARED' &&
        entry.trackInventory,
    )
    .sort((a, b) => a.product.sku.localeCompare(b.product.sku));
  expect(row, `${vendorEmail} has no published, stock-tracked retail product`).toBeTruthy();
  const { onHand, reserved } = row.buckets.ALL;
  if (onHand - reserved < quantity) {
    const topUp = await request.post(`${API}/vendor/inventory/${row.product.id}/adjust`, {
      ...auth,
      data: { setTo: reserved + quantity, reason: 'E2E: stock for a purchase flow' },
    });
    expect(topUp.status(), 'the seller API refused the stock top-up').toBe(200);
  }
  return { id: row.product.id, name: row.product.name };
}

/** A new customer, signed in, with one unit of `product` ordered and its payment page open. */
async function orderAwaitingPayment(page, request, product) {
  const email = `e2e.stockhold.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Stock', lastName: 'Hold', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const token = await tokenFor(request, email);
  const address = await request.post(`${API}/customer/addresses`, {
    ...bearer(token),
    data: {
      label: 'Home', type: 'HOME', recipientName: 'Stock Hold', recipientPhone: '+91 98765 43210',
      line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
    },
  });
  expect(address.ok(), await address.text()).toBe(true);
  const added = await request.post(`${API}/customer/cart/items`, { ...bearer(token), data: { productId: product.id, quantity: 1 } });
  expect(added.ok(), await added.text()).toBe(true);
  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(token),
    data: { shippingAddressId: (await address.json()).data.address.id },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  const orderId = (await placed.json()).data.order.id;

  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

  await page.goto(`/orders/${orderId}/pay`);
  await settled(page);
  await page.getByRole('radio', { name: /upi/i }).check();
  const [opened] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^continue$/i }).click(),
  ]);
  expect(opened.status(), 'the payment attempt was refused').toBeLessThan(400);
  await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible({ timeout: 15_000 });

  return { token, orderId, paymentId: (await opened.json()).data.payment.paymentId };
}

/** The gateway's signed "captured" callback, as the harness's mock gateway sends it. */
async function capturedAtGateway(request, paymentId) {
  const adminToken = await tokenFor(request, ACCOUNTS.admin);
  const { providerPaymentId, amount } = (await (await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken))).json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_stock_hold_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

const orderOf = async (request, token, orderId) =>
  (await (await request.get(`${API}/customer/orders/${orderId}`, bearer(token))).json()).data.order;

test.describe('a payment whose stock hold lapsed while it was in progress', () => {
  test('the units are still there: the payment takes them again and the page says "Payment received"', async ({ page, request }) => {
    test.setTimeout(120_000);
    const product = await productOf(request, ACCOUNTS.vendorB);
    const { token, orderId, paymentId } = await orderAwaitingPayment(page, request, product);

    await stockHold({ action: 'lapseAndSellOut', orderId, sellOut: false });
    await capturedAtGateway(request, paymentId);

    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: /view your order/i })).toBeVisible();
    await expect(page.getByText('This order was cancelled')).toHaveCount(0);

    const order = await orderOf(request, token, orderId);
    expect(order.status).toBe('CONFIRMED');
    expect(order.paymentStatus).toBe('VERIFIED');
    page.expectClean();
  });

  test('the units were sold elsewhere: never "Payment received" — cancelled, with the refund explained', async ({ page, request }) => {
    test.setTimeout(120_000);
    const product = await productOf(request, ACCOUNTS.vendorB);
    const { token, orderId, paymentId } = await orderAwaitingPayment(page, request, product);

    const { lines } = await stockHold({ action: 'lapseAndSellOut', orderId });
    try {
      await capturedAtGateway(request, paymentId);

      await expect(page.getByText('This order was cancelled')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(/sold out before your payment was confirmed/i)).toBeVisible();
      await expect(page.getByText(/being refunded in full/i)).toBeVisible();
      await expect(page.getByText(/payment received/i)).toHaveCount(0);
      // The cancelled panel's own way on: to the order, where the refund is shown.
      await expect(page.getByRole('link', { name: /view your order/i })).toHaveAttribute('href', new RegExp(`/orders/${orderId}$`));

      const order = await orderOf(request, token, orderId);
      expect(order.status).toBe('CANCELLED');
      expect(order.paymentStatus).toBe('REFUNDED');
      page.expectClean();
    } finally {
      await stockHold({ action: 'restock', lines });
    }
  });
});

/**
 * An attempt that EXPIRED here, then was captured by the gateway after all.
 *
 * The page must not promise "nothing was charged" for an expired attempt — the
 * money can still arrive — and once it has, retrying must say the order is paid
 * and then show it paid, not leave the expired attempt on screen.
 */
test.describe('an attempt that expired, then was captured late', () => {
  test('the expired wording is honest, and "Try again" after the capture shows the order paid', async ({ page, request }) => {
    test.setTimeout(180_000);
    const product = await productOf(request, ACCOUNTS.vendorB);
    const { token, orderId, paymentId } = await orderAwaitingPayment(page, request, product);
    const adminToken = await tokenFor(request, ACCOUNTS.admin);
    const statusOf = async () =>
      (await (await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken))).json()).data.payment.status;

    // The attempt's time is up; the stack's own sweep asks the gateway and closes it.
    await stockHold({ action: 'expireAttempt', paymentId });
    await expect.poll(statusOf, { timeout: 90_000, intervals: [2_000] }).toBe('FAILED');

    await expect(page.getByText('This payment attempt expired')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/matched to your order automatically, or refunded in full/i)).toBeVisible();
    await expect(page.getByText(/nothing was charged/i)).toHaveCount(0);

    // The gateway captured it after all: applied as a late capture.
    await capturedAtGateway(request, paymentId);
    expect(await statusOf()).toBe('PAID');
    expect((await orderOf(request, token, orderId)).status).toBe('CONFIRMED');

    // The customer, still looking at the expired attempt, tries again.
    const refused = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /^try again$/i }).click();
    expect((await refused).status()).toBe(409);

    await expect(page.getByText(/already been paid for/i)).toBeVisible();
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('This payment attempt expired')).toHaveCount(0);

    expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
    expect(page.networkFailures).toEqual([expect.stringMatching(/^POST .*\/api\/v1\/customer\/payments — HTTP 409$/)]);
  });
});
