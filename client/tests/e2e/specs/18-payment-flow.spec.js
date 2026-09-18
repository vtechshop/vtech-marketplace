import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE CUSTOMER PAYMENT FLOW, END TO END, AS A CUSTOMER
 * ==========================================================================
 *
 * The observed failure: a real order's payment went PENDING -> FAILED with
 * "The payment result could not be verified." Nothing had gone wrong at the
 * provider. The payment page's "Check payment status" button POSTed an
 * unsigned `{ outcome: 'PAID' }` to the verify endpoint; the server refused the
 * claim, as it must, and a refused verification is a terminal FAILED that
 * releases the stock. The button that promised to look at a payment failed it.
 *
 * A stock refusal at checkout was on screen at the same time, and looked
 * related. It was not: a refused placement creates no order and never reaches
 * a payment page. The last test here holds that line too.
 *
 * Everything runs as the seeded CUSTOMER, in the isolated test database. Stock
 * is set through the seller's own API and put back afterwards. Payments settle
 * only through the gateway's signed webhook — the harness holds the test
 * secret, exactly as a gateway holds its own. Nothing is marked paid by hand.
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const PLENTY = 50;

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, {
    data: { email: ACCOUNTS[role], password: PASSWORD },
  });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

/** A retail product the seeded vendor owns, with the stock it started with. */
async function vendorProduct(request) {
  const token = await tokenFor(request, 'vendor');
  const home = (await (await request.get(`${API}/catalog/home`)).json()).data;
  const stock = await request.get(`${API}/vendor/inventory?limit=100`, bearer(token));
  // Keyed by `product.id`: the list populates the product, so `productId` is not a plain id there.
  const owned = new Map(
    (await stock.json()).data.filter((row) => row.product).map((row) => [row.product.id, row]),
  );
  const product = home.newArrivals.find((item) => {
    const row = owned.get(item.id);
    return row && row.mode === 'SHARED' && row.trackInventory;
  });
  expect(product, 'no tracked retail product owned by the seeded vendor').toBeTruthy();
  return { token, id: product.id, name: product.name, onHand: owned.get(product.id).buckets.ALL.onHand };
}

/** Set AVAILABLE stock, carrying whatever live orders have reserved. */
async function setAvailable(request, product, available) {
  const current = await request.get(`${API}/vendor/inventory/${product.id}`, bearer(product.token));
  const { reserved } = (await current.json()).data.inventory.buckets.ALL;
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(product.token),
    data: { setTo: reserved + available, reason: 'E2E payment flow check' },
  });
  expect(response.status(), 'the seller API refused the stock change').toBe(200);
}

async function restore(request, product) {
  const current = await request.get(`${API}/vendor/inventory/${product.id}`, bearer(product.token));
  const { reserved } = (await current.json()).data.inventory.buckets.ALL;
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(product.token),
    // Never below what live orders from these tests still hold.
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E payment flow check — restore' },
  });
}

/** The payment as the server holds it, read through admin reconciliation. */
async function serverPayment(request, adminToken, paymentId) {
  const response = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data.payment;
}

