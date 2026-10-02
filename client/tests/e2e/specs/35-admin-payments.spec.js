import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ADMIN PAYMENTS — reading them, and refunding one
 * ==========================================================================
 *
 * `POST /admin/payments/:id/refund` existed with no screen in front of it.
 * This covers the screen: what it lists, when it offers a refund, what it shows
 * when the server refuses or fails, and that nothing it does can refund twice.
 *
 * THE MONEY IS REAL TO THE TEST STACK AND TO NOTHING ELSE. A customer places an
 * order through the storefront, the payment is settled by the gateway's signed
 * webhook (the harness holds the test secret, as in 18-payment-flow), and the
 * refund goes through the mock provider. No payment is marked paid or refunded
 * by hand, and every figure asserted on the page is checked against the server.
 */

const API = `${API_URL}/api/v1`;
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const PLENTY = 50;

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function vendorProduct(request) {
  const token = await tokenFor(request, 'vendor');
  const home = (await (await request.get(`${API}/catalog/home`)).json()).data;
  const stock = await request.get(`${API}/vendor/inventory?limit=100`, bearer(token));
  const owned = new Map((await stock.json()).data.filter((row) => row.product).map((row) => [row.product.id, row]));
  const product = home.newArrivals.find((item) => {
    const row = owned.get(item.id);
    return row && row.mode === 'SHARED' && row.trackInventory;
  });
  expect(product, 'no tracked retail product owned by the seeded vendor').toBeTruthy();
  return { token, id: product.id, onHand: owned.get(product.id).buckets.ALL.onHand };
}

async function setAvailable(request, product, available) {
  const current = await request.get(`${API}/vendor/inventory/${product.id}`, bearer(product.token));
  const { reserved } = (await current.json()).data.inventory.buckets.ALL;
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(product.token),
    data: { setTo: reserved + available, reason: 'E2E admin payments check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, product) {
  const current = await request.get(`${API}/vendor/inventory/${product.id}`, bearer(product.token));
  const { reserved } = (await current.json()).data.inventory.buckets.ALL;
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(product.token),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E admin payments check — restore' },
  });
}

async function serverPayment(request, adminToken, paymentId) {
  const response = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data.payment;
}

