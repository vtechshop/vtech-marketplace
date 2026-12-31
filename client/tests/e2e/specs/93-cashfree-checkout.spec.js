import crypto from 'node:crypto';
import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  CASHFREE CHECKOUT ON THE PAYMENT PAGE — a multi-seller checkout paid once
 * ==========================================================================
 *
 * WHAT IS REAL AND WHAT IS STAGED
 * -------------------------------
 * Real: the customer, the sellers' products, the cart, the CHECKOUT with one
 * order per seller (or, for the regression, one order), and every payment
 * attempt — opened, read, verified and settled by the real server. The stack
 * runs the MOCK provider, so the money is moved the way spec 92 moves it: a
 * signed webhook for the checkout's ONE gateway payment.
 *
 * Staged, in the browser only:
 *   - each payment the server returns is shown to the page as a CASHFREE
 *     attempt, with the `checkout` block the Cashfree provider sends —
 *     `{ gateway, mode, paymentSessionId, orderId, amount }` for the GROUP
 *     (`vt_<paymentGroupId>`), exactly as `checkoutFor` builds it;
 *   - `paymentRecovery` — the decision a Cashfree server makes about an open
 *     gateway attempt (held until the gateway has answered). Each spec states
 *     it, as spec 73 does; the server proves the decision itself;
 *   - "verify" while Cashfree has not captured: the answer Cashfree's provider
 *     gives (`verified: false`), with the real payment unchanged;
 *   - `https://sdk.cashfree.com/js/v3/cashfree.js` — a stub that records what
 *     it was opened with and lets the spec play the buyer. EVERY other request
 *     to a cashfree.com host is refused, so nothing here can reach Cashfree.
 *
 * The Easy Split itself — who is paid what — is server-side and proved there
 * (server/tests/integration/easySplitCheckout.api.test.js). This spec proves
 * the PAGE opens the one session it was given, tells the buyer nothing about
 * the split, and lets only the server say "paid".
 */

const API = `${API_URL}/api/v1`;
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const SDK = 'https://sdk.cashfree.com/js/v3/cashfree.js';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

/** Cashfree's SDK, as far as the page uses it — and a remote control for the spec. */
const SDK_STUB = `
(function () {
  var state = { inits: [], calls: [] };
  var pending = null;
  window.__cf = state;
  window.Cashfree = function (options) {
    state.inits.push({ mode: options && options.mode });
    return {
      checkout: function (o) {
        state.calls.push({ paymentSessionId: o.paymentSessionId, redirectTarget: o.redirectTarget, keys: Object.keys(o).sort() });
        return new Promise(function (resolve) { pending = resolve; });
      }
    };
  };
  window.__cfFinish = function () { var r = pending; pending = null; if (r) r({ paymentDetails: { paymentMessage: 'Payment finished. Check status.' } }); };
  window.__cfClose = function () { var r = pending; pending = null; if (r) r({ error: { code: 'payment_aborted', message: 'User closed the popup' } }); };
})();
`;

/* ========================================================================== *
 * The real accounts, products and checkout
 * ========================================================================== */

async function tokenFor(request, email) {
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.status(), `${email} could not sign in over the API`).toBe(200);
  return (await login.json()).data.accessToken;
}

async function setSwitch(request, enabled) {
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const response = await request.patch(`${API}/admin/features/multiSellerCheckout`, { ...bearer(admin), data: { enabled } });
  expect(response.ok(), await response.text()).toBe(true);
}

