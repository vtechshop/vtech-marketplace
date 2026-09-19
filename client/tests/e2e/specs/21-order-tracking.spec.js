import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { trackingSteps } from '../../../src/features/orders/trackingSteps.js';

/**
 * ==========================================================================
 *  ORDER TRACKING — A PICTURE OF THE EXISTING ORDER, NOTHING MORE
 * ==========================================================================
 *
 * The customer's Order Detail page draws the order's journey from the order's
 * own `status` and `timeline`. These tests move a REAL retail order through the
 * existing flow — the customer pays through the gateway's signed callback, the
 * seller processes, packs and ships it through the seller API, the customer
 * confirms delivery with the page's own button — and after every step compare
 * the page with what the customer order API says at that moment:
 *
 *   - the step marked current is the order's status, labelled as the rest of
 *     the application labels it
 *   - the steps before it are done, the steps after it are not
 *   - every time shown is a time the order's history recorded, and a step the
 *     history has no entry for shows no time
 *   - the existing actions appear exactly when the server says they may
 *   - nothing is written while the page is only being looked at
 *
 * Statuses the retail flow cannot reach from a browser (a dispute, a refund, a
 * return) are covered at the end through the same function the page uses, fed
 * the shapes the server's own state machine produces.
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

/** The application's own label for a status (features/orders/orderStatus.js). */
const LABEL = {
  PENDING: 'Pending',
  PAYMENT_PENDING: 'Payment Pending',
  PAYMENT_VERIFIED: 'Payment Verified',
  CONFIRMED: 'Confirmed',
  PROCESSING: 'Processing',
  PACKED: 'Packed',
  READY_TO_SHIP: 'Ready To Ship',
  SHIPPED: 'Shipped',
  IN_TRANSIT: 'In Transit',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

const FORWARD = [
  'PENDING',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'PROCESSING',
  'PACKED',
  'READY_TO_SHIP',
  'SHIPPED',
  'IN_TRANSIT',
  'DELIVERED',
];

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
  return { id: product.id, onHand: owned.get(product.id).buckets.ALL.onHand };
}

async function setAvailable(request, vendorToken, product, available) {
  const row = (await (await request.get(`${API}/vendor/inventory/${product.id}`, bearer(vendorToken))).json()).data
    .inventory.buckets.ALL;
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: row.reserved + available, reason: 'E2E tracking check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const row = (await (await request.get(`${API}/vendor/inventory/${product.id}`, bearer(vendorToken))).json()).data
    .inventory.buckets.ALL;
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, row.reserved), reason: 'E2E tracking check — restore' },
  });
}

/** A fresh cart, one unit, the order placed through the storefront. Answers the order id. */
async function placeOrder(page, product) {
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
  return (await created.json()).data.order.id;
}