/** Deliver a gateway callback, signed with the harness's test secret. */
async function settleAtGateway(request, adminToken, paymentId, status, extra = {}) {
  const { providerPaymentId, amount } = await serverPayment(request, adminToken, paymentId);
  const raw = JSON.stringify({
    id: `evt_flow_${status.toLowerCase()}_${Date.now()}`,
    type: status === 'PAID' ? 'payment.captured' : 'payment.failed',
    paymentId: providerPaymentId,
    status,
    amount,
    currency: 'INR',
    ...extra,
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

async function emptyCart(page) {
  await page.goto('/cart');
  await settled(page);
  const clear = page.getByRole('button', { name: /^clear cart$/i });
  if (await clear.count()) {
    await clear.click();
    await expect(page.getByText(/your cart is empty/i)).toBeVisible();
  }
}

/** Fresh cart, one unit of the product, and the checkout page open. */
async function toCheckout(page, product) {
  await emptyCart(page);
  await page.goto(`/products/${product.id}`);
  await settled(page);
  await page.getByRole('button', { name: /^add to cart$/i }).click();
  await expect(page.getByText(/added to your cart/i)).toBeVisible();
  await page.goto('/checkout');
  await settled(page);
}

/** Place the order and land on its payment page. Answers the order id. */
async function placeOrder(page) {
  const [created] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^place order$/i }).click(),
  ]);
  expect(created.status(), 'an in-stock order was refused').toBe(201);
  const orderId = (await created.json()).data.order.id;
  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/pay$`));
  await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
  return orderId;
}

/**
 * Open (or retry) an attempt from the page. Answers the payment id.
 *
 * A first attempt starts with choosing how to pay; a retry reuses the method
 * already chosen, so it goes straight through "Try again".
 */
async function openAttempt(page, method = /upi/i) {
  const choosing = page.getByRole('button', { name: /^continue$/i });
  if (await choosing.count()) await page.getByRole('radio', { name: method }).check();
  const [opened] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
    page.getByRole('button', { name: /^continue$|^try again$/i }).first().click(),
  ]);
  expect(opened.status(), 'the payment attempt was refused').toBeLessThan(400);
  await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible({ timeout: 15_000 });
  return (await opened.json()).data.payment.paymentId;
}

const badge = (page) => page.locator('#main-content header span.rounded-full').first();

function recordVerifyCalls(page) {
  const calls = [];
  page.on('request', (req) => {
    if (/\/customer\/payments\/[0-9a-f]{24}\/verify$/.test(new URL(req.url()).pathname)) calls.push(req.url());
  });
  return calls;
}

test('an in-stock order reaches payment, checking its status changes nothing, and the signed webhook settles it', async ({
  page,
  signIn,
  request,
}) => {
  test.setTimeout(150_000);
  const product = await vendorProduct(request);
  const adminToken = await tokenFor(request, 'admin');
  try {
    await setAvailable(request, product, PLENTY);
    await signIn('customer');
    const verifyCalls = recordVerifyCalls(page);

    await toCheckout(page, product);
    await placeOrder(page);
    const paymentId = await openAttempt(page);
    expect((await serverPayment(request, adminToken, paymentId)).status).toBe('PENDING');

    // The check the customer pressed in the reported failure. It must only read.
    const check = page.getByRole('button', { name: /check payment status/i });
    for (let i = 0; i < 2; i += 1) {
      await check.click();
      // Longer than a request takes; shorter than the attempt's lifetime.
      await page.waitForTimeout(2_000);

      // What went wrong before: the click sent a claim and the server failed the attempt.
      expect(verifyCalls, 'checking the status sent a payment claim').toEqual([]);
      expect(
        (await serverPayment(request, adminToken, paymentId)).status,
        'checking the status changed the payment on the server',
      ).toBe('PENDING');
      await expect(page.getByText(/could not be verified|payment failed/i)).toHaveCount(0);
      await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible();
      await expect(badge(page)).toHaveText('Pending');
      // And the customer can see the check happened.
      await expect(page.getByRole('status').filter({ hasText: /checked at/i })).toBeVisible();
    }

    // The gateway confirms. The page finds out by polling, not by being told.
    await settleAtGateway(request, adminToken, paymentId, 'PAID', { reference: 'flow_ref_paid' });
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    await expect(badge(page)).toHaveText('Paid');
    await expect(badge(page)).toHaveClass(/text-success/);
    await expect(page.getByRole('button', { name: /view your order/i })).toBeVisible();
    expect((await serverPayment(request, adminToken, paymentId)).status).toBe('PAID');

    // No 400, no 401, no refresh failure, no unhandled rejection — anywhere in the flow.
    page.expectClean();
  } finally {
    await restore(request, product);
  }
});

test('a declined payment stays FAILED, a cancelled one stays CANCELLED, and a retry with no stock left explains itself', async ({
  page,
  signIn,
  request,
}) => {
  test.setTimeout(150_000);
  const product = await vendorProduct(request);
  const adminToken = await tokenFor(request, 'admin');
  try {
    await setAvailable(request, product, PLENTY);
    await signIn('customer');
    await toCheckout(page, product);
    const orderId = await placeOrder(page);

    // FAILED — declined at the gateway. Red, and it stays that way.
    const declined = await openAttempt(page);
    await settleAtGateway(request, adminToken, declined, 'FAILED', {
      failure: { code: 'DECLINED', message: 'The payment was declined.' },
    });
    await expect(page.getByText(/the payment was declined/i)).toBeVisible({ timeout: 20_000 });
    await expect(badge(page)).toHaveText('Failed');
    await expect(badge(page)).toHaveClass(/text-danger/);
    await page.waitForTimeout(4_000); // longer than one poll
    await expect(badge(page)).toHaveText('Failed');
    expect((await serverPayment(request, adminToken, declined)).status).toBe('FAILED');

    // CANCELLED — the customer's own decision. Neutral, and it stays that way.
    const cancelled = await openAttempt(page);
    expect(cancelled, 'a retry reused the failed attempt').not.toBe(declined);
    await page.getByRole('button', { name: /^cancel payment$/i }).click();
    await expect(page.getByText(/payment cancelled/i)).toBeVisible({ timeout: 15_000 });
    await expect(badge(page)).toHaveText('Cancelled');
    await expect(badge(page)).toHaveClass(/text-muted/);
    await page.waitForTimeout(4_000);
    await expect(badge(page)).toHaveText('Cancelled');
    expect((await serverPayment(request, adminToken, cancelled)).status).toBe('CANCELLED');

    // The stock this order held went back when the attempt was cancelled, and
    // now somebody else has it. A retry must re-reserve — and is refused.
    await setAvailable(request, product, 0);
    const [refused] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
      page.getByRole('button', { name: /^continue$|^try again$/i }).first().click(),
    ]);
    expect(refused.status()).toBe(400);
    await expect(page.getByRole('alert')).toContainText(`${product.name} does not have enough stock. Only 0 left.`);
    await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/pay$`));
    await expect(page.getByText(/waiting for your payment to be confirmed/i)).toHaveCount(0);

    // The refusal is shown, not thrown: no unhandled rejection, and that 400 is the only failure.
    expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
    expect(page.networkFailures).toEqual([
      expect.stringMatching(/^POST .*\/api\/v1\/customer\/payments — HTTP 400$/),
    ]);
  } finally {
    await restore(request, product);
  }
});

