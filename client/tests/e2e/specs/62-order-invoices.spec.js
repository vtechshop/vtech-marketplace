import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL, stockedRetailProduct } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  INVOICES — the customer and the seller, from the order page
 * ==========================================================================
 *
 * A real order: placed and paid over the API, then processed and shipped by
 * its seller through the seller's own routes. Then the pages:
 *   - before shipping, the order says why there is no invoice yet;
 *   - once shipped, the customer sees one invoice, named for that seller, and
 *     can view it (a new tab with the server's PDF) and download it;
 *   - the seller sees the same invoice on their order page;
 *   - another customer cannot reach it.
 * The invoice number and every figure come from the server; the page shows them.
 */

const API = `${API_URL}/api/v1`;
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

/** The gateway's signed "paid" callback, as the harness's mock provider sends it. */
async function gatewayConfirms(request, adminToken, paymentId) {
  const payment = (await (await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken))).json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_invoice_paid_${Date.now()}`,
    type: 'payment.captured',
    paymentId: payment.providerPaymentId,
    status: 'PAID',
    amount: payment.amount,
    currency: 'INR',
    reference: 'invoice_ref_paid',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

/** A paid retail order for one of the seeded vendor's products. */
async function paidOrder(request) {
  const product = await stockedRetailProduct(request, { quantity: 5 });
  const customer = await tokenFor(request, 'customer');
  const admin = await tokenFor(request, 'admin');

  await request.delete(`${API}/customer/cart`, bearer(customer));
  const added = await request.post(`${API}/customer/cart/items`, { ...bearer(customer), data: { productId: product.id, quantity: 1 } });
  expect(added.status(), 'could not add to the cart').toBe(201);
  const addresses = (await (await request.get(`${API}/customer/addresses`, bearer(customer))).json()).data.addresses;
  expect(addresses.length, 'the seeded customer has no address').toBeGreaterThan(0);

  const placed = await request.post(`${API}/customer/orders`, { ...bearer(customer), data: { shippingAddressId: addresses[0].id } });
  expect(placed.status(), 'the order was not placed').toBe(201);
  const order = (await placed.json()).data.order;

  const initiated = await request.post(`${API}/customer/payments`, { ...bearer(customer), data: { orderId: order.id, method: 'UPI' } });
  expect(initiated.status(), 'the payment was not started').toBe(200);
  await gatewayConfirms(request, admin, (await initiated.json()).data.payment.paymentId);
  return { order, product };
}

/** The seller processes and ships it, through the seller's own routes. */
async function ship(request, orderId) {
  const vendor = await tokenFor(request, 'vendor');
  const orders = `${API}/vendor/b2b/orders/${orderId}`;
  expect((await request.post(`${orders}/process`, { ...bearer(vendor), data: {} })).status()).toBe(200);
  expect((await request.post(`${orders}/ready-to-ship`, { ...bearer(vendor), data: {} })).status()).toBe(200);
  const shipment = await request.post(`${orders}/shipments`, {
    ...bearer(vendor),
    data: { idempotencyKey: `inv-${orderId}`, carrier: 'Blue Dart', trackingReference: `BD${Date.now()}` },
  });
  expect(shipment.status(), 'the shipment was not created').toBe(201);
  const shipped = await request.post(`${orders}/shipments/${(await shipment.json()).data.shipment.id}/ship`, { ...bearer(vendor), data: {} });
  expect(shipped.status(), 'the shipment was not shipped').toBe(200);
}

test.describe('an order\'s invoice', () => {
  test('appears once the order ships, and the customer can view and download it', async ({ page, signIn, request, context }) => {
    test.setTimeout(150_000);
    const { order, product } = await paidOrder(request);

    // Not yet shipped: the reason, in the server's words, and nothing to open.
    await signIn('customer');
    await page.goto(`/orders/${order.id}`);
    await settled(page);
    const card = page.getByTestId('order-invoices');
    await expect(card).toContainText('The invoice is issued once the order has been shipped.');
    await expect(card.getByRole('button', { name: /^view invoice/i })).toHaveCount(0);

    await ship(request, order.id);
    await page.reload();
    await settled(page);

    // One seller, one invoice, numbered by the server.
    const number = card.getByTestId('invoice-number');
    await expect(number).toHaveText(/^INV\/\d{2}-\d{2}\/\d{6}$/);
    const invoiceNumber = (await number.innerText()).trim();
    await expect(card).toContainText('Audit Vendor A Industries');

    // DOWNLOAD: the server's PDF, named for the invoice.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      card.getByRole('button', { name: `Download invoice ${invoiceNumber}` }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`${invoiceNumber.replace(/\//g, '-')}.pdf`);
    const saved = await download.path();
    const bytes = await (await import('node:fs/promises')).readFile(saved);
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');

    // VIEW: a new tab on the server's five-minute link, answered with the PDF.
    // (Headless Chromium has no PDF viewer and turns an inline PDF into a
    // download, so the tab's request is checked rather than its rendering.)
    const [, viewed] = await Promise.all([
      context.waitForEvent('page'),
      context.waitForEvent('response', (response) => /\/api\/v1\/invoices\/file\?token=/.test(response.url())),
      card.getByRole('button', { name: `View invoice ${invoiceNumber}` }).click(),
    ]);
    expect(viewed.status()).toBe(200);
    expect(viewed.headers()['content-type']).toBe('application/pdf');
    expect(viewed.headers()['content-disposition']).toMatch(/^inline; /);

    // Asking again is the same invoice, not a new number.
    await page.reload();
    await settled(page);
    await expect(card.getByTestId('invoice-number')).toHaveText(invoiceNumber);

    // THE SELLER sees the same invoice on their order page — only their own.
    await signIn('vendor');
    await page.goto(`/vendor/b2b/orders/${order.id}`);
    await settled(page);
    await expect(page.getByTestId('order-invoices').getByTestId('invoice-number')).toHaveText(invoiceNumber);
    expect(product.name.length).toBeGreaterThan(0);
  });

  test('is not reachable by another customer', async ({ request }) => {
    const { order } = await paidOrder(request);
    await ship(request, order.id);
    const customer = await tokenFor(request, 'customer');
    const invoices = (await (await request.get(`${API}/customer/orders/${order.id}/invoices`, bearer(customer))).json()).data.invoices;
    expect(invoices).toHaveLength(1);

    // A fresh account that does not own the order.
    const email = `invoice.stranger.${Date.now()}@example.com`;
    const registered = await request.post(`${API}/auth/register`, {
      data: { firstName: 'Stranger', lastName: 'Shopper', email, password: PASSWORD },
    });
    expect([200, 201]).toContain(registered.status());
    const stranger = (await (await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.accessToken;

    for (const path of [`/customer/orders/${order.id}/invoices`, `/customer/orders/${order.id}/invoices/${invoices[0].id}/pdf`, `/customer/orders/${order.id}/invoices/${invoices[0].id}/link`]) {
      const res = await request.get(`${API}${path}`, bearer(stranger));
      expect(res.status(), path).toBe(404);
    }
  });
});
