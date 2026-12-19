import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A PAID WHOLESALE ORDER, FROM THE SUPPLIER'S DESK TO THE BUYER'S DOOR
 * ==========================================================================
 *
 * 54-b2b-order-payment leaves a wholesale order paid and confirmed. This takes
 * it the rest of the way, through the screens the two sides actually use:
 *
 *   the supplier   opens the order in Wholesale orders, starts processing it,
 *                  marks it ready, creates a consignment and dispatches it
 *   the buyer      sees it Shipped, with the consignment, its carrier and its
 *                  tracking reference — then confirms delivery, and sees it
 *                  Delivered
 *   another        supplier, asking for that order by its address, is refused
 *                  by the server
 *
 * The supplier's order screen is the one a retail order uses too, and
 * 51-mobile-seller walks it for a retail order. It has never been walked for a
 * wholesale one — a hundred units on agreed terms, paid online — nor has the
 * buyer's "Confirm delivery" ever been pressed in a browser.
 *
 * EVERY FULFILMENT STEP IS A CLICK. The test calls no fulfilment endpoint.
 *
 * WHAT IS ARRANGED FIRST, over the accounts' own APIs and exactly as
 * 54-b2b-order-payment arranges it: the order (a request, a quotation, an
 * acceptance) and its payment — an attempt the buyer opens, settled by the
 * gateway's callback signed with the test stack's secret. The product's stock
 * is set by this spec and put back afterwards, so it depends on nothing earlier
 * specs left in the shared database.
 *
 * Accounts change by signing out with the header's own button first — see
 * 20-cash-on-delivery for why.
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const QUANTITY = 100;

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
    data: { setTo: reserved + available, reason: 'E2E wholesale fulfilment check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E wholesale fulfilment check — restore' },
  });
}