test('a checkout refused for stock opens no payment page and creates no order', async ({
  page,
  signIn,
  request,
}) => {
  const product = await vendorProduct(request);
  const customerToken = await tokenFor(request, 'customer');
  const orderCount = async () => {
    const response = await request.get(`${API}/customer/orders?limit=1`, bearer(customerToken));
    expect(response.status()).toBe(200);
    return (await response.json()).meta.pagination.total;
  };
  try {
    await setAvailable(request, product, PLENTY);
    await signIn('customer');
    await toCheckout(page, product);
    const before = await orderCount();

    const paymentCalls = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/api/v1/customer/payments')) paymentCalls.push(req.url());
    });

    // Sold out between the cart and the button.
    await setAvailable(request, product, 0);
    const [refused] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'POST'),
      page.getByRole('button', { name: /^place order$/i }).click(),
    ]);
    expect(refused.status()).toBe(400);

    await expect(page.getByRole('alert')).toContainText(`${product.name} does not have enough stock. Only 0 left.`);
    await page.waitForTimeout(1_000);
    await expect(page, 'a refused order still went to a payment page').toHaveURL(/\/checkout$/);
    await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toHaveCount(0);
    expect(paymentCalls, 'a refused order opened a payment attempt').toEqual([]);
    expect(await orderCount(), 'a refused placement created an order').toBe(before);

    expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
    expect(page.networkFailures).toEqual([
      expect.stringMatching(/^POST .*\/api\/v1\/customer\/orders — HTTP 400$/),
    ]);

    await emptyCart(page);
  } finally {
    await restore(request, product);
  }
});

