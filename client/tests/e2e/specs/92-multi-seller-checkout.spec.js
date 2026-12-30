import crypto from 'node:crypto';
import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A MULTI-SELLER CHECKOUT — one order per seller, ONE payment
 * ==========================================================================
 *
 * With `multiSellerCheckout` on (OFF by default; an administrator turns it
 * on, and in production only after migration 041), a cart from two sellers is not
 * refused: it is placed as one order per seller under a checkout, and paid
 * once. This spec is what the CUSTOMER sees, end to end against the real API:
 *
 *   the cart and the checkout say it becomes two orders, paid together
 *   each seller's order is shown with its own totals, numbered, never named
 *   "Place order" opens the checkout's one payment
 *   one of those orders links its checkout, and "Pay now" opens that payment
 *   the gateway's one signed capture confirms BOTH orders
 *
 * The switch is turned off again after every test, so spec 65 (the refusal,
 * as production has it) is unaffected whichever order the specs run in.
 * Vendor isolation, refunds and settlement are covered on the server
 * (`server/tests/integration/multiSellerCheckout.api.test.js`).
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, email) {
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.status(), `${email} could not sign in over the API`).toBe(200);
  return (await login.json()).data.accessToken;
}

async function setSwitch(request, enabled) {
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const response = await request.patch(`${API}/admin/features/multiSellerCheckout`, {
    ...bearer(admin),
    data: { enabled },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** One seller's published, retail, stock-tracked product with stock to sell (as spec 65). */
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

/** A new customer with a delivery address, signed in to the browser. */
async function freshCustomer(page, request) {
  const email = `e2e.multiseller.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Multi', lastName: 'Seller', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const token = await tokenFor(request, email);

  const address = await request.post(`${API}/customer/addresses`, {
    ...bearer(token),
    data: {
      label: 'Home', type: 'HOME', recipientName: 'Multi Seller', recipientPhone: '+91 98765 43210',
      line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
    },
  });
  expect(address.ok(), await address.text()).toBe(true);

  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

  return { email, token };
}

async function addToCart(request, token, product) {
  const added = await request.post(`${API}/customer/cart/items`, {
    ...bearer(token),
    data: { productId: product.id, quantity: 1 },
  });
  expect(added.ok(), await added.text()).toBe(true);
}

/** The gateway's one capture of the checkout's one attempt, signed as the gateway signs it. */
async function captureAtGateway(request, paymentId) {
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const read = await request.get(`${API}/admin/payments/${paymentId}`, bearer(admin));
  expect(read.status()).toBe(200);
  const { paymentGroup } = (await read.json()).data.payment;
  expect(paymentGroup, 'a checkout payment is part of one gateway attempt').toBeTruthy();

  const raw = JSON.stringify({
    id: `evt_multiseller_${Date.now()}`,
    type: 'payment.captured',
    paymentId: paymentGroup.providerPaymentId,
    status: 'PAID',
    amount: paymentGroup.amount,
    currency: 'INR',
    reference: `multiseller_ref_${Date.now()}`,
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
  return paymentGroup;
}

const orderOf = async (request, token, orderId) =>
  (await (await request.get(`${API}/customer/orders/${orderId}`, bearer(token))).json()).data.order;

test.afterEach(async ({ request }) => {
  await setSwitch(request, false);
});

test.describe('a cart from two sellers, where the platform allows it', () => {
  test('becomes one order per seller, paid once, and the one capture confirms both', async ({ page, request }) => {
    await setSwitch(request, true);
    const drill = await productOf(request, ACCOUNTS.vendor);
    const helmet = await productOf(request, ACCOUNTS.vendorB);
    const customer = await freshCustomer(page, request);
    await addToCart(request, customer.token, drill);
    await addToCart(request, customer.token, helmet);

    // The cart says what will happen, before checkout.
    await page.goto('/cart');
    await settled(page);
    const cartNotice = page.getByTestId('cart-multi-seller');
    await expect(cartNotice).toContainText('Your items will be placed as 2 orders, one for each seller');
    await expect(page.getByTestId('cart-line-seller')).toHaveText(['Seller 1', 'Seller 2']);

    // Checkout: no refusal; each seller's order with its own totals.
    await page.goto('/checkout');
    await settled(page);
    await expect(page.getByTestId('checkout-split-notice')).toContainText('You pay for all of them together, in one payment');
    await expect(page.getByTestId('checkout-multi-seller')).toHaveCount(0);
    await expect(page.getByTestId('checkout-seller-group-1')).toContainText(drill.name);
    await expect(page.getByTestId('checkout-seller-group-2')).toContainText(helmet.name);
    await expect(page.getByTestId('checkout-seller-totals-1')).toBeVisible();
    await expect(page.getByTestId('checkout-seller-totals-2')).toBeVisible();

    const [placed] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'POST'),
      page.getByRole('button', { name: /^place order$/i }).click(),
    ]);
    expect(placed.status(), await placed.text()).toBe(201);
    const { checkout, orders } = (await placed.json()).data;
    expect(orders).toHaveLength(2);
    await expect(page).toHaveURL(new RegExp(`/checkouts/${checkout.id}/pay$`));
    await settled(page);

    // One of the orders leads back to the checkout, and to the same payment.
    await page.goto(`/orders/${orders[1].id}`);
    await settled(page);
    await expect(page.getByTestId('order-checkout-link')).toContainText(`Order 2 of 2`);
    await expect(page.getByTestId('order-checkout-link')).toContainText(checkout.checkoutNumber);
    await page.getByRole('link', { name: /^pay now$/i }).first().click();
    await expect(page).toHaveURL(new RegExp(`/checkouts/${checkout.id}/pay$`));
    await settled(page);

    // ONE attempt, for the checkout — never one per order.
    const perOrder = [];
    page.on('request', (sent) => {
      if (sent.method() === 'POST' && new URL(sent.url()).pathname === '/api/v1/customer/payments') perOrder.push(sent.url());
    });
    await page.getByRole('radio', { name: /upi/i }).check();
    const [opened] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/v1/customer/checkouts/${checkout.id}/payments` && r.request().method() === 'POST',
      ),
      page.getByRole('button', { name: /^continue$/i }).click(),
    ]);
    expect(opened.status(), await opened.text()).toBeLessThan(400);
    const attempt = (await opened.json()).data.payment;
    expect(attempt.amount).toBe(checkout.totals.grandTotal);
    await expect(page.getByText(/waiting for your payment to be confirmed/i).first()).toBeVisible({ timeout: 15_000 });
    expect(perOrder).toEqual([]);

    // The gateway's one capture confirms both orders (a paid Payment is an
    // order's VERIFIED payment status — server/src/constants/status.js).
    const group = await captureAtGateway(request, attempt.paymentId);
    expect(group.orderIds.sort()).toEqual(orders.map((order) => order.id).sort());
    await expect
      .poll(async () => (await Promise.all(orders.map((order) => orderOf(request, customer.token, order.id)))).map((o) => o.paymentStatus))
      .toEqual(['VERIFIED', 'VERIFIED']);

    // The checkout's own page: both orders, nothing left to pay.
    await page.goto(`/checkouts/${checkout.id}`);
    await settled(page);
    await expect(page.getByTestId('checkout-detail')).toContainText(checkout.checkoutNumber);
    await expect(page.getByTestId('checkout-order-1')).toContainText(orders[0].orderNumber);
    await expect(page.getByTestId('checkout-order-2')).toContainText(orders[1].orderNumber);
    await expect(page.getByText('Awaiting payment')).toHaveCount(0);

    page.expectClean();
  });

  test('with the switch off again, the same cart is refused as before', async ({ page, request }) => {
    const drill = await productOf(request, ACCOUNTS.vendor);
    const helmet = await productOf(request, ACCOUNTS.vendorB);
    const customer = await freshCustomer(page, request);
    await addToCart(request, customer.token, drill);
    await addToCart(request, customer.token, helmet);

    await page.goto('/checkout');
    await settled(page);
    await expect(page.getByTestId('checkout-multi-seller')).toContainText('Your cart has items from 2 sellers');
    await expect(page.getByTestId('checkout-split-notice')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Place order' })).toBeDisabled();
    page.expectClean();
  });
});
