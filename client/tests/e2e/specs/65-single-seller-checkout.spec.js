import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ONE RETAIL ORDER, ONE SELLER — the website's checkout
 * ==========================================================================
 *
 * A cart spanning two sellers used to become one order carrying both, which
 * no seller could ship and its buyer could not cancel once paid. The server
 * now refuses such a cart before any order or stock hold exists; the checkout
 * summary says so up front. This spec is what the CUSTOMER sees: the reason,
 * the items grouped by seller, the way back to the cart, and no "Place order".
 *
 * Every customer here is a fresh account, so no seeded cart is left holding
 * two sellers' goods for a later spec.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, email) {
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.status(), `${email} could not sign in over the API`).toBe(200);
  return (await login.json()).data.accessToken;
}

/**
 * One seller's published, retail, stock-tracked product with stock to sell —
 * the rule `stockedRetailProduct` uses, for either seeded vendor. Topped up
 * only upwards and only when short.
 */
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
  const email = `e2e.oneseller.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'One', lastName: 'Seller', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const token = await tokenFor(request, email);

  const address = await request.post(`${API}/customer/addresses`, {
    ...bearer(token),
    data: {
      label: 'Home', type: 'HOME', recipientName: 'One Seller', recipientPhone: '+91 98765 43210',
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

const ordersOf = async (request, token) =>
  (await (await request.get(`${API}/customer/orders`, bearer(token))).json()).data;

test.describe('a cart from two sellers at checkout', () => {
  test('is explained up front, grouped by seller, sent back to the cart, and never placed', async ({ page, request }) => {
    const drill = await productOf(request, ACCOUNTS.vendor);
    const helmet = await productOf(request, ACCOUNTS.vendorB);
    const customer = await freshCustomer(page, request);
    await addToCart(request, customer.token, drill);
    await addToCart(request, customer.token, helmet);

    const placements = [];
    page.on('request', (sent) => {
      if (sent.method() === 'POST' && /\/api\/v1\/customer\/orders$/.test(sent.url())) placements.push(sent.url());
    });

    await page.goto('/checkout');
    await settled(page);

    const notice = page.getByTestId('checkout-multi-seller');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('Your cart has items from 2 sellers');
    await expect(notice).toContainText('each order can contain items from one seller only');
    await expect(page.getByText('2 items from 2 sellers')).toBeVisible();

    // Which items go together — numbered, not named.
    await expect(page.getByTestId('checkout-seller-group-1')).toContainText('Seller 1 · 1 item');
    await expect(page.getByTestId('checkout-seller-group-1')).toContainText(drill.name);
    await expect(page.getByTestId('checkout-seller-group-2')).toContainText('Seller 2 · 1 item');
    await expect(page.getByTestId('checkout-seller-group-2')).toContainText(helmet.name);

    // No way to place it from here.
    const place = page.getByRole('button', { name: 'Place order' });
    await expect(place).toBeDisabled();
    await expect(page.getByText('Change your cart to continue.')).toBeVisible();
    expect(placements).toEqual([]);

    await notice.getByRole('button', { name: 'Go to cart' }).click();
    await expect(page).toHaveURL(/\/cart$/);

    // Nothing was ordered, so nothing exists that could be paid for.
    expect(await ordersOf(request, customer.token)).toEqual([]);
    page.expectClean();
  });

  test('a cart changed after the page loaded: the server refuses it, and the page switches to the explanation', async ({ page, request }) => {
    const drill = await productOf(request, ACCOUNTS.vendor);
    const helmet = await productOf(request, ACCOUNTS.vendorB);
    const customer = await freshCustomer(page, request);
    await addToCart(request, customer.token, drill);

    await page.goto('/checkout');
    await settled(page);
    const place = page.getByRole('button', { name: 'Place order' });
    await expect(place).toBeEnabled();
    await expect(page.getByTestId('checkout-multi-seller')).toHaveCount(0);

    // Another seller's item, added in another tab.
    await addToCart(request, customer.token, helmet);

    const refused = page.waitForResponse(
      (response) => response.request().method() === 'POST' && /\/api\/v1\/customer\/orders$/.test(response.url()),
    );
    await place.click();
    const response = await refused;
    expect(response.status()).toBe(409);
    expect((await response.json()).errors).toEqual([{ field: 'cart', message: 'MULTI_SELLER_CART' }]);

    await expect(page.getByTestId('checkout-multi-seller')).toBeVisible();
    await expect(place).toBeDisabled();
    await expect(page).toHaveURL(/\/checkout$/);
    expect(await ordersOf(request, customer.token)).toEqual([]);

    // The refusal was expected; nothing else failed.
    expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
    expect(page.networkFailures).toEqual([
      expect.stringMatching(/^POST .*\/api\/v1\/customer\/orders — HTTP 409$/),
    ]);
  });
});

test.describe('a cart from one seller at checkout', () => {
  test('shows no notice and places the order as before', async ({ page, request }) => {
    const drill = await productOf(request, ACCOUNTS.vendor);
    const customer = await freshCustomer(page, request);
    await addToCart(request, customer.token, drill);

    await page.goto('/checkout');
    await settled(page);

    await expect(page.getByTestId('checkout-multi-seller')).toHaveCount(0);
    await expect(page.getByTestId('checkout-seller-group-1')).toHaveCount(0);
    await expect(page.getByText(/you pay on the next\s+one/)).toBeVisible();

    await page.getByRole('button', { name: 'Place order' }).click();
    await expect(page).toHaveURL(/\/orders\/[^/]+\/pay$/, { timeout: 20_000 });

    const orders = await ordersOf(request, customer.token);
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe('PAYMENT_PENDING');
    page.expectClean();
  });
});