/** The customer order API's view — the one source the page draws from. */
async function customerOrder(request, customerToken, orderId) {
  const response = await request.get(`${API}/customer/orders/${orderId}`, bearer(customerToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}

/** Open the order's page and read the tracking card as it is drawn. */
async function openAndRead(page, orderId) {
  await page.goto(`/orders/${orderId}`);
  await settled(page);
  const card = page.locator('#main-content').getByRole('list', { name: 'Order progress' });
  await expect(card).toBeVisible();

  const steps = await card.locator(':scope > li').evaluateAll((items) =>
    items.map((li) => {
      const title = li.querySelector('p');
      return {
        label: title.childNodes[0].textContent.trim(),
        state: title.querySelector('.sr-only').textContent.replace('—', '').trim(),
        current: li.getAttribute('aria-current') === 'step',
        time: li.querySelector('time')?.getAttribute('datetime') ?? null,
        text: li.textContent,
        top: Math.round(li.getBoundingClientRect().top),
      };
    }),
  );
  const badge = (
    await page
      .locator('#main-content')
      .getByText('Current Status', { exact: true })
      .locator('xpath=following-sibling::span[1]')
      .textContent()
  ).trim();
  return { steps, badge };
}

/**
 * The page against the API: the current step, the done and not-done steps, and
 * every time shown traced to the order's own history.
 */
function expectMatches(read, { order }, { current, done, ahead }) {
  expect(order.status, 'the order is not where this step expected it').toBe(current);
  expect(read.badge, 'the current-status badge').toBe(LABEL[current]);

  const labelsOf = (state) => read.steps.filter((s) => s.state === state).map((s) => s.label);
  expect(labelsOf('current status'), 'the step marked current').toEqual([LABEL[current]]);
  expect(read.steps.filter((s) => s.current).map((s) => s.label)).toEqual([LABEL[current]]);
  expect(labelsOf('completed'), 'the steps shown as done').toEqual(done.map((s) => LABEL[s]));
  expect(labelsOf('not reached yet'), 'the steps shown as ahead').toEqual(ahead.map((s) => LABEL[s]));

  // Times: only from the history, and the latest entry for that status.
  const latest = new Map();
  for (const event of order.timeline) latest.set(event.status, new Date(event.at).toISOString());
  const byLabel = Object.fromEntries(Object.entries(LABEL).map(([status, label]) => [label, status]));
  for (const step of read.steps) {
    const recorded = latest.get(byLabel[step.label]) ?? null;
    expect(step.time, `${step.label}: a time the history does not record`).toBe(recorded);
  }
}

/** The existing actions, exactly where the server's flags put them. */
async function expectActions(page, { canCancel, canConfirmDelivery, order }) {
  const main = page.locator('#main-content');
  await expect(main.getByRole('button', { name: /^cancel order$/i })).toHaveCount(canCancel ? 1 : 0);
  await expect(main.getByRole('button', { name: /^confirm delivery$/i })).toHaveCount(canConfirmDelivery ? 1 : 0);
  await expect(main.getByRole('link', { name: /pay now/i })).toHaveCount(order.status === 'PAYMENT_PENDING' ? 1 : 0);
}

test.describe('customer order tracking follows the existing order', () => {
  let vendorToken;
  let adminToken;
  let customerToken;
  let product;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    vendorToken = await tokenFor(request, 'vendor');
    adminToken = await tokenFor(request, 'admin');
    customerToken = await tokenFor(request, 'customer');
    product = await vendorProduct(request, vendorToken);
    await setAvailable(request, vendorToken, product, 20);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    await restore(request, vendorToken, product);
    await request.dispose();
  });

  test('every stage of a paid, shipped, delivered order', async ({ page, signIn, request }) => {
    test.setTimeout(240_000);
    await signIn('customer');

    // Viewing is reading: nothing but GETs (and the session's own refresh).
    const writes = [];
    let viewing = false;
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (viewing && path.startsWith('/api/') && r.method() !== 'GET' && !path.includes('/auth/')) {
        writes.push(`${r.method()} ${path}`);
      }
    });
    const look = async (orderId) => {
      viewing = true;
      const read = await openAndRead(page, orderId);
      viewing = false;
      return read;
    };

    // 1. Placed — awaiting payment.
    const orderId = await placeOrder(page, product);
    let api = await customerOrder(request, customerToken, orderId);
    let read = await look(orderId);
    expectMatches(read, api, {
      current: 'PAYMENT_PENDING',
      done: ['PENDING'],
      ahead: FORWARD.slice(2),
    });
    // Not every order passes Payment Verified, so it is not promised.
    expect(read.steps.map((s) => s.label)).not.toContain('Payment Verified');
    await expectActions(page, api);

    // 2. Paid — through the gateway's signed callback, as a real payment is.
    await page.goto(`/orders/${orderId}/pay`);
    await settled(page);
    await page.getByRole('radio', { name: /upi/i }).check();
    const [opened] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
      page.getByRole('button', { name: /^continue$/i }).click(),
    ]);
    const paymentId = (await opened.json()).data.payment.paymentId;
    const adminView = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
    const { providerPaymentId, amount } = (await adminView.json()).data.payment;
    const raw = JSON.stringify({
      id: `evt_tracking_${Date.now()}`,
      type: 'payment.captured',
      paymentId: providerPaymentId,
      status: 'PAID',
      amount,
      currency: 'INR',
      reference: 'tracking_ref_001',
    });
    const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
    const delivered = await request.post(`${API}/payments/webhook/mock`, {
      headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
      data: raw,
    });
    expect(delivered.status(), 'the signed webhook was refused').toBe(200);

    api = await customerOrder(request, customerToken, orderId);
    read = await look(orderId);
    expectMatches(read, api, {
      current: 'CONFIRMED',
      done: ['PENDING', 'PAYMENT_PENDING', 'PAYMENT_VERIFIED'],
      ahead: FORWARD.slice(3),
    });
    await expectActions(page, api);

    // 3. The seller starts processing.
    const base = `${API}/vendor/b2b/orders/${orderId}`;
    const seller = async (label, promise) => {
      const response = await promise;
      expect(response.status(), `${label}: ${await response.text()}`).toBeLessThan(300);
      return response.json();
    };
    await seller('process', request.post(`${base}/process`, { ...bearer(vendorToken), data: {} }));
    api = await customerOrder(request, customerToken, orderId);
    read = await look(orderId);
    expectMatches(read, api, {
      current: 'PROCESSING',
      done: ['PENDING', 'PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'CONFIRMED'],
      ahead: FORWARD.slice(4),
    });
    await expectActions(page, api);

    // 4. Packed and ready — the seller's one action walks both statuses.
    await seller('ready to ship', request.post(`${base}/ready-to-ship`, { ...bearer(vendorToken), data: {} }));
    api = await customerOrder(request, customerToken, orderId);
    read = await look(orderId);
    expectMatches(read, api, {
      current: 'READY_TO_SHIP',
      done: ['PENDING', 'PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'CONFIRMED', 'PROCESSING', 'PACKED'],
      ahead: FORWARD.slice(6),
    });
    await expectActions(page, api);

    // 5. Shipped. The carrier appears only as the history's own dispatch note;
    //    the tracking reference is not in the customer's order data, so it is
    //    nowhere on the page.
    const trackingReference = `TRK-${orderId.slice(-6)}`;
    const shipment = await seller(
      'create shipment',
      request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `track-ship-${orderId}` } }),
    );
    await seller(
      'mark shipped',
      request.post(`${base}/shipments/${shipment.data.shipment.id}/ship`, {
        ...bearer(vendorToken),
        data: { carrier: 'Tracking Test Courier', trackingReference },
      }),
    );
    api = await customerOrder(request, customerToken, orderId);
    read = await look(orderId);
    expectMatches(read, api, {
      current: 'SHIPPED',
      done: ['PENDING', 'PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'CONFIRMED', 'PROCESSING', 'PACKED', 'READY_TO_SHIP'],
      ahead: ['IN_TRANSIT', 'DELIVERED'],
    });
    const shipped = read.steps.find((s) => s.label === 'Shipped');
    const note = api.order.timeline.findLast((e) => e.status === 'SHIPPED').note;
    expect(shipped.text, 'the dispatch note recorded on the order').toContain(note);
    await expect(page.locator('#main-content')).not.toContainText(trackingReference);
    await expectActions(page, api);

    // 6. Delivered — with the page's own, existing Confirm delivery button.
    await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/customer/orders/${orderId}/confirm-delivery` && r.request().method() === 'POST'),
      page.locator('#main-content').getByRole('button', { name: /^confirm delivery$/i }).click(),
    ]);
    api = await customerOrder(request, customerToken, orderId);
    read = await look(orderId);
    expectMatches(read, api, {
      current: 'DELIVERED',
      done: ['PENDING', 'PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'CONFIRMED', 'PROCESSING', 'PACKED', 'READY_TO_SHIP', 'SHIPPED', 'IN_TRANSIT'],
      ahead: [],
    });
    await expectActions(page, api);

    expect(writes, 'looking at the order wrote to the server').toEqual([]);
    page.expectClean();
  });

  test('a cancelled order ends at Cancelled, with nothing ahead of it', async ({ page, signIn, request }) => {
    await signIn('customer');
    const orderId = await placeOrder(page, product);

    await page.goto(`/orders/${orderId}`);
    await settled(page);
    // The existing cancel, through its existing confirmation.
    await page.locator('#main-content').getByRole('button', { name: /^cancel order$/i }).click();
    await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/customer/orders/${orderId}/cancel`),
      page.getByRole('dialog').getByRole('button', { name: /^cancel order$/i }).click(),
    ]);

    const api = await customerOrder(request, customerToken, orderId);
    const read = await openAndRead(page, orderId);
    expectMatches(read, api, { current: 'CANCELLED', done: ['PENDING', 'PAYMENT_PENDING'], ahead: [] });
    await expectActions(page, api);
    page.expectClean();
  });

  test('vertical on a phone, horizontal on a desktop, and never wider than the screen', async ({
    page,
    signIn,
  }) => {
    await signIn('customer');
    const orderId = await placeOrder(page, product);

    for (const width of [320, 390, 768, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      const read = await openAndRead(page, orderId);
      const tops = read.steps.map((s) => s.top);

      if (width >= 1280) {
        expect(new Set(tops).size, `at ${width}px the steps are not one row`).toBe(1);
      } else {
        expect(tops.every((top, i) => i === 0 || top > tops[i - 1]), `at ${width}px the steps are not stacked`).toBe(true);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `at ${width}px the page scrolls sideways`).toBeLessThanOrEqual(1);
    }
    page.expectClean();
  });
});