test('the buyer chooses how to pay, and nothing opens until they have', async ({
  page,
  signIn,
  request,
}) => {
  test.setTimeout(150_000);
  const product = await vendorProduct(request);
  const adminToken = await tokenFor(request, 'admin');
  try {
    await setAvailable(request, product, PLENTY);
    await signIn('customer');

    const opened = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/v1/customer/payments' && req.method() === 'POST') {
        opened.push(req.postDataJSON());
      }
    });

    await toCheckout(page, product);
    await placeOrder(page);

    // Both real methods are offered, and nothing is chosen for the buyer.
    const upi = page.getByRole('radio', { name: /upi/i });
    const card = page.getByRole('radio', { name: /card/i });
    await expect(upi).toBeVisible();
    await expect(card).toBeVisible();
    await expect(upi).not.toBeChecked();
    await expect(card).not.toBeChecked();
    // Cash on delivery is off until an administrator turns it on (20-cash-on-delivery covers it on).
    await expect(page.getByRole('radio', { name: /cash|delivery|cod/i })).toHaveCount(0);

    // Continue is unavailable until a method is chosen, and nothing was opened.
    const cont = page.getByRole('button', { name: /^continue$/i });
    await expect(cont).toBeDisabled();
    await cont.click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
    expect(opened, 'an attempt was opened with no method chosen').toEqual([]);

    // The keyboard reaches it, and the choice shows.
    await upi.focus();
    await page.keyboard.press('Space');
    await expect(upi).toBeChecked();
    await expect(cont).toBeEnabled();

    // Switching is possible right up to the moment of paying.
    await card.check();
    await expect(card).toBeChecked();
    await expect(upi).not.toBeChecked();

    // Card goes down the existing gateway path, as CARD.
    const [created] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
      cont.click(),
    ]);
    expect(created.status()).toBeLessThan(400);
    expect(opened).toEqual([expect.objectContaining({ method: 'CARD' })]);
    const paymentId = (await created.json()).data.payment.paymentId;
    await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible();
    expect((await serverPayment(request, adminToken, paymentId)).method).toBe('CARD');

    // And it still settles only through the gateway's signed callback.
    await settleAtGateway(request, adminToken, paymentId, 'PAID', { reference: 'flow_ref_card' });
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    expect((await serverPayment(request, adminToken, paymentId)).status).toBe('PAID');

    page.expectClean();
  } finally {
    await restore(request, product);
  }
});

test('UPI opens the attempt as UPI', async ({ page, signIn, request }) => {
  test.setTimeout(150_000);
  const product = await vendorProduct(request);
  const adminToken = await tokenFor(request, 'admin');
  try {
    await setAvailable(request, product, PLENTY);
    await signIn('customer');
    await toCheckout(page, product);
    await placeOrder(page);

    const paymentId = await openAttempt(page, /upi/i);
    expect((await serverPayment(request, adminToken, paymentId)).method).toBe('UPI');
    await expect(page.locator('#main-content')).toContainText('UPI');

    page.expectClean();
  } finally {
    await restore(request, product);
  }
});

test('cash on delivery never goes through the gateway, and is not offered while switched off', async ({
  request,
  page,
  signIn,
}) => {
  test.setTimeout(150_000);
  const product = await vendorProduct(request);
  try {
    await setAvailable(request, product, PLENTY);
    await signIn('customer');
    await toCheckout(page, product);
    const orderId = await placeOrder(page);

    /**
     * Cash on delivery is now real, and it lives on the ORDER
     * (`POST /customer/orders/:id/cod`), never on the gateway. So the gateway
     * route still refuses it — a COD payment opened as an online attempt would
     * be the one thing worse than none. Its own flow is 20-cash-on-delivery.
     */
    const customerToken = await tokenFor(request, 'customer');
    const attempt = await request.post(`${API}/customer/payments`, {
      ...bearer(customerToken),
      data: { orderId, method: 'COD', idempotencyKey: `cod-probe-${Date.now()}` },
    });
    expect(attempt.status(), 'COD was opened as a gateway attempt').toBe(400);
    expect((await attempt.json()).message).toMatch(/not supported through the payment provider/i);

    // And the server decides whether it is offered: off by default, so not listed.
    const options = await request.get(`${API}/customer/orders/${orderId}/payment-options`, bearer(customerToken));
    const cod = (await options.json()).data.methods.find((m) => m.method === 'COD');
    expect(cod.available, 'COD was offered while the administrator has it switched off').toBe(false);
  } finally {
    await restore(request, product);
  }
});
