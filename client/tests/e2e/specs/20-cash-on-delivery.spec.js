import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  CASH ON DELIVERY, END TO END
 * ==========================================================================
 *
 * A real customer, a genuinely in-stock retail product, the real placement and
 * the real fulfilment path. What this proves, in the order a mistake would
 * cost:
 *
 *   1. The server decides whether COD is offered — switched off, or above the
 *      ceiling, the option is simply not there.
 *   2. Choosing COD opens NO gateway attempt, confirms the order, and leaves
 *      the money due.
 *   3. The customer cannot make it paid, on any route.
 *   4. Only the order's seller, or an administrator, records the cash — and
 *      only then does it read Paid.
 *
 * Stock and the COD setting are changed through the real seller and admin
 * APIs in this isolated database, and put back afterwards. Orders move through
 * the seller's own fulfilment calls — process, ship, deliver — not by writing
 * a status.
 */

const API = `${API_URL}/api/v1`;
const PLENTY = 50;

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, {
    data: { email: ACCOUNTS[role], password: PASSWORD },
  });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function setCod(request, adminToken, cod) {
  const response = await request.patch(`${API}/admin/settings`, { ...bearer(adminToken), data: { cod } });
  expect(response.status(), 'the admin settings API refused the COD change').toBe(200);
}

/** A retail product the seeded vendor owns, with the stock it started with. */
async function vendorProduct(request, vendorToken) {
  const home = (await (await request.get(`${API}/catalog/home`)).json()).data;
  const stock = await request.get(`${API}/vendor/inventory?limit=100`, bearer(vendorToken));
  const owned = new Map(
    (await stock.json()).data.filter((row) => row.product).map((row) => [row.product.id, row]),
  );
  const product = home.newArrivals.find((item) => {
    const row = owned.get(item.id);
    return row && row.mode === 'SHARED' && row.trackInventory;
  });
  expect(product, 'no tracked retail product owned by the seeded vendor').toBeTruthy();
  return { id: product.id, name: product.name, onHand: owned.get(product.id).buckets.ALL.onHand };
}

async function stockOf(request, vendorToken, productId) {
  const response = await request.get(`${API}/vendor/inventory/${productId}`, bearer(vendorToken));
  return (await response.json()).data.inventory.buckets.ALL;
}

async function setAvailable(request, vendorToken, product, available) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + available, reason: 'E2E COD check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E COD check — restore' },
  });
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

/** Fresh cart, one unit, order placed, landed on its payment page. */
async function placeOrder(page, product) {
  await emptyCart(page);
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
  expect(created.status(), 'an in-stock order was refused').toBe(201);
  const orderId = (await created.json()).data.order.id;
  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/pay$`));
  await settled(page);
  return orderId;
}

/** Choose COD on the payment page and confirm. Answers the order id's COD confirmation. */
async function chooseCod(page) {
  await page.getByRole('radio', { name: /cash on delivery/i }).check();
  const [confirmed] = await Promise.all([
    page.waitForResponse((r) => /\/customer\/orders\/[0-9a-f]{24}\/cod$/.test(new URL(r.url()).pathname)),
    page.getByRole('button', { name: /^continue$/i }).click(),
  ]);
  expect(confirmed.status()).toBe(200);
}

/** Move an order through the seller's real fulfilment: process, ship, deliver. */
async function fulfil(request, vendorToken, orderId) {
  const base = `${API}/vendor/b2b/orders/${orderId}`;
  const step = async (label, promise) => {
    const response = await promise;
    expect(response.status(), `${label}: ${await response.text()}`).toBeLessThan(300);
    return response.json();
  };
  await step('process', request.post(`${base}/process`, { ...bearer(vendorToken), data: {} }));
  await step('ready to ship', request.post(`${base}/ready-to-ship`, { ...bearer(vendorToken), data: {} }));
  const shipment = await step(
    'create shipment',
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `cod-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${shipment.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Test Courier', trackingReference: `COD-${orderId.slice(-6)}` },
    }),
  );
  await step('confirm delivery', request.post(`${base}/confirm-delivery`, { ...bearer(vendorToken), data: {} }));
}