/** The seeded wholesale helmet, with the stock it started with. */
async function wholesaleProduct(request, buyerToken, vendorToken) {
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const product = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();
  return { id: product.id, name: product.name, onHand: (await stockOf(request, vendorToken, product.id)).onHand };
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
    data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: product.id, quantity: QUANTITY, targetUnitPrice: 50000 }], requirements: 'ISI marked.' },
  });
  expect(raised.status(), await raised.text()).toBe(201);
  const { rfq } = (await raised.json()).data;

  const quoted = await request.post(`${API}/vendor/b2b/rfqs/${rfq.id}/quotations`, {
    ...bearer(vendorToken),
    data: { lines: [{ productId: product.id, quantity: QUANTITY, unitPrice: 51500 }], submit: true },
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
  return { ...order, recipientName: address.recipientName };
}

/** The buyer opens a UPI attempt; the gateway confirms it, signed. */
async function payAtGateway(request, { buyerToken, adminToken }, orderId) {
  const attempt = await request.post(`${API}/customer/payments`, {
    ...bearer(buyerToken),
    data: { orderId, method: 'UPI', idempotencyKey: `wholesale-fulfil-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  expect(attempt.status(), await attempt.text()).toBeLessThan(400);
  const { paymentId } = (await attempt.json()).data.payment;

  const view = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  const { providerPaymentId, amount } = (await view.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_wholesale_fulfil_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'wholesale_fulfil_ref',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

/** The buyer's own view of the order, from the wholesale order API. */
async function buyerOrder(request, buyerToken, orderId) {
  const response = await request.get(`${API}/customer/b2b/orders/${orderId}`, bearer(buyerToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}

const main = (page) => page.locator('#main-content');
/** The status badge beside the order number — on the supplier's page and on the buyer's. */
const orderStatus = (page) => main(page).locator('h1 + *').first();
const action = (page, name) => main(page).getByRole('button', { name, exact: true });

/** Sign out the way a person does, before signing in as somebody else. */
async function signOut(page) {
  await page.getByRole('button', { name: /^sign out$/i }).click();
  await expect(page.getByRole('button', { name: /^sign out$/i })).toHaveCount(0, { timeout: 15_000 });
}

/** Press one of a page's own buttons and wait for the server's answer to it. */
async function pressAndAwait(page, button, what, path, expected = 200) {
  await expect(button, `${what} is not offered`).toBeEnabled();
  const answered = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith(path),
  );
  await button.click();
  const answer = await answered;
  expect(answer.status(), `${what}: ${await answer.text()}`).toBe(expected);
  return answer;
}

test.describe('a paid wholesale order is fulfilled and received', () => {
  let adminToken;
  let vendorToken;
  let buyerToken;
  let helmet;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    buyerToken = await tokenFor(request, 'b2bBuyer');
    helmet = await wholesaleProduct(request, buyerToken, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the stock as the other specs expect it.
    const request = await playwright.request.newContext();
    await restore(request, vendorToken, helmet);
    await request.dispose();
  });

  test('the supplier ships it, the buyer sees it and confirms delivery, and another supplier is refused', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(240_000);
    await setAvailable(request, vendorToken, helmet, 500);
    const order = await placeWholesaleOrder(request, { buyerToken, vendorToken }, helmet);
    await payAtGateway(request, { buyerToken, adminToken }, order.id);
    expect((await buyerOrder(request, buyerToken, order.id)).order).toMatchObject({
      channel: 'B2B',
      status: 'CONFIRMED',
      paymentStatus: 'VERIFIED',
    });
    const sellerPage = `/vendor/b2b/orders/${order.id}`;
    const buyerPage = `/b2b/orders/${order.id}`;

    // ----------------------------------------------------------- THE SUPPLIER
    await signIn('vendor');
    await page.goto('/vendor/b2b/orders');
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Wholesale orders');
    await expect(main(page).getByRole('tab', { name: 'Wholesale' })).toHaveAttribute('aria-selected', 'true');

    // THE ORDER, from the wholesale list.
    await main(page).getByRole('link', { name: order.orderNumber, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${sellerPage}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(orderStatus(page)).toHaveText('Confirmed');
    // Paid online, on the agreed quotation — not cash on delivery.
    await expect(main(page)).toContainText(/paid verified/i);
    await expect(main(page)).toContainText(order.b2b.quotationNumber);
    await expect(main(page)).not.toContainText(/cash due on delivery/i);
    // What to send, how much of it, and to whom.
    await expect(main(page).getByRole('heading', { name: 'To fulfil' })).toBeVisible();
    await expect(main(page)).toContainText(helmet.name);
    await expect(main(page)).toContainText(`${QUANTITY} units`);
    await expect(main(page).getByRole('heading', { name: 'Deliver to' })).toBeVisible();
    await expect(main(page)).toContainText(order.recipientName);
    await expect(main(page).getByRole('heading', { name: 'Agreed terms' })).toBeVisible();
    // Only the next step is offered.
    await expect(action(page, 'Mark ready to ship')).toHaveCount(0);
    await expect(action(page, 'Create a shipment')).toHaveCount(0);

    // START PROCESSING.
    await pressAndAwait(page, action(page, 'Start processing'), 'Start processing', `${sellerPage}/process`);
    await expect(orderStatus(page)).toHaveText('Processing');
    await expect(action(page, 'Start processing')).toHaveCount(0);

    // READY TO SHIP.
    await pressAndAwait(page, action(page, 'Mark ready to ship'), 'Mark ready to ship', `${sellerPage}/ready-to-ship`);
    await expect(orderStatus(page)).toHaveText('Ready To Ship');

    // A CONSIGNMENT, in the application's own dialog.
    await action(page, 'Create a shipment').click();
    const dialog = page.getByRole('dialog', { name: 'Create a shipment' });
    await expect(dialog).toBeVisible();
    const carrier = 'Wholesale Test Freight';
    const tracking = `WHL-${order.id.slice(-6).toUpperCase()}`;
    await dialog.getByLabel('Carrier', { exact: true }).fill(carrier);
    await dialog.getByLabel('Tracking reference', { exact: true }).fill(tracking);
    await dialog.getByLabel('Number of packages', { exact: true }).fill('4');
    const created = await pressAndAwait(
      page,
      dialog.getByRole('button', { name: 'Create the shipment', exact: true }),
      'Create the shipment',
      `${sellerPage}/shipments`,
      201,
    );
    const { shipment } = (await created.json()).data;
    await expect(dialog).toHaveCount(0);
    await expect(main(page).getByRole('heading', { name: 'Consignments' })).toBeVisible();
    await expect(main(page)).toContainText(shipment.shipmentNumber);
    // Created is not dispatched: the order has not moved.
    await expect(orderStatus(page)).toHaveText('Ready To Ship');

    // DISPATCHED.
    await pressAndAwait(page, action(page, 'Mark dispatched'), 'Mark dispatched', `${sellerPage}/shipments/${shipment.id}/ship`);
    await expect(orderStatus(page)).toHaveText('Shipped');
    await expect(action(page, 'Mark dispatched')).toHaveCount(0);
    await expect(main(page)).toContainText(carrier);
    await expect(main(page)).toContainText(tracking);
    page.expectClean();

    // -------------------------------------------------------------- THE BUYER
    await signOut(page);
    await signIn('b2bBuyer');
    await page.goto(buyerPage);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(orderStatus(page)).toHaveText('Shipped');
    // The consignment the supplier dispatched, with who carries it and its reference.
    const consignments = main(page).locator('.rounded-card').filter({ has: page.getByRole('heading', { name: 'Consignments' }) });
    await expect(consignments).toContainText(shipment.shipmentNumber);
    await expect(consignments).toContainText(carrier);
    await expect(consignments).toContainText(tracking);
    await expect(main(page).locator('.rounded-card').filter({ has: page.getByRole('heading', { name: 'History' }) })).toContainText('Shipped');
    // Paid already: nothing to pay, and it is past cancelling.
    await expect(main(page).getByRole('button', { name: /^pay now$/i })).toHaveCount(0);
    await expect(action(page, 'Cancel order')).toHaveCount(0);

    // CONFIRM DELIVERY, with the page's own button.
    await pressAndAwait(
      page,
      action(page, 'Confirm delivery'),
      'Confirm delivery',
      `/customer/b2b/orders/${order.id}/confirm-delivery`,
    );
    await expect(orderStatus(page)).toHaveText('Delivered');
    await expect(action(page, 'Confirm delivery')).toHaveCount(0);
    await expect(main(page).locator('.rounded-card').filter({ has: page.getByRole('heading', { name: 'History' }) })).toContainText('Delivered');

    // The server agrees: the same wholesale order, delivered, still paid.
    const after = await buyerOrder(request, buyerToken, order.id);
    expect(after.order).toMatchObject({ channel: 'B2B', status: 'DELIVERED', paymentStatus: 'VERIFIED' });
    expect(after.canConfirmDelivery).toBe(false);
    expect(after.shipments.map((s) => [s.shipmentNumber, s.status])).toEqual([[shipment.shipmentNumber, 'DELIVERED']]);
    page.expectClean();

    // ------------------------------------------------------ ANOTHER SUPPLIER
    await signOut(page);
    await signIn('vendorB');
    const refused = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1${sellerPage}`);
    await page.goto(sellerPage);
    const refusal = await refused;
    expect([403, 404], `another supplier was answered ${refusal.status()} for this order`).toContain(refusal.status());
    await settled(page);
    await expect(main(page)).not.toContainText(order.orderNumber);
    await expect(main(page)).not.toContainText(order.recipientName);
    await expect(main(page)).not.toContainText(tracking);
    await expect(main(page).getByRole('heading', { name: 'To fulfil' })).toHaveCount(0);

    // The only thing that failed is the refusal this test asked for.
    expect(page.consoleErrors).toEqual([]);
    expect(page.networkFailures.length).toBeGreaterThan(0);
    for (const failure of page.networkFailures) {
      expect(failure).toMatch(new RegExp(`^GET \\S+/api/v1${sellerPage} — HTTP (403|404)$`));
    }
  });
});