/** One seller's published, stock-tracked retail product with stock to sell (as specs 65 and 92). */
async function productOf(request, vendorEmail, { quantity = 3 } = {}) {
  const auth = bearer(await tokenFor(request, vendorEmail));
  const rows = (await (await request.get(`${API}/vendor/inventory?limit=100`, auth)).json()).data;
  const [row] = rows
    .filter(
      (entry) =>
        entry.product?.status === 'PUBLISHED'
        && entry.product.channels.includes('B2C')
        && entry.mode === 'SHARED'
        && entry.trackInventory,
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
  const email = `e2e.cashfree.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Cash', lastName: 'Free', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const token = await tokenFor(request, email);
  const address = await request.post(`${API}/customer/addresses`, {
    ...bearer(token),
    data: {
      label: 'Home', type: 'HOME', recipientName: 'Cash Free', recipientPhone: '+91 98765 43210',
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

  return { email, token, addressId: (await address.json()).data.address.id };
}

async function addToCart(request, token, product) {
  const added = await request.post(`${API}/customer/cart/items`, { ...bearer(token), data: { productId: product.id, quantity: 1 } });
  expect(added.ok(), await added.text()).toBe(true);
}

/** A cart from two sellers, placed as one checkout. */
async function placedCheckout(page, request) {
  await setSwitch(request, true);
  const drill = await productOf(request, ACCOUNTS.vendor);
  const helmet = await productOf(request, ACCOUNTS.vendorB);
  const customer = await freshCustomer(page, request);
  await addToCart(request, customer.token, drill);
  await addToCart(request, customer.token, helmet);
  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(customer.token),
    data: { shippingAddressId: customer.addressId, splitBySeller: true },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  const { checkout, orders } = (await placed.json()).data;
  expect(orders).toHaveLength(2);
  return { customer, checkout, orders };
}

/** One seller's product, placed as one order — the single-vendor flow. */
async function placedOrder(page, request) {
  const drill = await productOf(request, ACCOUNTS.vendor);
  const customer = await freshCustomer(page, request);
  await addToCart(request, customer.token, drill);
  const placed = await request.post(`${API}/customer/orders`, {
    ...bearer(customer.token),
    data: { shippingAddressId: customer.addressId },
  });
  expect(placed.status(), await placed.text()).toBe(201);
  return { customer, order: (await placed.json()).data.order };
}

/** The gateway's answer for the attempt `paymentId` belongs to — its group's one payment, or its own. */
async function settleAtGateway(request, paymentId, status) {
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const read = await request.get(`${API}/admin/payments/${paymentId}`, bearer(admin));
  expect(read.status()).toBe(200);
  const payment = (await read.json()).data.payment;
  const target = payment.paymentGroup ?? payment;
  const raw = JSON.stringify({
    id: `evt_cashfree_e2e_${status.toLowerCase()}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: status === 'PAID' ? 'payment.captured' : 'payment.failed',
    paymentId: target.providerPaymentId,
    status,
    amount: target.amount,
    currency: 'INR',
    reference: `cf_e2e_ref_${Date.now()}`,
    ...(status === 'FAILED' && { failure: { code: 'PAYMENT_DECLINED', message: 'The bank declined the payment.' } }),
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
  return target;
}

const orderOf = async (request, token, orderId) =>
  (await (await request.get(`${API}/customer/orders/${orderId}`, bearer(token))).json()).data.order;

/* ========================================================================== *
 * The staging: the real payments, shown as Cashfree's
 * ========================================================================== */

const LIVE = ['INITIATED', 'PENDING'];

/**
 * `subject`: `{ checkoutId }` or `{ orderId }`. Options:
 *   noSession   the server could not describe a checkout (no session saved)
 */
async function stageCashfree(page, request, subject, customer, { noSession = false } = {}) {
  const server = {
    initiateCalls: 0,
    initiateBodies: [],
    initiatePaths: [],
    verifyCalls: [],
    cancelCalls: 0,
    sdkRequests: 0,
    otherCashfreeRequests: [],
    /** Cashfree has captured the payment: a verify now settles it for real. */
    gatewayPaid: false,
    /** The server's decision that the last attempt is over (a confirmed failure). */
    over: false,
    hasAttempt: false,
    sessions: new Set(),
  };

  const subjectPath = subject.checkoutId
    ? `/api/v1/customer/checkouts/${subject.checkoutId}`
    : `/api/v1/customer/orders/${subject.orderId}`;
  const initiatePath = subject.checkoutId
    ? `/api/v1/customer/checkouts/${subject.checkoutId}/payments`
    : '/api/v1/customer/payments';

  // What a live attempt looks like from the Cashfree provider: one session per
  // gateway order — the GROUP's, for a checkout.
  const decorate = (payment) => {
    if (!payment) return payment;
    const key = payment.paymentGroupId ?? payment.id ?? payment.paymentId;
    payment.provider = 'cashfree';
    payment.redirectUrl = null;
    const live = LIVE.includes(payment.status);
    payment.checkout = live && !noSession
      ? {
          gateway: 'cashfree',
          mode: 'sandbox',
          paymentSessionId: `session_e2e_${key}`,
          orderId: `vt_${key}`,
          amount: payment.amount,
          currency: payment.currency ?? 'INR',
          name: 'Marketplace',
          description: 'Order payment',
        }
      : null;
    if (payment.checkout) server.sessions.add(payment.checkout.paymentSessionId);
    return payment;
  };

  const recoveryView = () =>
    server.over
      ? { retryEligible: true, retryBlockReason: null, requiresGatewayConfirmation: true }
      : server.hasAttempt
        ? { retryEligible: false, retryBlockReason: 'PAYMENT_UNRESOLVED', requiresGatewayConfirmation: true }
        : { retryEligible: true, retryBlockReason: null, requiresGatewayConfirmation: false };

  const realPayment = async (paymentId) =>
    (await (await request.get(`${API}/customer/payments/${paymentId}`, bearer(customer.token))).json()).data.payment;

  await page.route(
    (url) => url.pathname.startsWith('/api/v1/customer/'),
    async (route) => {
      const sent = route.request();
      const { pathname } = new URL(sent.url());
      const method = sent.method();

      if (method === 'GET' && pathname === subjectPath) {
        const response = await route.fetch();
        const body = await response.json();
        if (body?.data) body.data.paymentRecovery = recoveryView();
        return route.fulfill({ response, json: body });
      }

      if (method === 'POST' && (pathname === initiatePath || pathname === '/api/v1/customer/payments')) {
        server.initiateCalls += 1;
        server.initiatePaths.push(pathname);
        const response = await route.fetch();
        const body = await response.json();
        server.initiateBodies.push(JSON.stringify(body));
        if (body?.data?.payment) {
          if (!body.data.payment.reused) server.over = false;
          server.hasAttempt = true;
          decorate(body.data.payment);
        }
        return route.fulfill({ response, json: body });
      }

      if (method === 'GET' && pathname === initiatePath) {
        const response = await route.fetch();
        const body = await response.json();
        const list = Array.isArray(body?.data) ? body.data : body?.data?.payments;
        (list ?? []).forEach(decorate);
        return route.fulfill({ response, json: body });
      }

      if (method === 'GET' && /^\/api\/v1\/customer\/payments\/[0-9a-f]{24}$/.test(pathname)) {
        const response = await route.fetch();
        const body = await response.json();
        decorate(body?.data?.payment);
        return route.fulfill({ response, json: body });
      }

      const verify = pathname.match(/^\/api\/v1\/customer\/payments\/([0-9a-f]{24})\/verify$/);
      if (method === 'POST' && verify) {
        server.verifyCalls.push(JSON.parse(sent.postData() ?? '{}'));
        if (server.gatewayPaid) {
          // Cashfree has the money: the server learns it (here, the stack's
          // signed webhook), and the REAL verify answers for the group.
          const real = await realPayment(verify[1]);
          if (real.status !== 'PAID') await settleAtGateway(request, verify[1], 'PAID');
          const response = await route.fetch();
          const body = await response.json();
          decorate(body?.data?.payment);
          return route.fulfill({ response, json: body });
        }
        // Cashfree has not captured: the provider's own answer, nothing changed.
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            message: 'Payment not confirmed yet',
            data: { verified: false, reason: 'PAYMENT_NOT_CAPTURED', payment: decorate(await realPayment(verify[1])) },
          }),
        });
      }

      if (method === 'POST' && /\/cancel$/.test(pathname) && pathname.includes('/payments/')) server.cancelCalls += 1;
      return route.continue();
    },
  );

  await page.route(/cashfree\.com/, async (route) => {
    if (route.request().url() === SDK) {
      server.sdkRequests += 1;
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: SDK_STUB });
    }
    server.otherCashfreeRequests.push(route.request().url());
    return route.fulfill({ status: 404, body: '' });
  });

  return server;
}