/**
 * Sign out the way a person does, before signing in as somebody else.
 *
 * The shared sign-in fixture clears cookies after loading "/", and the
 * session-restore request that load started can land AFTER the clear and set a
 * fresh cookie — leaving the previous account signed in. Signing out first goes
 * through the real logout, which ends the session on the server, so there is
 * nothing left to restore.
 */
async function signOut(page) {
  await page.getByRole('button', { name: /^sign out$/i }).click();
  await expect(page.getByRole('button', { name: /^sign out$/i })).toHaveCount(0, { timeout: 15_000 });
}

async function adminOrder(request, adminToken, orderId) {
  const response = await request.get(`${API}/admin/orders/${orderId}`, bearer(adminToken));
  return (await response.json()).data.order;
}

/**
 * The seller's own view of their money: the balance and the ledger rows for
 * one order, read through the seller settlement API.
 */
async function sellerSettlement(request, vendorToken, orderNumber) {
  const balance = (await (await request.get(`${API}/vendor/settlements/balance`, bearer(vendorToken))).json()).data;
  const rows = (await (await request.get(`${API}/vendor/settlements?limit=100`, bearer(vendorToken))).json()).data ?? [];
  return {
    total: balance.balance.held + balance.balance.payable,
    recoverable: balance.balance.recoverable,
    feeBasisPoints: balance.terms.b2cFeeBasisPoints,
    rows: rows.filter((row) => row.orderNumber === orderNumber),
  };
}

/**
 * What the platform's commission on this order must be — derived from the
 * order's own lines and the configured retail rate, exactly as settlement
 * derives it (integer paise, rounded half up). Not a number typed in here.
 */
function expectedFee(order, feeBasisPoints) {
  const feeBase = order.items.reduce((sum, item) => sum + item.lineSubtotal, 0) - (order.totals.discountTotal ?? 0);
  return { feeBase, fee: Math.floor((feeBase * feeBasisPoints + 5000) / 10000) };
}

async function paymentsFor(request, adminToken, orderId) {
  const response = await request.get(`${API}/admin/payments?orderId=${orderId}&limit=20`, bearer(adminToken));
  return (await response.json()).data ?? [];
}