async function settleAtGateway(request, adminToken, paymentId) {
  const { providerPaymentId, amount } = await serverPayment(request, adminToken, paymentId);
  const raw = JSON.stringify({
    id: `evt_admin_paid_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'admin_payments_ref',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

async function signInAs(page, email) {
  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/**
 * One order, as the seeded customer, through the storefront — with one attempt
 * the customer cancelled and one the gateway settled. Done in a browser context
 * of its own, so the test's page stays the administrator's.
 */
async function paidOrder(browser, request, product) {
  const adminToken = await tokenFor(request, 'admin');
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await signInAs(page, ACCOUNTS.customer);

    await page.goto('/cart');
    await settled(page);
    const clear = page.getByRole('button', { name: /^clear cart$/i });
    if (await clear.count()) {
      await clear.click();
      await expect(page.getByText(/your cart is empty/i)).toBeVisible();
    }
    await page.goto(`/products/${product.id}`);
    await settled(page);
    await page.getByRole('button', { name: /^add to cart$/i }).click();
    await expect(page.getByText(/added to your cart/i)).toBeVisible();
    await page.goto('/checkout');
    await settled(page);

    const [created] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'POST'),
      page.getByRole('button', { name: /^place order$/i }).click(),
    ]);
    expect(created.status()).toBe(201);
    const orderId = (await created.json()).data.order.id;
    await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();

    const open = async (button) => {
      const [opened] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
        page.getByRole('button', { name: button }).click(),
      ]);
      expect(opened.status()).toBeLessThan(400);
      await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible({ timeout: 15_000 });
      return (await opened.json()).data.payment.paymentId;
    };

    // First attempt: abandoned by the customer.
    await page.getByRole('radio', { name: /upi/i }).check();
    const cancelledId = await open(/^continue$/i);
    await page.getByRole('button', { name: /^cancel payment$/i }).click();
    await expect(page.getByText(/payment cancelled/i)).toBeVisible();

    // Second attempt: settled by the gateway's signed callback.
    const paidId = await open(/^try again$/i);
    await settleAtGateway(request, adminToken, paidId);
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });

    const paid = await serverPayment(request, adminToken, paidId);
    expect(paid.status).toBe('PAID');
    return { orderId, paidId, cancelledId, amount: paid.amount, adminToken };
  } finally {
    await context.close();
  }
}

const row = (page, paymentId) => page.locator(`li[data-payment-id="${paymentId}"]`);
const dialog = (page) => page.getByRole('dialog');
const rupees = (paise) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function openPaymentsFor(page, orderId) {
  const listed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/admin/payments' && new URL(r.url()).searchParams.get('orderId') === orderId,
  );
  await page.goto('/admin/payments');
  await expect(page.getByRole('heading', { level: 1, name: 'Payments' })).toBeVisible();
  await page.getByLabel('Order ID').fill(orderId);
  await page.getByRole('button', { name: 'Apply' }).click();
  await listed;
}

test.describe('who may open the payments screen', () => {
  test('an administrator finds it in the console, and it lists payments', async ({ page, signIn }) => {
    await signIn('admin');
    const listed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/payments');
    await page.goto('/admin/dashboard');
    await page.getByRole('link', { name: 'Payments', exact: true }).first().click();
    await expect(page).toHaveURL(/\/admin\/payments$/);
    expect((await listed).status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Payments' })).toBeVisible();
    await expect(page.getByLabel('Status')).toBeVisible();
    page.expectClean();
  });

  for (const role of ['customer', 'vendor']) {
    test(`${role} cannot open it, and the server refuses the list and the refund`, async ({ page, signIn, request }) => {
      await signIn(role);
      await page.goto('/admin/payments');
      await expect(page).toHaveURL(/\/forbidden$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Payments' })).toHaveCount(0);

      const token = await tokenFor(request, role);
      expect((await request.get(`${API}/admin/payments`, bearer(token))).status()).toBe(403);
      const refund = await request.post(`${API}/admin/payments/64b7f0c2a1d3e4f5a6b7c8d9/refund`, {
        ...bearer(token),
        data: { idempotencyKey: 'refund-not-allowed-0001' },
      });
      expect(refund.status()).toBe(403);
    });
  }

  test('a failed read says so and can be retried — it is not shown as "no payments"', async ({ page, signIn }) => {
    await signIn('admin');
    await page.route('**/api/v1/admin/payments?*', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, message: 'Payments are unavailable.' }),
      }),
    );
    await page.goto('/admin/payments');

    await expect(page.getByText('Could not load the payments')).toBeVisible();
    await expect(page.getByText('Payments are unavailable.')).toBeVisible();
    await expect(page.getByText(/no payments yet|no payments match/i)).toHaveCount(0);

    await page.unroute('**/api/v1/admin/payments?*');
    const listed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/payments');
    await page.getByRole('button', { name: /^try again$/i }).click();
    expect((await listed).status()).toBe(200);
    await expect(page.getByText('Could not load the payments')).toHaveCount(0);
  });
});

test.describe('refunding a payment', () => {
  test('a failure is shown, a partial and a final refund each update the row, and nothing can be refunded twice', async ({
    page,
    signIn,
    browser,
    request,
  }) => {
    test.setTimeout(240_000);
    const product = await vendorProduct(request);
    try {
      await setAvailable(request, product, PLENTY);
      const { orderId, paidId, cancelledId, amount, adminToken } = await paidOrder(browser, request, product);

      await signIn('admin');
      await openPaymentsFor(page, orderId);

      // Both attempts on the order, each as the server holds it.
      const paid = row(page, paidId);
      const abandoned = row(page, cancelledId);
      await expect(paid).toContainText('Paid');
      await expect(paid).toContainText(rupees(amount));
      await expect(paid.getByRole('button', { name: 'Refund' })).toBeVisible();

      // An attempt that never took money offers nothing to refund.
      await expect(abandoned).toContainText('Cancelled');
      await expect(abandoned.getByRole('button', { name: 'Refund' })).toHaveCount(0);
      await expect(abandoned).toContainText('Nothing to refund');

      const refunds = [];
      page.on('request', (req) => {
        if (new URL(req.url()).pathname === `/api/v1/admin/payments/${paidId}/refund`) refunds.push(req.postDataJSON());
      });

      /* --- 1. the server fails: said, and nothing recorded ----------------- */
      const refundUrl = `**/api/v1/admin/payments/${paidId}/refund`;
      await page.route(refundUrl, (route) =>
        route.fulfill({
          status: 502,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, message: 'The payment provider did not answer.' }),
        }),
      );
      await paid.getByRole('button', { name: 'Refund' }).click();
      await expect(dialog(page)).toContainText('Refund this payment');
      await dialog(page).getByLabel(/amount to refund/i).fill('10');
      await dialog(page).getByRole('button', { name: 'Issue refund' }).click();

      await expect(dialog(page).getByText('The refund was not issued')).toBeVisible();
      await expect(dialog(page).getByText('The payment provider did not answer.')).toBeVisible();
      await expect(dialog(page).getByText(/refund issued|refund recorded/i)).toHaveCount(0);
      expect((await serverPayment(request, adminToken, paidId)).refundedAmount).toBe(0);
      await page.unroute(refundUrl);

      /* --- 2. the same dialog, sent again: a partial refund ---------------- */
      const [partial] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/payments/${paidId}/refund`),
        dialog(page).getByRole('button', { name: 'Issue refund' }).click(),
      ]);
      expect(partial.status()).toBe(200);
      await expect(dialog(page).getByText('Refund issued')).toBeVisible();
      await expect(dialog(page)).toContainText(`${rupees(1000)} was returned`);
      // The retry carried the key the failed send did: one dialog, one key.
      expect(refunds).toHaveLength(2);
      expect(refunds[1].idempotencyKey).toBe(refunds[0].idempotencyKey);
      expect(refunds[1]).toMatchObject({ amount: 1000 });
      // Done: the dialog offers no second send.
      await expect(dialog(page).getByRole('button', { name: 'Issue refund' })).toHaveCount(0);
      await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();

      let server = await serverPayment(request, adminToken, paidId);
      expect(server.refundedAmount).toBe(1000);
      expect(server.refundableAmount).toBe(amount - 1000);
      await expect(paid).toContainText(`Refunded${rupees(1000)}`);
      await expect(paid).toContainText(`Refundable${rupees(amount - 1000)}`);

      // A stricter amount than what is left is caught before anything is sent.
      await paid.getByRole('button', { name: 'Refund' }).click();
      await dialog(page).getByLabel(/amount to refund/i).fill(String(amount / 100));
      await dialog(page).getByRole('button', { name: 'Issue refund' }).click();
      await expect(dialog(page).getByText(/at most .* can be refunded/i)).toBeVisible();
      expect(refunds).toHaveLength(2);

      /* --- 3. blank amount: everything that is left ------------------------ */
      await dialog(page).getByLabel(/amount to refund/i).fill('');
      await dialog(page).getByLabel('Reason').fill('Order cancelled by the customer');
      const [final] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/payments/${paidId}/refund`),
        dialog(page).getByRole('button', { name: 'Issue refund' }).click(),
      ]);
      expect(final.status()).toBe(200);
      await expect(dialog(page).getByText('Refund issued')).toBeVisible();
      // A new dialog is a new key, and a blank amount sends none.
      expect(refunds).toHaveLength(3);
      expect(refunds[2].idempotencyKey).not.toBe(refunds[1].idempotencyKey);
      expect(refunds[2]).not.toHaveProperty('amount');
      expect(refunds[2].reason).toBe('Order cancelled by the customer');
      await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();

      server = await serverPayment(request, adminToken, paidId);
      expect(server.refundedAmount).toBe(amount);
      expect(server.refundableAmount).toBe(0);
      expect(server.status).toBe('REFUNDED');

      // The row is the server's: refunded, nothing left, and no refund control.
      await expect(paid).toContainText('Refunded');
      await expect(paid).toContainText(`Refundable${rupees(0)}`);
      await expect(paid).toContainText('Fully refunded');
      await expect(paid.getByRole('button', { name: 'Refund' })).toHaveCount(0);
      await expect(paid.getByRole('list', { name: 'Refunds on this payment' }).getByRole('listitem')).toHaveCount(2);
      await expect(paid).toContainText('Order cancelled by the customer');

      /* --- 4. the server protects itself, whatever a page sends ------------ */
      // The same key again: the refund already made, and no more money.
      const replay = await request.post(`${API}/admin/payments/${paidId}/refund`, {
        ...bearer(adminToken),
        data: { idempotencyKey: refunds[2].idempotencyKey },
      });
      expect(replay.status()).toBe(200);
      expect((await replay.json()).data.refund.duplicate).toBe(true);
      // A fresh key on a payment with nothing left: refused.
      const beyond = await request.post(`${API}/admin/payments/${paidId}/refund`, {
        ...bearer(adminToken),
        data: { idempotencyKey: `refund-e2e-${Date.now()}-extra` },
      });
      expect(beyond.status()).toBeGreaterThanOrEqual(400);
      // And an attempt that never took money cannot be refunded at all.
      const never = await request.post(`${API}/admin/payments/${cancelledId}/refund`, {
        ...bearer(adminToken),
        data: { idempotencyKey: `refund-e2e-${Date.now()}-never` },
      });
      expect(never.status()).toBe(409);

      expect((await serverPayment(request, adminToken, paidId)).refundedAmount).toBe(amount);
    } finally {
      await restore(request, product);
    }
  });
});