const cf = (page) => page.evaluate(() => (window.__cf ? { inits: window.__cf.inits, calls: window.__cf.calls } : null));
const payNow = (page) => page.getByRole('button', { name: /^pay now$/i });

async function openAttempt(page) {
  await page.getByRole('radio', { name: /upi/i }).check();
  await page.getByRole('button', { name: /^continue$/i }).click();
  await expect(page.getByText(/^ready to pay$/i)).toBeVisible({ timeout: 15_000 });
}

test.afterEach(async ({ request }) => {
  await setSwitch(request, false);
});

/* ========================================================================== */

test.describe('Cashfree checkout for a multi-seller checkout', () => {
  test('opens ONE Cashfree checkout with the group\'s session; finishing it verifies once and confirms every order', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { customer, checkout, orders } = await placedCheckout(page, request);
    const server = await stageCashfree(page, request, { checkoutId: checkout.id }, customer);

    await page.goto(`/checkouts/${checkout.id}/pay`);
    await settled(page);
    await expect(page.getByText(/2 orders, one payment/i)).toBeVisible();
    await openAttempt(page);

    // One attempt, for the checkout — never one per order.
    expect(server.initiatePaths).toEqual([`/api/v1/customer/checkouts/${checkout.id}/payments`]);
    const attempt = JSON.parse(server.initiateBodies[0]).data.payment;
    expect(attempt.amount).toBe(checkout.totals.grandTotal);
    expect(attempt.paymentGroupId).toBeTruthy();

    // Nothing opens, and the SDK is not even fetched, until the buyer clicks.
    expect(server.sdkRequests).toBe(0);
    expect(await cf(page)).toBeNull();
    await expect(page.getByText(/pay securely in cashfree checkout/i)).toBeVisible();
    await expect(page.getByText(/chosen in cashfree checkout/i)).toBeVisible();
    await expect(page.getByText(/no hosted checkout is configured/i)).toHaveCount(0);

    await payNow(page).click();
    await expect.poll(async () => (await cf(page))?.calls.length ?? 0).toBe(1);
    const opened = await cf(page);
    expect(opened.inits).toEqual([{ mode: 'sandbox' }]);
    expect(opened.calls[0]).toEqual({
      paymentSessionId: `session_e2e_${attempt.paymentGroupId}`,
      redirectTarget: '_modal',
      keys: ['paymentSessionId', 'redirectTarget'],
    });
    // While it is open, nothing can open a second.
    await expect(payNow(page)).toHaveCount(0);
    await expect(page.getByText(/payment received/i)).toHaveCount(0);

    // The buyer finishes in Cashfree; Cashfree has the money.
    server.gatewayPaid = true;
    await page.evaluate(() => window.__cfFinish());
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/is paid — every seller's order is confirmed/i)).toBeVisible();

    // Exactly one verify, naming only the Cashfree order the server opened.
    expect(server.verifyCalls).toEqual([{ providerPayload: { order_id: `vt_${attempt.paymentGroupId}` } }]);
    expect(server.cancelCalls).toBe(0);
    expect(server.otherCashfreeRequests).toEqual([]);

    // Both of the checkout's orders are paid, on the server.
    await expect
      .poll(async () => (await Promise.all(orders.map((order) => orderOf(request, customer.token, order.id)))).map((o) => o.paymentStatus))
      .toEqual(['VERIFIED', 'VERIFIED']);

    // Nothing about the split reached the buyer: not in the API answers, not on the page.
    for (const body of server.initiateBodies) expect(body).not.toMatch(/vtv_|order_splits|cashfreeVendorId/i);
    await expect(page.locator('body')).not.toContainText(/vtv_|vendor id|split/i);

    // "View your orders" goes to the checkout, whose orders are paid.
    await page.getByRole('button', { name: /view your orders/i }).click();
    await expect(page).toHaveURL(new RegExp(`/checkouts/${checkout.id}$`));
    await settled(page);
    await expect(page.getByTestId('checkout-order-1')).toContainText(orders[0].orderNumber);
    await expect(page.getByText('Awaiting payment')).toHaveCount(0);
    page.expectClean();
  });

  test('rapid double clicks open one attempt and one Cashfree window; closing it cancels nothing and offers no second payment', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { customer, checkout } = await placedCheckout(page, request);
    const server = await stageCashfree(page, request, { checkoutId: checkout.id }, customer);

    await page.goto(`/checkouts/${checkout.id}/pay`);
    await settled(page);
    await page.getByRole('radio', { name: /upi/i }).check();
    // Two clicks in ONE task — before React can re-render the button as disabled.
    await page.getByRole('button', { name: /^continue$/i }).evaluate((button) => { button.click(); button.click(); });
    await expect(page.getByText(/^ready to pay$/i)).toBeVisible({ timeout: 15_000 });
    expect(server.initiateCalls).toBe(1);

    await payNow(page).evaluate((button) => { button.click(); button.click(); });
    await expect.poll(async () => (await cf(page))?.calls.length ?? 0).toBe(1);
    await page.waitForTimeout(500);
    expect((await cf(page)).calls).toHaveLength(1);
    expect(server.sdkRequests).toBe(1);

    // The buyer closes Cashfree's window.
    await page.evaluate(() => window.__cfClose());
    await expect(page.getByText(/the payment window was closed/i)).toBeVisible();
    await expect(page.getByText(/please check the status before trying another payment/i).first()).toBeVisible();
    expect(server.verifyCalls).toHaveLength(0);
    expect(server.cancelCalls).toBe(0);
    // No second way to pay while the gateway has not answered.
    await expect(page.getByRole('button', { name: /pay now|try again|cancel payment|continue/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /check payment status/i })).toBeVisible();
    expect(server.initiateCalls).toBe(1);
    expect(server.sessions.size).toBe(1);
    page.expectClean();
  });

  test('a refresh (or Cashfree\'s return) verifies the open attempt once and offers no second payment; the webhook then confirms it', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { customer, checkout, orders } = await placedCheckout(page, request);
    const server = await stageCashfree(page, request, { checkoutId: checkout.id }, customer);

    await page.goto(`/checkouts/${checkout.id}/pay`);
    await settled(page);
    await openAttempt(page);
    await payNow(page).click();
    await expect.poll(async () => (await cf(page))?.calls.length ?? 0).toBe(1);
    const attempt = JSON.parse(server.initiateBodies[0]).data.payment;

    // The buyer comes back to the return path while Cashfree is still deciding.
    await page.goto(`/checkouts/${checkout.id}/pay`);
    await settled(page);
    await expect.poll(() => server.verifyCalls.length).toBe(1);
    expect(server.verifyCalls[0]).toEqual({ providerPayload: { order_id: `vt_${attempt.paymentGroupId}` } });
    await expect(page.getByText(/payment status is still being confirmed/i).first()).toBeVisible({ timeout: 15_000 });
    // The same attempt: no choice of method, no "Pay now", no second attempt.
    await expect(page.getByRole('radio', { name: /upi/i })).toHaveCount(0);
    await expect(payNow(page)).toHaveCount(0);
    expect(server.initiateCalls).toBe(1);

    // Cashfree's webhook confirms it; the page's poll sees it, without a second verify.
    await settleAtGateway(request, attempt.paymentId, 'PAID');
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    expect(server.verifyCalls).toHaveLength(1);
    await expect
      .poll(async () => (await Promise.all(orders.map((order) => orderOf(request, customer.token, order.id)))).map((o) => o.paymentStatus))
      .toEqual(['VERIFIED', 'VERIFIED']);

    // And an already-paid checkout offers nothing to pay, after another refresh.
    await page.reload();
    await settled(page);
    await expect(page.getByText(/is paid — every seller's order is confirmed/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /pay now|continue|try again/i })).toHaveCount(0);
    expect(server.initiateCalls).toBe(1);
    page.expectClean();
  });

  test('a failed payment, once the server says it is over, can be retried as a NEW attempt with a NEW session', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { customer, checkout } = await placedCheckout(page, request);
    const server = await stageCashfree(page, request, { checkoutId: checkout.id }, customer);

    await page.goto(`/checkouts/${checkout.id}/pay`);
    await settled(page);
    await openAttempt(page);
    await payNow(page).click();
    await expect.poll(async () => (await cf(page))?.calls.length ?? 0).toBe(1);
    const first = JSON.parse(server.initiateBodies[0]).data.payment;
    await page.evaluate(() => window.__cfClose());

    // Cashfree reports the payment failed; the server has confirmed nothing is in flight.
    server.over = true;
    await settleAtGateway(request, first.paymentId, 'FAILED');
    await expect(page.getByRole('button', { name: /^try again$/i })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/this attempt is closed and your order is still waiting/i)).toBeVisible();
    await expect(page.getByText(/payment received/i)).toHaveCount(0);

    await page.getByRole('button', { name: /^try again$/i }).click();
    await expect(page.getByText(/^ready to pay$/i)).toBeVisible({ timeout: 15_000 });
    expect(server.initiateCalls).toBe(2);
    const second = JSON.parse(server.initiateBodies[1]).data.payment;
    expect(second.reused).toBe(false);
    expect(second.paymentGroupId).not.toBe(first.paymentGroupId);

    await payNow(page).click();
    await expect.poll(async () => (await cf(page))?.calls.length ?? 0).toBe(2);
    expect((await cf(page)).calls[1].paymentSessionId).toBe(`session_e2e_${second.paymentGroupId}`);
    page.expectClean();
  });

  test('an attempt with no Cashfree session cannot be opened, and nothing else is offered', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { customer, checkout } = await placedCheckout(page, request);
    const server = await stageCashfree(page, request, { checkoutId: checkout.id }, customer, { noSession: true });

    await page.goto(`/checkouts/${checkout.id}/pay`);
    await settled(page);
    await page.getByRole('radio', { name: /upi/i }).check();
    await page.getByRole('button', { name: /^continue$/i }).click();
    await expect(page.getByText(/this payment can’t be opened right now/i)).toBeVisible({ timeout: 15_000 });
    await expect(payNow(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /check payment status/i })).toBeVisible();
    expect(server.sdkRequests).toBe(0);
    expect(server.initiateCalls).toBe(1);
    page.expectClean();
  });
});