test.describe.serial('cash on delivery', () => {
  let adminToken;
  let vendorToken;
  let product;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    product = await vendorProduct(request, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the platform as the other specs expect it: COD off, stock restored.
    const request = await playwright.request.newContext();
    await setCod(request, adminToken, { enabled: false, maxOrderAmount: null });
    await restore(request, vendorToken, product);
    await request.dispose();
  });

  test('COD is offered only when the server says so', async ({ page, signIn, request }) => {
    await setAvailable(request, vendorToken, product, PLENTY);
    await signIn('customer');

    // Off: not offered.
    await setCod(request, adminToken, { enabled: false, maxOrderAmount: null });
    await placeOrder(page, product);
    await expect(page.getByRole('radio', { name: /upi/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /cash on delivery/i })).toHaveCount(0);

    // On: offered.
    await setCod(request, adminToken, { enabled: true, maxOrderAmount: null });
    await page.reload();
    await settled(page);
    await expect(page.getByRole('radio', { name: /cash on delivery/i })).toBeVisible();

    // On, but this order is above the ceiling: not offered.
    await setCod(request, adminToken, { enabled: true, maxOrderAmount: 100 });
    await page.reload();
    await settled(page);
    await expect(page.getByRole('radio', { name: /upi/i })).toBeVisible();
    await expect(page.getByRole('radio', { name: /cash on delivery/i })).toHaveCount(0);

    await setCod(request, adminToken, { enabled: true, maxOrderAmount: null });
    page.expectClean();
  });

  test('a customer places a COD order: confirmed, money due, no gateway, stock committed', async ({
    page,
    signIn,
    request,
  }) => {
    await setAvailable(request, vendorToken, product, PLENTY);
    const before = await stockOf(request, vendorToken, product.id);
    await signIn('customer');

    const gateway = [];
    page.on('request', (req) => {
      const { pathname } = new URL(req.url());
      if (!pathname.startsWith('/api/v1/customer/payments')) return;
      // The page READS this order's attempts, to resume one left open by an
      // earlier visit. A read opens nothing; everything else here would.
      if (req.method() === 'GET' && pathname === '/api/v1/customer/payments') return;
      gateway.push(`${req.method()} ${req.url()}`);
    });

    const orderId = await placeOrder(page, product);
    // Nothing is chosen for the buyer, and Continue waits for a choice.
    await expect(page.getByRole('radio', { name: /cash on delivery/i })).not.toBeChecked();
    await expect(page.getByRole('button', { name: /^continue$/i })).toBeDisabled();

    await chooseCod(page);

    // The confirmation — and no online controls anywhere on it.
    await expect(page.getByText(/order confirmed/i)).toBeVisible();
    await expect(page.locator('#main-content')).toContainText('Cash on Delivery');
    await expect(page.locator('#main-content')).toContainText(/due on delivery/i);
    await expect(page.getByRole('button', { name: /^pay\b|check payment status|try again|cancel payment/i })).toHaveCount(0);
    expect(gateway, 'choosing COD opened a gateway attempt').toEqual([]);

    // Server truth: confirmed, unpaid, one COD payment and nothing else.
    const order = await adminOrder(request, adminToken, orderId);
    expect(order).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PENDING', payment: { method: 'COD', collectedAt: null } });
    const payments = await paymentsFor(request, adminToken, orderId);
    expect(payments.map((p) => [p.method, p.status, p.provider])).toEqual([['COD', 'PENDING', 'cod']]);

    // Stock left the shelf (committed), rather than sitting in a held reservation.
    const after = await stockOf(request, vendorToken, product.id);
    expect(after.onHand).toBe(before.onHand - 1);
    expect(after.reserved).toBe(before.reserved);

    // The order page says what is owed and offers no way to pay online.
    await page.getByRole('link', { name: /view your order/i }).click();
    await settled(page);
    await expect(page.locator('#main-content')).toContainText('Cash on Delivery');
    await expect(page.locator('#main-content')).toContainText(/due on delivery/i);
    await expect(page.getByRole('link', { name: /pay now/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /pay now/i })).toHaveCount(0);

    page.expectClean();
  });

  test('the customer cannot mark cash on delivery paid, by any route', async ({ page, signIn, request }) => {
    await setAvailable(request, vendorToken, product, PLENTY);
    await signIn('customer');
    const orderId = await placeOrder(page, product);
    await chooseCod(page);
    await fulfil(request, vendorToken, orderId);

    const customerToken = await tokenFor(request, 'customer');
    const asCustomer = (url, data = {}) => request.post(url, { ...bearer(customerToken), data });

    expect((await asCustomer(`${API}/vendor/b2b/orders/${orderId}/cod/collect`)).status()).toBe(403);
    expect((await asCustomer(`${API}/admin/orders/${orderId}/cod/collect`)).status()).toBe(403);

    const paymentId = (await paymentsFor(request, adminToken, orderId))[0].id;
    const verify = await asCustomer(`${API}/customer/payments/${paymentId}/verify`, { providerPayload: { outcome: 'PAID' } });
    expect(verify.status()).toBe(409);

    const order = await adminOrder(request, adminToken, orderId);
    expect(order.paymentStatus, 'the customer made a COD order paid').toBe('PENDING');
  });

  test("the order's seller records the cash in their own console, and the customer then sees Paid", async ({
    page,
    signIn,
    request,
  }) => {
    await setAvailable(request, vendorToken, product, PLENTY);
    await signIn('customer');
    const orderId = await placeOrder(page, product);
    await chooseCod(page);
    await fulfil(request, vendorToken, orderId);
    const orderBefore = await adminOrder(request, adminToken, orderId);
    const before = await sellerSettlement(request, vendorToken, orderBefore.orderNumber);
    expect(before.rows, 'the order settled before any cash was collected').toEqual([]);

    // The seller, in the browser.
    await signOut(page);
    await signIn('vendor');
    await page.goto(`/vendor/b2b/orders/${orderId}`);
    await settled(page);
    await expect(page.locator('#main-content')).toContainText(/cash due on delivery/i);

    await page.getByRole('button', { name: /^cash collected$/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(/record the cash as collected/i);
    const [collected] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/vendor/b2b/orders/${orderId}/cod/collect`)),
      dialog.getByRole('button', { name: /^cash collected$/i }).click(),
    ]);
    expect(collected.status()).toBe(200);
    await expect(page.locator('#main-content')).toContainText(/cash collected/i);
    await expect(page.getByRole('button', { name: /^cash collected$/i })).toHaveCount(0);

    // Server truth: PAID exactly once, and the seller's earnings now exist.
    const order = await adminOrder(request, adminToken, orderId);
    expect(order.paymentStatus).toBe('VERIFIED');
    expect(order.payment.collectedAt).toBeTruthy();
    const [payment] = await paymentsFor(request, adminToken, orderId);
    expect(payment.status).toBe('PAID');

    /**
     * THE SELLER KEEPS THE CASH, SO THE LEDGER HOLDS ONLY WHAT THEY OWE.
     *
     * No SELLER_EARNING — crediting the sale proceeds they already collected
     * would pay them twice. One PLATFORM_FEE debit: the commission, charged
     * against their balance.
     */
    expect(order.payment.cashHeldBy).toBe('SELLER');
    const after = await sellerSettlement(request, vendorToken, order.orderNumber);
    const { fee } = expectedFee(order, after.feeBasisPoints);
    expect(fee).toBeGreaterThan(0);
    expect(after.rows.map((row) => [row.type, row.direction, row.amount])).toEqual([
      ['PLATFORM_FEE', 'DEBIT', fee],
    ]);
    expect(after.rows.some((row) => row.type === 'SELLER_EARNING'), 'the seller was credited cash they already hold').toBe(false);
    expect(after.total - before.total, 'the seller balance did not move by exactly the commission').toBe(-fee);

    // A second press is refused, not double-counted — and the ledger does not move.
    const again = await request.post(`${API}/vendor/b2b/orders/${orderId}/cod/collect`, { ...bearer(vendorToken), data: {} });
    expect(again.status()).toBe(409);
    expect((await sellerSettlement(request, vendorToken, order.orderNumber)).rows).toHaveLength(1);

    // The customer now sees it paid.
    await signOut(page);
    await signIn('customer');
    await page.goto(`/orders/${orderId}`);
    await settled(page);
    await expect(page.locator('#main-content')).toContainText('Cash on Delivery');
    await expect(page.locator('#main-content')).toContainText(/payment status:\s*paid/i);

    page.expectClean();
  });

  test('an administrator records the cash from the orders console', async ({ page, signIn, request }) => {
    await setAvailable(request, vendorToken, product, PLENTY);
    await signIn('customer');
    const orderId = await placeOrder(page, product);
    await chooseCod(page);
    await fulfil(request, vendorToken, orderId);
    const orderNumber = (await adminOrder(request, adminToken, orderId)).orderNumber;
    const before = await sellerSettlement(request, vendorToken, orderNumber);

    await signOut(page);
    await signIn('admin');
    await page.goto('/admin/orders');
    await settled(page);
    await page.getByLabel(/order number/i).fill(orderNumber);
    const card = page.locator('#main-content .rounded-card').filter({ hasText: orderNumber });
    await expect(card).toContainText(/COD · cash due/);

    await card.getByRole('button', { name: /^cash collected$/i }).click();
    const dialog = page.getByRole('dialog');
    const [collected] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`/admin/orders/${orderId}/cod/collect`)),
      dialog.getByRole('button', { name: /^cash collected$/i }).click(),
    ]);
    expect(collected.status()).toBe(200);
    await expect(card).toContainText(/COD · collected/);
    await expect(card.getByRole('button', { name: /^cash collected$/i })).toHaveCount(0);

    const order = await adminOrder(request, adminToken, orderId);
    expect(order.paymentStatus).toBe('VERIFIED');
    expect(order.payment.cashHeldBy).toBe('PLATFORM');

    // The platform holds the cash, so the seller settles as for an online payment:
    // their share credited, the commission debited, the net owed to them.
    const after = await sellerSettlement(request, vendorToken, orderNumber);
    const { feeBase, fee } = expectedFee(order, after.feeBasisPoints);
    expect(after.rows.map((row) => [row.type, row.direction, row.amount]).sort()).toEqual(
      [
        ['PLATFORM_FEE', 'DEBIT', fee],
        ['SELLER_EARNING', 'CREDIT', feeBase],
      ].sort(),
    );
    expect(after.total - before.total).toBe(feeBase - fee);
    page.expectClean();
  });
});
