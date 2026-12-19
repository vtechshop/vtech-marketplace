import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  RETAIL ORDERS IN THE RETAIL HISTORY, WHOLESALE ORDERS IN THE WHOLESALE ONE
 * ==========================================================================
 *
 * A wholesale order has its own list and its own page in the B2B area. It also
 * used to appear in "Your orders" — the retail history — where every card
 * opened the retail order page, whose actions the server refuses for a
 * wholesale order. One order, in two places, with two sets of controls.
 *
 * So, for ONE account that holds an order of each kind:
 *
 *   - "Your orders" lists the retail order and not the wholesale one
 *   - "Wholesale orders" lists the wholesale order and not the retail one
 *   - the retail order still opens on the retail order page, and stays there
 *   - the wholesale order, asked for at the RETAIL address, is sent to its own
 *     wholesale page — once, without bouncing
 *
 * The orders are placed over the account's own APIs, as 54-b2b-order-payment
 * places its own, for products whose stock this spec sets and puts back.
 */

const API = `${API_URL}/api/v1`;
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
    data: { setTo: reserved + available, reason: 'E2E order history check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E order history check — restore' },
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

const main = (page) => page.locator('#main-content');

test.describe('each kind of order is listed where it belongs', () => {
  let vendorToken;
  let buyerToken;
  let helmet;
  let retail;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    vendorToken = await tokenFor(request, 'vendor');
    buyerToken = await tokenFor(request, 'b2bBuyer');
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

  test('a buyer with one of each: retail in “Your orders”, wholesale in “Wholesale orders”, and the retail address forwards a wholesale order', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(150_000);
    await setAvailable(request, vendorToken, helmet, 500);
    await setAvailable(request, vendorToken, retail, 20);
    // The same account places both: the wholesale order first, the retail one last.
    const wholesale = await placeWholesaleOrder(request, { buyerToken, vendorToken }, helmet);
    const retailOrder = await placeRetailOrder(request, buyerToken, retail);

    await signIn('b2bBuyer');

    // "YOUR ORDERS": the retail order, and not the wholesale one.
    const listed = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'GET',
    );
    await page.goto('/orders');
    const listAnswer = await listed;
    expect(listAnswer.status()).toBe(200);
    const list = await listAnswer.json();
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Your orders' })).toBeVisible();
    // What the server answered: this page of the history holds no wholesale order.
    expect(list.data.map((order) => order.id)).toContain(retailOrder.id);
    expect(list.data.map((order) => order.id)).not.toContain(wholesale.id);
    expect(list.data.filter((order) => order.channel === 'B2B')).toEqual([]);
    // And what the page shows of it.
    await expect(main(page).locator('article').filter({ hasText: retailOrder.orderNumber })).toHaveCount(1);
    await expect(main(page).getByText(wholesale.orderNumber)).toHaveCount(0);
    await expect(main(page).locator(`a[href="/orders/${wholesale.id}"]`)).toHaveCount(0);
    // The count under the heading is the server's count of RETAIL orders.
    const { total } = list.meta.pagination;
    await expect(main(page).locator('header').first()).toContainText(`${total} ${total === 1 ? 'order' : 'orders'}`);

    // THE RETAIL ORDER opens on the retail order page, and stays there.
    await main(page).getByRole('link', { name: `View order ${retailOrder.orderNumber}` }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/${retailOrder.id}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(retailOrder.orderNumber);
    await expect(main(page).getByRole('list', { name: 'Order progress' })).toBeVisible();
    await expect(main(page).getByRole('link', { name: 'Your orders', exact: true })).toBeVisible();
    // Still the retail address: nothing forwarded it.
    await expect(page).toHaveURL(new RegExp(`/orders/${retailOrder.id}$`));
    expect(page.url()).not.toContain('/b2b/');

    // "WHOLESALE ORDERS": the wholesale order, and not the retail one.
    await page.goto('/b2b/orders');
    await settled(page);
    await expect(main(page).getByText(wholesale.orderNumber).first()).toBeVisible();
    await expect(main(page).getByText(retailOrder.orderNumber)).toHaveCount(0);

    // THE WHOLESALE ORDER, asked for at the retail address, is sent to its own page.
    await page.goto(`/orders/${wholesale.id}`);
    await expect(page).toHaveURL(new RegExp(`/b2b/orders/${wholesale.id}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(wholesale.orderNumber);
    // The wholesale page's own sections — and none of the retail order page.
    await expect(main(page).getByRole('heading', { name: 'What you ordered' })).toBeVisible();
    await expect(main(page).getByRole('link', { name: 'Wholesale orders', exact: true })).toBeVisible();
    await expect(main(page).getByRole('list', { name: 'Order progress' })).toHaveCount(0);
    await expect(main(page).getByRole('link', { name: 'Your orders', exact: true })).toHaveCount(0);
    // It settled there: it is not still being sent back and forth.
    await expect(page).toHaveURL(new RegExp(`/b2b/orders/${wholesale.id}$`));
    // Back leaves the order altogether — the retail address was replaced, not
    // left in the history to bounce the buyer forward again.
    await page.goBack();
    await expect(page).toHaveURL(/\/b2b\/orders$/);
    await settled(page);
    await expect(main(page).getByText(wholesale.orderNumber).first()).toBeVisible();

    // The dashboard's recent orders draw on the same retail history.
    await page.goto('/dashboard');
    await settled(page);
    await expect(main(page).getByRole('heading', { name: 'Recent orders' })).toBeVisible();
    await expect(main(page).getByText(wholesale.orderNumber)).toHaveCount(0);
    await expect(main(page).locator(`a[href="/orders/${wholesale.id}"]`)).toHaveCount(0);

    page.expectClean();
  });
});