test.describe('Cashfree checkout for a single-seller order (regression)', () => {
  test('one order opens its OWN session on its own page, and only the server says paid', async ({ page, request }) => {
    test.setTimeout(120_000);
    const { customer, order } = await placedOrder(page, request);
    const server = await stageCashfree(page, request, { orderId: order.id }, customer);
    const checkoutRequests = [];
    page.on('request', (sent) => {
      if (new URL(sent.url()).pathname.startsWith('/api/v1/customer/checkouts')) checkoutRequests.push(sent.url());
    });

    await page.goto(`/orders/${order.id}/pay`);
    await settled(page);
    await openAttempt(page);
    expect(server.initiatePaths).toEqual(['/api/v1/customer/payments']);
    const attempt = JSON.parse(server.initiateBodies[0]).data.payment;
    expect(attempt.paymentGroupId ?? null).toBeNull();

    await payNow(page).click();
    await expect.poll(async () => (await cf(page))?.calls.length ?? 0).toBe(1);
    expect((await cf(page)).calls[0].paymentSessionId).toBe(`session_e2e_${attempt.paymentId}`);

    server.gatewayPaid = true;
    await page.evaluate(() => window.__cfFinish());
    await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });
    expect(server.verifyCalls).toEqual([{ providerPayload: { order_id: `vt_${attempt.paymentId}` } }]);
    await expect.poll(async () => (await orderOf(request, customer.token, order.id)).paymentStatus).toBe('VERIFIED');

    await page.getByRole('button', { name: /view your order/i }).click();
    await expect(page).toHaveURL(new RegExp(`/orders/${order.id}$`));
    expect(checkoutRequests).toEqual([]);
    expect(server.otherCashfreeRequests).toEqual([]);
    page.expectClean();
  });
});
