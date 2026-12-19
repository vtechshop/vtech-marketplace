import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  PAYING FOR A WHOLESALE ORDER, AND WHERE THE PAGE SENDS THE BUYER
 * ==========================================================================
 *
 * A wholesale order is paid for on the same page as a retail one — the payment
 * endpoints make no distinction, by design. But the order itself lives in the
 * B2B area: `/b2b/orders/:id` is its page, with the wholesale actions and the
 * wholesale rules. The payment page used to treat every order as a retail one:
 * it drew the cart → details → payment steps of a checkout the buyer never went
 * through, and every way out of it led to `/orders/:id`, the retail order page,
 * whose controls the server refuses for a wholesale order.
 *
 * So this follows a business buyer from their wholesale order, through "Pay
 * now" and a real payment, and back — and checks at each point which order page
 * the payment page points at. Then it does the same for a retail order, because
 * the retail side must not have moved at all.
 *
 * THE PAYMENT IS SETTLED THE ONLY WAY IT CAN BE: the gateway's callback, signed
 * with the test stack's secret, exactly as 18-payment-flow delivers it.
 *
 * WHAT IS ARRANGED FIRST, over the accounts' own APIs: the wholesale order (a
 * request, a quotation, an acceptance — the negotiation itself is
 * 28-rfq-conversation's) and the retail order. Both are for products whose
 * stock this spec sets itself and puts back, so neither depends on what earlier
 * specs left in the shared database.
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

async function stockOf(request, vendorToken, productId) {
  const response = await request.get(`${API}/vendor/inventory/${productId}`, bearer(vendorToken));
  return (await response.json()).data.inventory.buckets.ALL;
}

async function setAvailable(request, vendorToken, product, available) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + available, reason: 'E2E wholesale payment check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E wholesale payment check — restore' },
  });
}

/** The seeded wholesale helmet, with the stock it started with. */
async function wholesaleProduct(request, buyerToken, vendorToken) {
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const product = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();
  return { id: product.id, name: product.name, onHand: (await stockOf(request, vendorToken, product.id)).onHand };
}

/** A retail product the seeded vendor owns, with the stock it started with. */
async function retailProduct(request, vendorToken) {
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

async function defaultAddress(request, token) {
  const body = (await (await request.get(`${API}/customer/addresses`, bearer(token))).json()).data;
  const addresses = body?.addresses ?? body ?? [];
  return addresses.find((a) => a.isDefault) ?? addresses[0];
}

/** A wholesale order: the buyer asks, the supplier quotes, the buyer accepts. */
async function placeWholesaleOrder(request, { buyerToken, vendorToken }, product) {
  if (!(await defaultAddress(request, buyerToken))) {
    await request.post(`${API}/customer/addresses`, {
      ...bearer(buyerToken),
      data: {
        label: 'Office', type: 'WORK', recipientName: 'Bala Procure', recipientPhone: '+91 98765 43210',
        line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
      },
    });
  }
  const address = await defaultAddress(request, buyerToken);

  const raised = await request.post(`${API}/customer/b2b/rfqs`, {
    ...bearer(buyerToken),
    data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: product.id, quantity: 100, targetUnitPrice: 50000 }], requirements: 'ISI marked.' },
  });
  expect(raised.status(), await raised.text()).toBe(201);
  const { rfq } = (await raised.json()).data;

  const quoted = await request.post(`${API}/vendor/b2b/rfqs/${rfq.id}/quotations`, {
    ...bearer(vendorToken),
    data: { lines: [{ productId: product.id, quantity: 100, unitPrice: 51500 }], submit: true },
  });
  expect(quoted.status(), await quoted.text()).toBeLessThan(300);
  const quotationId = (await quoted.json()).data.quotation.id;

  const accepted = await request.post(`${API}/customer/b2b/quotations/${quotationId}/accept`, {
    ...bearer(buyerToken),
    data: { shippingAddressId: address.id },
  });
  expect(accepted.status(), await accepted.text()).toBeLessThan(300);

  const orders = (await (await request.get(`${API}/customer/b2b/orders?limit=10`, bearer(buyerToken))).json()).data;
  const order = orders.find((entry) => entry.b2b?.quotationId === quotationId);
  expect(order, 'the accepted quotation produced no wholesale order').toBeTruthy();
  expect(order.channel).toBe('B2B');
  return order;
}

/** A retail order of the customer's, placed over the customer's own API. */
async function placeRetailOrder(request, customerToken, product) {
  await request.delete(`${API}/customer/cart`, bearer(customerToken));
  const added = await request.post(`${API}/customer/cart/items`, {
    ...bearer(customerToken),
    data: { productId: product.id, quantity: 1 },
  });
  expect(added.status(), await added.text()).toBe(201);
  const address = await defaultAddress(request, customerToken);
  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(customerToken),
    data: { shippingAddressId: address.id },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  const { order } = (await placed.json()).data;
  expect(order.channel).toBe('B2C');
  return order;
}

/** Deliver the gateway's "paid" callback, signed with the harness's test secret. */
async function gatewayConfirms(request, adminToken, paymentId) {
  const view = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  expect(view.status()).toBe(200);
  const { providerPaymentId, amount } = (await view.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_wholesale_paid_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'wholesale_ref_paid',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

const main = (page) => page.locator('#main-content');
/** The cart → details → payment steps of a retail checkout. */
const checkoutSteps = (page) => page.getByRole('list', { name: 'Checkout progress' });

/** Choose UPI and open the attempt; answers its id once the page is waiting on it. */
async function openUpiAttempt(page) {
  await main(page).getByRole('radio', { name: /upi/i }).check();
  const [opened] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
    main(page).getByRole('button', { name: /^continue$/i }).click(),
  ]);
  expect(opened.status(), 'the payment attempt was refused').toBeLessThan(400);
  await expect(main(page).getByText(/waiting for your payment to be confirmed/i)).toBeVisible();
  return (await opened.json()).data.payment.paymentId;
}