/**
 * The statuses a retail order cannot reach from a browser, through the same
 * function the page draws with, fed the histories the state machine produces.
 */
test.describe('tracking steps for the other existing statuses', () => {
  const at = (minute) => new Date(Date.UTC(2026, 8, 1, 10, minute)).toISOString();
  const history = (...statuses) => statuses.map((status, i) => ({ status, at: at(i), note: null }));
  const shape = (steps) => steps.map((s) => `${s.status}:${s.state}`);

  test('cash on delivery: no Payment Verified step, because the order never had one', () => {
    const steps = trackingSteps({
      status: 'CONFIRMED',
      timeline: history('PENDING', 'PAYMENT_PENDING', 'CONFIRMED'),
    });
    expect(shape(steps)).toEqual([
      'PENDING:complete',
      'PAYMENT_PENDING:complete',
      'CONFIRMED:current',
      'PROCESSING:upcoming',
      'PACKED:upcoming',
      'READY_TO_SHIP:upcoming',
      'SHIPPED:upcoming',
      'IN_TRANSIT:upcoming',
      'DELIVERED:upcoming',
    ]);
  });

  test('a dispute raised in transit ends the track at Disputed', () => {
    const steps = trackingSteps({
      status: 'DISPUTED',
      timeline: history('PENDING', 'PAYMENT_PENDING', 'CONFIRMED', 'PROCESSING', 'PACKED', 'READY_TO_SHIP', 'SHIPPED', 'DISPUTED'),
    });
    expect(shape(steps).slice(-2)).toEqual(['SHIPPED:complete', 'DISPUTED:current']);
    expect(steps.some((s) => s.state === 'upcoming')).toBe(false);
    expect(steps.at(-1)).toMatchObject({ offTrack: true, at: at(7) });
  });

  test('a refund request, a return and a refund follow a delivered order', () => {
    const delivered = ['PENDING', 'PAYMENT_PENDING', 'CONFIRMED', 'PROCESSING', 'PACKED', 'READY_TO_SHIP', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED'];
    for (const branch of [['REFUND_REQUESTED'], ['RETURNED'], ['REFUND_REQUESTED', 'REFUNDED'], ['RETURNED', 'REFUNDED']]) {
      const status = branch.at(-1);
      const steps = trackingSteps({ status, timeline: history(...delivered, ...branch) });
      expect(shape(steps).at(-2), `${branch.join(' → ')}`).toBe('DELIVERED:complete');
      expect(shape(steps).at(-1)).toBe(`${status}:current`);
      expect(steps.filter((s) => s.state === 'complete')).toHaveLength(delivered.length);
    }
  });

  test('back on the track after a dispute, the order is simply delivered again', () => {
    const steps = trackingSteps({
      status: 'DELIVERED',
      timeline: history('PENDING', 'PAYMENT_PENDING', 'CONFIRMED', 'PROCESSING', 'PACKED', 'READY_TO_SHIP', 'SHIPPED', 'DISPUTED', 'DELIVERED'),
    });
    expect(shape(steps).at(-1)).toBe('DELIVERED:current');
    expect(steps.map((s) => s.status)).not.toContain('DISPUTED');
  });

  test('no time is invented: a step without a history entry has none', () => {
    const steps = trackingSteps({ status: 'PROCESSING', timeline: [{ status: 'PROCESSING', at: at(5), note: 'Processing started' }] });
    for (const step of steps) {
      if (step.status === 'PROCESSING') expect(step).toMatchObject({ at: at(5), note: 'Processing started' });
      else expect(step).toMatchObject({ at: null, note: null });
    }
  });

  test('a status entered twice shows its latest time', () => {
    const steps = trackingSteps({
      status: 'DELIVERED',
      timeline: [...history('PENDING', 'PAYMENT_PENDING', 'CONFIRMED', 'PROCESSING', 'PACKED', 'READY_TO_SHIP', 'SHIPPED', 'IN_TRANSIT', 'DELIVERED'), { status: 'DISPUTED', at: at(20) }, { status: 'DELIVERED', at: at(30) }],
    });
    expect(steps.find((s) => s.status === 'DELIVERED').at).toBe(at(30));
  });
});
