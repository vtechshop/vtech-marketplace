import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { formatIndianDate } from '../../../src/features/replacements/replacementDisplay.js';

/**
 * ==========================================================================
 *  RETAIL REPLACEMENT REQUESTS — THE 7-DAY WINDOW, ON THE WEBSITE
 * ==========================================================================
 *
 * One real retail order, delivered through the existing flow (the customer's
 * own API places it, the gateway's signed callback pays it, the seller's own
 * fulfilment calls ship and deliver it — as 21, 48 and 61 do), then:
 *
 *   - the customer sees "Request replacement" and the window's end, sends a
 *     request from the order page (no photos: storage is off in this stack),
 *     and the line then shows the request's status;
 *   - the same line cannot be requested again;
 *   - an order that is not delivered offers no button;
 *   - the seller finds it on the desk and moves it Requested → Under review →
 *     Approved; a rejection without a reason is stopped before it is sent;
 *   - another seller is told it does not exist;
 *   - the administrator sees it, and an override without a note is stopped;
 *   - the customer reads the new status and the notes;
 *   - every notification link the server built opens the right page.
 *
 * The server is the authority for all of it (server/tests/integration/
 * replacementRequests.api.test.js). This proves the screens say what it says.
 * The one stubbed answer is the concurrent-change 409, which cannot be raced
 * reliably from a browser.
 */

test.describe.configure({ mode: 'serial' });

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const main = (page) => page.locator('#main-content');
const dialog = (page) => page.getByRole('dialog');

const DESCRIPTION = 'The glass jar arrived cracked along the side and is leaking.';
const SELLER_NOTE = 'Please keep the original packaging; our courier will collect it.';
const ADMIN_NOTE = 'Courier pickup booked by the support team.';

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, {
    data: { email: ACCOUNTS[role], password: PASSWORD },
  });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

/** A tracked retail product the seeded vendor owns, with the stock it started with. */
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
    data: { setTo: reserved + available, reason: 'E2E replacement requests' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E replacement requests — restore' },
  });
}

/** The customer's own cart, address and order, over the customer's own API. */
async function placeOrderAsCustomer(request, customerToken, product, quantity) {
  await request.delete(`${API}/customer/cart`, bearer(customerToken));
  const added = await request.post(`${API}/customer/cart/items`, {
    ...bearer(customerToken),
    data: { productId: product.id, quantity },
  });
  expect(added.status(), await added.text()).toBe(201);
  const summary = await request.get(`${API}/customer/orders/checkout-summary`, bearer(customerToken));
  const { addresses } = (await summary.json()).data;
  const address = addresses.find((a) => a.isDefault) ?? addresses[0];
  expect(address, 'the seeded customer has no delivery address').toBeTruthy();
  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(customerToken),
    data: { shippingAddressId: address.id },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  return (await placed.json()).data.order.id;
}

/** The customer opens a UPI attempt; the gateway confirms it, signed. */
async function payAtGateway(request, { customerToken, adminToken }, orderId) {
  const attempt = await request.post(`${API}/customer/payments`, {
    ...bearer(customerToken),
    data: { orderId, method: 'UPI', idempotencyKey: `replacement-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  expect(attempt.status(), await attempt.text()).toBeLessThan(400);
  const { paymentId } = (await attempt.json()).data.payment;
  const adminView = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  const { providerPaymentId, amount } = (await adminView.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_replacement_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'replacement_ref',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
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
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `replacement-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${shipment.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Test Courier', trackingReference: `RPL-${orderId.slice(-6)}` },
    }),
  );
  await step('confirm delivery', request.post(`${base}/confirm-delivery`, { ...bearer(vendorToken), data: {} }));
}

async function customerOrder(request, customerToken, orderId) {
  const response = await request.get(`${API}/customer/orders/${orderId}`, bearer(customerToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}

/** Every API write the page sends, so a blocked form can be shown to have sent nothing. */
function recordWrites(page, pattern) {
  const writes = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() === 'POST' && pattern.test(pathname)) writes.push(pathname);
  });
  return writes;
}