test.describe('the payment page knows which kind of order it is paying for', () => {
  let adminToken;
  let vendorToken;
  let buyerToken;
  let customerToken;
  let helmet;
  let retail;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    buyerToken = await tokenFor(request, 'b2bBuyer');
    customerToken = await tokenFor(request, 'customer');
    helmet = await wholesaleProduct(request, buyerToken, vendorToken);
    retail = await retailProduct(request, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the stock as the other specs expect it.
    const request = await playwright.request.newContext();
    await restore(request, vendorToken, helmet);
    await restore(request, vendorToken, retail);
    await request.dispose();
  });

  test('a wholesale order: no retail checkout steps, and every way out leads to its B2B page', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(150_000);
    await setAvailable(request, vendorToken, helmet, 500);
    const order = await placeWholesaleOrder(request, { buyerToken, vendorToken }, helmet);
    const b2bPage = `/b2b/orders/${order.id}`;
    const retailPage = `/orders/${order.id}`;

    // FROM THE WHOLESALE ORDER, with its own "Pay now".
    await signIn('b2bBuyer');
    await page.goto(b2bPage);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(main(page)).toContainText('Payment Pending');
    await main(page).getByRole('button', { name: /^pay now$/i }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/${order.id}/pay$`));
    await settled(page);

    // THE PAYMENT PAGE: this order, this amount — and not a retail checkout.
    await expect(main(page).getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
    await expect(main(page)).toContainText(order.orderNumber);
    await expect(checkoutSteps(page), 'a wholesale order was shown the retail checkout steps').toHaveCount(0);
    // The way back is to the wholesale order, before anything is paid.
    await expect(main(page).getByRole('link', { name: /back to the order/i })).toHaveAttribute('href', b2bPage);
    await expect(main(page).locator(`a[href="${retailPage}"]`), 'the page links to the retail order page').toHaveCount(0);

    // PAY — the attempt is the buyer's; the confirmation is the gateway's, signed.
    const paymentId = await openUpiAttempt(page);
    await expect(main(page).getByRole('link', { name: /back to the order/i })).toHaveAttribute('href', b2bPage);
    await gatewayConfirms(request, adminToken, paymentId);
    await expect(main(page).getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });

    // AND BACK: "View your order" is the wholesale order, and it has loaded.
    await expect(main(page).locator(`a[href="${retailPage}"]`)).toHaveCount(0);
    // (No request is waited for: the buyer came from that page, and the
    // application may draw it from what it already holds. What it SHOWS is
    // checked — and it must be the paid order, not the one remembered unpaid.)
    await main(page).getByRole('button', { name: /view your order/i }).click();
    await expect(page).toHaveURL(new RegExp(`${b2bPage}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(main(page)).toContainText('Confirmed');
    await expect(main(page)).toContainText(/payment status:\s*verified/i);
    await expect(main(page).getByRole('button', { name: /^pay now$/i })).toHaveCount(0);
    // The wholesale page's own heading, not the retail order page's.
    await expect(main(page).getByRole('heading', { name: 'What you ordered' })).toBeVisible();

    // The server agrees: one order, on the wholesale channel, paid.
    const after = (await (await request.get(`${API}/customer/b2b/orders/${order.id}`, bearer(buyerToken))).json()).data.order;
    expect(after).toMatchObject({ channel: 'B2B', status: 'CONFIRMED', paymentStatus: 'VERIFIED' });

    // ASKED FOR AGAIN, once paid: it says so, offers nothing to pay, and still
    // shows no checkout steps and no way to the retail order page.
    await page.goto(`/orders/${order.id}/pay`);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
    await expect(main(page).getByText(/payment received/i)).toBeVisible();
    await expect(checkoutSteps(page)).toHaveCount(0);
    await expect(main(page).getByRole('radio')).toHaveCount(0);
    await expect(main(page).locator(`a[href="${retailPage}"]`)).toHaveCount(0);

    page.expectClean();
  });

  test('a retail order is unchanged: the checkout steps are there, and it leads to the retail order page', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(150_000);
    await setAvailable(request, vendorToken, retail, 20);
    const order = await placeRetailOrder(request, customerToken, retail);
    const retailPage = `/orders/${order.id}`;
    const b2bPage = `/b2b/orders/${order.id}`;

    await signIn('customer');
    await page.goto(`/orders/${order.id}/pay`);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
    // The retail checkout's own steps, as before.
    await expect(checkoutSteps(page)).toHaveCount(1);
    await expect(checkoutSteps(page)).toContainText('Payment');
    await expect(main(page).getByRole('link', { name: /back to the order/i })).toHaveAttribute('href', retailPage);
    await expect(main(page).locator(`a[href="${b2bPage}"]`), 'a retail order was pointed at the B2B area').toHaveCount(0);

    const paymentId = await openUpiAttempt(page);
    await gatewayConfirms(request, adminToken, paymentId);
    await expect(main(page).getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });

    await main(page).getByRole('button', { name: /view your order/i }).click();
    await expect(page).toHaveURL(new RegExp(`${retailPage}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(main(page).getByRole('list', { name: 'Order progress' })).toBeVisible();

    page.expectClean();
  });
});