test.describe('retail replacement requests on the website', () => {
  let tokens;
  let product;
  let orderId;
  let itemId;
  let replacementId;
  let requestNumber;

  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    const request = await playwright.request.newContext();
    tokens = {
      vendor: await tokenFor(request, 'vendor'),
      vendorB: await tokenFor(request, 'vendorB'),
      admin: await tokenFor(request, 'admin'),
      customer: await tokenFor(request, 'customer'),
    };
    product = await vendorProduct(request, tokens.vendor);
    await setAvailable(request, tokens.vendor, product, 20);

    // Two units, so the form offers a quantity.
    orderId = await placeOrderAsCustomer(request, tokens.customer, product, 2);
    await payAtGateway(request, { customerToken: tokens.customer, adminToken: tokens.admin }, orderId);
    await fulfil(request, tokens.vendor, orderId);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    await restore(request, tokens.vendor, product);
    await request.dispose();
  });

  test('a customer with a delivered order sees the window, sends a request and then sees its status', async ({
    page,
    signIn,
    request,
  }) => {
    const before = await customerOrder(request, tokens.customer, orderId);
    expect(before.order.status).toBe('DELIVERED');
    expect(before.replacement).toMatchObject({ eligibleNow: true, notAllowedReason: null });
    expect(before.replacement.photoUpload.available, 'storage is off in this stack').toBe(false);
    itemId = before.order.items[0].id;
    expect(before.replacement.items[0]).toMatchObject({ itemId, canRequest: true, requestId: null });

    await signIn('customer');
    const writes = recordWrites(page, /\/replacements$/);
    await page.goto(`/orders/${orderId}`);
    await settled(page);

    // The button, and the server's deadline as a day in India.
    const until = `Replacement available until ${formatIndianDate(before.replacement.windowEndsAt)}`;
    await expect(main(page).getByTestId('replacement-window')).toHaveText(until);
    await main(page).getByRole('button', { name: 'Request replacement' }).click();

    const form = dialog(page);
    await expect(form.getByRole('heading', { name: 'Request replacement' })).toBeVisible();
    await expect(form.getByTestId('replacement-item-name')).toHaveText(before.order.items[0].name);
    await expect(form.getByText('Photo upload is not available yet. You can still send your request without photos.')).toBeVisible();
    await expect(form.getByRole('link', { name: 'Return & Replacement Policy' })).toHaveAttribute(
      'href',
      '/return-replacement-policy',
    );
    // Two ordered: a quantity from 1 to 2.
    const quantity = form.getByLabel(/^Quantity/);
    await expect(quantity.locator('option')).toHaveText(['1', '2']);

    // Nothing chosen: said at the fields, and nothing is sent.
    await form.getByRole('button', { name: 'Send request' }).click();
    await expect(form.getByRole('alert').filter({ hasText: 'Choose a reason' })).toBeVisible();
    await expect(form.getByText('Description is required')).toBeVisible();
    await form.getByLabel(/^Reason/).selectOption('DAMAGED');
    await form.getByLabel(/^Description/).fill('Cracked');
    await form.getByRole('button', { name: 'Send request' }).click();
    await expect(form.getByText('Description must be at least 10 characters')).toBeVisible();
    expect(writes, 'an invalid form was sent').toEqual([]);

    await form.getByLabel(/^Description/).fill(DESCRIPTION);
    await quantity.selectOption('1');
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/v1/customer/orders/${orderId}/replacements` && r.request().method() === 'POST',
      ),
      form.getByRole('button', { name: 'Send request' }).click(),
    ]);
    expect(created.status(), await created.text()).toBe(201);
    const sent = (await created.json()).data.replacement;
    expect(sent).toMatchObject({ status: 'REQUESTED', quantity: 1, reason: 'DAMAGED', description: DESCRIPTION, evidence: [] });
    replacementId = sent.id;
    requestNumber = sent.requestNumber;

    await expect(dialog(page)).toHaveCount(0);
    await expect(main(page).getByTestId('replacement-sent')).toHaveText(
      'Replacement request sent. The seller will review it.',
    );
    // The line now shows the request, not the button.
    const line = main(page).getByTestId('replacement-line-status');
    await expect(line).toContainText('Requested');
    await expect(main(page).getByRole('button', { name: 'Request replacement' })).toHaveCount(0);

    await line.getByRole('link', { name: 'View request' }).click();
    await expect(page).toHaveURL(new RegExp(`/account/replacements/${replacementId}$`));
    await expect(main(page).getByRole('heading', { level: 1, name: requestNumber })).toBeVisible();
    await expect(main(page).getByTestId('replacement-status')).toHaveText('Requested');
    await expect(main(page).getByTestId('replacement-description')).toHaveText(DESCRIPTION);
    await expect(main(page).getByText('Damaged', { exact: true })).toBeVisible();
    await expect(main(page).getByRole('list', { name: 'Replacement history' }).locator('li')).toHaveCount(1);
    page.expectClean();
  });

  test('the same line cannot be requested a second time', async ({ page, signIn, request }) => {
    const again = await request.post(`${API}/customer/orders/${orderId}/replacements`, {
      ...bearer(tokens.customer),
      data: { itemId, quantity: 1, reason: 'OTHER', description: 'Asking a second time for the same jar.' },
    });
    expect(again.status()).toBe(409);
    expect((await again.json()).code).toBe('REPLACEMENT_ALREADY_REQUESTED');

    const now = await customerOrder(request, tokens.customer, orderId);
    expect(now.replacement.items[0]).toMatchObject({
      canRequest: false,
      requestId: replacementId,
      status: 'REQUESTED',
      notAllowedReason: 'ALREADY_REQUESTED',
    });

    await signIn('customer');
    await page.goto(`/orders/${orderId}`);
    await settled(page);
    await expect(main(page).getByTestId('replacement-line-status')).toContainText('Requested');
    await expect(main(page).getByRole('button', { name: 'Request replacement' })).toHaveCount(0);
    page.expectClean();
  });

  test('a request sent from a page that is out of date is refused at the item, in words', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(150_000);
    const other = await placeOrderAsCustomer(request, tokens.customer, product, 1);
    await payAtGateway(request, { customerToken: tokens.customer, adminToken: tokens.admin }, other);
    await fulfil(request, tokens.vendor, other);
    const { order } = await customerOrder(request, tokens.customer, other);

    await signIn('customer');
    await page.goto(`/orders/${other}`);
    await settled(page);
    await main(page).getByRole('button', { name: 'Request replacement' }).click();
    const form = dialog(page);
    // One unit ordered: no quantity to choose.
    await expect(form.getByLabel(/^Quantity/)).toHaveCount(0);
    await form.getByLabel(/^Reason/).selectOption('WRONG_ITEM');
    await form.getByLabel(/^Description/).fill('A different jar was delivered to me.');

    // Meanwhile the same line is requested elsewhere (another tab, the app).
    const elsewhere = await request.post(`${API}/customer/orders/${other}/replacements`, {
      ...bearer(tokens.customer),
      data: { itemId: order.items[0].id, quantity: 1, reason: 'WRONG_ITEM', description: 'Sent from the phone app first.' },
    });
    expect(elsewhere.status()).toBe(201);

    const [refused] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/customer/orders/${other}/replacements` && r.request().method() === 'POST'),
      form.getByRole('button', { name: 'Send request' }).click(),
    ]);
    expect(refused.status()).toBe(409);
    await expect(form.getByTestId('replacement-form-error')).toHaveText(
      'A replacement has already been requested for this item.',
    );
    expect(page.consoleErrors).toEqual([]);
  });

  test('an order that is not delivered offers no replacement', async ({ page, signIn, request }) => {
    const pending = await placeOrderAsCustomer(request, tokens.customer, product, 1);
    const view = await customerOrder(request, tokens.customer, pending);
    expect(view.replacement).toMatchObject({ eligibleNow: false, notAllowedReason: 'NOT_DELIVERED', windowEndsAt: null });

    await signIn('customer');
    await page.goto(`/orders/${pending}`);
    await settled(page);
    await expect(main(page).getByRole('button', { name: 'Request replacement' })).toHaveCount(0);
    await expect(main(page).getByTestId('replacement-window')).toHaveCount(0);
    await expect(main(page).getByTestId('replacement-not-allowed')).toHaveText(
      'A replacement can only be requested after the order has been delivered.',
    );
    page.expectClean();

    // Leave nothing reserved for the specs after this one.
    await request.post(`${API}/customer/orders/${pending}/cancel`, { ...bearer(tokens.customer), data: {} });
  });

  test('the seller reviews and approves it from the desk; a rejection needs a reason', async ({ page, signIn }) => {
    await signIn('vendor');
    const writes = recordWrites(page, /\/vendor\/replacements\/[0-9a-f]{24}\/status$/);

    // The seller's way in: the Retail card on the seller home.
    await page.goto('/vendor/dashboard');
    await settled(page);
    await main(page).getByRole('link', { name: 'Replacements' }).click();
    await expect(page).toHaveURL(/\/vendor\/replacements$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Replacements' })).toBeVisible();

    // The status filter narrows the list on the server.
    await main(page).getByLabel('Status').selectOption('REQUESTED');
    await expect(main(page).getByRole('link', { name: requestNumber })).toBeVisible();
    await main(page).getByLabel('Status').selectOption('COMPLETED');
    await expect(main(page).getByRole('link', { name: requestNumber })).toHaveCount(0);
    await main(page).getByLabel('Status').selectOption('');
    await main(page).getByRole('link', { name: requestNumber }).click();
    await expect(page).toHaveURL(new RegExp(`/vendor/replacements/${replacementId}$`));

    await expect(main(page).getByTestId('replacement-status')).toHaveText('Requested');
    await expect(main(page).getByTestId('replacement-description')).toHaveText(DESCRIPTION);
    await expect(main(page).getByText('No photos were attached.')).toBeVisible();
    await expect(main(page).getByRole('link', { name: 'Open the order' })).toHaveAttribute('href', `/vendor/b2b/orders/${orderId}`);
    const actions = main(page).getByRole('button', { name: /^(Mark under review|Approve|Reject)$/ });
    await expect(actions).toHaveText(['Mark under review', 'Approve', 'Reject']);

    // Reject without a reason: stopped here, nothing sent.
    await main(page).getByRole('button', { name: 'Reject' }).click();
    await dialog(page).getByRole('button', { name: 'Reject' }).click();
    await expect(dialog(page).getByText('Give a reason for rejecting (at least 5 characters)')).toBeVisible();
    expect(writes).toEqual([]);
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);

    // Requested → Under review.
    await main(page).getByRole('button', { name: 'Mark under review' }).click();
    const [reviewed] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/vendor/replacements/${replacementId}/status`)),
      dialog(page).getByRole('button', { name: 'Mark under review' }).click(),
    ]);
    expect(reviewed.status()).toBe(200);
    await expect(main(page).getByTestId('replacement-status')).toHaveText('Under review');
    await expect(main(page).getByRole('button', { name: /^(Mark under review|Approve|Reject)$/ })).toHaveText(['Approve', 'Reject']);

    // Under review → Approved, with a note for the customer.
    await main(page).getByRole('button', { name: 'Approve' }).click();
    await dialog(page).getByLabel(/^Note to the customer/).fill(SELLER_NOTE);
    const [approved] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/vendor/replacements/${replacementId}/status`)),
      dialog(page).getByRole('button', { name: 'Approve' }).click(),
    ]);
    expect(approved.status()).toBe(200);
    await expect(main(page).getByTestId('replacement-status')).toHaveText('Approved');
    await expect(main(page).getByTestId('replacement-action-notice')).toHaveText('Status changed to Approved.');
    await expect(
      main(page).getByRole('button', { name: /^(Mark pickup scheduled|Mark replacement dispatched|Reject)$/ }),
    ).toHaveText(['Mark pickup scheduled', 'Mark replacement dispatched']);
    await expect(main(page).getByRole('list', { name: 'Replacement history' })).toContainText(SELLER_NOTE);
    expect(writes).toHaveLength(2);
    page.expectClean();
  });

  test('another seller is told the request does not exist', async ({ page, signIn, request }) => {
    const direct = await request.get(`${API}/vendor/replacements/${replacementId}`, bearer(tokens.vendorB));
    expect(direct.status()).toBe(404);
    const theirs = await (await request.get(`${API}/vendor/replacements?limit=50`, bearer(tokens.vendorB))).json();
    expect(theirs.data.map((r) => r.id)).not.toContain(replacementId);

    await signIn('vendorB');
    await page.goto(`/vendor/replacements/${replacementId}`);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Replacement request not found' })).toBeVisible();
    await expect(main(page)).not.toContainText(DESCRIPTION);
    await expect(main(page)).not.toContainText(requestNumber);
    expect(page.consoleErrors).toEqual([]);
  });

  test('the administrator sees it, and an override without a note is stopped', async ({ page, signIn, request }) => {
    // The server refuses it too.
    const bare = await request.post(`${API}/admin/replacements/${replacementId}/status`, {
      ...bearer(tokens.admin),
      data: { status: 'PICKUP_SCHEDULED' },
    });
    expect(bare.status()).toBe(422);
    expect((await bare.json()).errors.map((e) => e.field)).toContain('body.note');

    await signIn('admin');
    const writes = recordWrites(page, /\/admin\/replacements\/[0-9a-f]{24}\/status$/);
    await page.goto('/admin/dashboard');
    await settled(page);
    await page.getByRole('link', { name: 'Replacements' }).first().click();
    await expect(page).toHaveURL(/\/admin\/replacements$/);
    await main(page).getByLabel('Status').selectOption('APPROVED');
    await main(page).getByRole('link', { name: requestNumber }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/replacements/${replacementId}$`));

    await expect(main(page).getByTestId('replacement-status')).toHaveText('Approved');
    await expect(main(page).getByRole('heading', { name: 'Override status' })).toBeVisible();
    // The admin's moves from Approved include the override to Reject.
    await expect(
      main(page).getByRole('button', { name: /^(Mark pickup scheduled|Mark replacement dispatched|Reject)$/ }),
    ).toHaveText(['Mark pickup scheduled', 'Mark replacement dispatched', 'Reject']);

    await main(page).getByRole('button', { name: 'Mark pickup scheduled' }).click();
    await dialog(page).getByRole('button', { name: 'Mark pickup scheduled' }).click();
    await expect(dialog(page).getByText('Note is required')).toBeVisible();
    await dialog(page).getByLabel(/^Override note/).fill('ok');
    await dialog(page).getByRole('button', { name: 'Mark pickup scheduled' }).click();
    await expect(dialog(page).getByText('Note must be at least 5 characters')).toBeVisible();
    expect(writes, 'an override without a note was sent').toEqual([]);

    await dialog(page).getByLabel(/^Override note/).fill(ADMIN_NOTE);
    const [moved] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/admin/replacements/${replacementId}/status`)),
      dialog(page).getByRole('button', { name: 'Mark pickup scheduled' }).click(),
    ]);
    expect(moved.status()).toBe(200);
    await expect(main(page).getByTestId('replacement-status')).toHaveText('Pickup scheduled');
    await expect(main(page).getByRole('list', { name: 'Replacement history' })).toContainText(ADMIN_NOTE);
    page.expectClean();
  });

  test('a change made by someone else at the same moment is said, and the request is read again', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await page.goto(`/vendor/replacements/${replacementId}`);
    await settled(page);
    await expect(main(page).getByTestId('replacement-status')).toHaveText('Pickup scheduled');

    // Cannot be raced reliably from a browser: the server's answer, as documented.
    await page.route(`**/api/v1/vendor/replacements/${replacementId}/status`, (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          code: 'REPLACEMENT_CHANGED_CONCURRENTLY',
          message: 'This replacement request was just changed by someone else. Reload it and try again.',
        }),
      }),
    );
    await main(page).getByRole('button', { name: 'Mark replacement dispatched' }).click();
    const [reread] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/v1/vendor/replacements/${replacementId}` && r.request().method() === 'GET',
      ),
      dialog(page).getByRole('button', { name: 'Mark replacement dispatched' }).click(),
    ]);
    expect(reread.status()).toBe(200);
    await expect(dialog(page)).toHaveCount(0);
    await expect(main(page).getByTestId('replacement-action-notice')).toHaveText(
      'This request was just updated by someone else. Refreshing…',
    );
    // Nothing moved.
    await expect(main(page).getByTestId('replacement-status')).toHaveText('Pickup scheduled');
    expect(page.consoleErrors).toEqual([]);
  });

  test('the customer reads the new status and the notes, and every notification link opens its page', async ({
    page,
    signIn,
    request,
  }) => {
    await signIn('customer');
    await page.goto(`/orders/${orderId}`);
    await settled(page);
    await expect(main(page).getByTestId('replacement-line-status')).toContainText('Pickup scheduled');

    // "My replacement requests", from the orders list.
    await page.goto('/orders');
    await settled(page);
    await main(page).getByRole('link', { name: 'Replacement requests' }).click();
    await expect(page).toHaveURL(/\/account\/replacements$/);
    const row = main(page).getByRole('listitem').filter({ hasText: requestNumber });
    await expect(row).toContainText('Pickup scheduled');
    await row.getByRole('link', { name: requestNumber }).click();

    await expect(main(page).getByTestId('replacement-status')).toHaveText('Pickup scheduled');
    const history = main(page).getByRole('list', { name: 'Replacement history' });
    await expect(history.locator('li')).toHaveCount(4);
    await expect(history).toContainText(SELLER_NOTE);
    await expect(history).toContainText(ADMIN_NOTE);
    await expect(main(page).getByRole('link', { name: 'View order' })).toHaveAttribute('href', `/orders/${orderId}`);
    page.expectClean();

    // The links the server put on the notifications, each opened as a person would.
    const linksIn = async (scope, token) => {
      const body = await (await request.get(`${API}/${scope}/notifications?limit=50`, bearer(token))).json();
      return (body.data ?? []).map((n) => n.link);
    };
    await expect.poll(() => linksIn('customer', tokens.customer), { message: 'the customer was not told' }).toContain(
      `/orders/${orderId}`,
    );
    await expect.poll(() => linksIn('vendor', tokens.vendor), { message: 'the seller was not told' }).toContain(
      `/vendor/replacements/${replacementId}`,
    );
    await expect.poll(() => linksIn('admin', tokens.admin), { message: 'the administrators were not told' }).toContain(
      `/admin/replacements/${replacementId}`,
    );

    await page.goto(`/orders/${orderId}`);
    await expect(main(page).getByTestId('replacement-line-status')).toBeVisible();

    await signIn('vendor');
    await page.goto(`/vendor/replacements/${replacementId}`);
    await expect(main(page).getByRole('heading', { level: 1, name: requestNumber })).toBeVisible();

    await signIn('admin');
    await page.goto(`/admin/replacements/${replacementId}`);
    await expect(main(page).getByRole('heading', { level: 1, name: requestNumber })).toBeVisible();
    page.expectClean();
  });
});
