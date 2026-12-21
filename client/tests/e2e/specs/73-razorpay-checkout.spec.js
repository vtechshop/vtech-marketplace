import { test, expect, settled, stockedRetailProduct, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  RAZORPAY STANDARD CHECKOUT ON THE PAYMENT PAGE (Razorpay Task 2, W1–W5)
 * ==========================================================================
 *
 * WHAT IS REAL AND WHAT IS STAGED
 * -------------------------------
 * Real: the signed-in customer, the product, the cart and the ORDER — placed
 * through the real checkout against the ephemeral stack, so the page reads a
 * real, payable order.
 *
 * Staged, in the browser only:
 *   - `/api/v1/customer/payments…` — the stack runs the MOCK provider (its
 *     Razorpay credentials are a test pair that must never reach Razorpay), so
 *     the payment attempt the page sees is answered here, in the exact shape
 *     the server's `customerView` returns, `checkout` block included. Each spec
 *     decides what "the server" says next, which is how "paid only when the
 *     server says PAID" is asserted.
 *   - `paymentRecovery` on `GET /customer/orders/:id` — the real order, with the
 *     decision a Razorpay server would have made about the staged attempt. Each
 *     spec states it, because deciding it is the server's job and is proved
 *     against the real thing in server/tests/integration/paymentRecovery.api.test.js.
 *   - `https://checkout.razorpay.com/v1/checkout.js` — replaced by a small stub
 *     that records what Checkout was opened with and lets the spec play the
 *     buyer: succeed, dismiss, or decline a card. ANY other request to a
 *     razorpay.com host is refused, so nothing here can ever reach Razorpay.
 *
 * The backend rules these pages rely on (verify changes nothing unless the
 * gateway vouches; a dismissed window is not a failure) are proved against the
 * real server in server/tests/integration/razorpayCheckout.api.test.js. This
 * file proves the PAGE keeps its side of them.
 */

const API = `${API_URL}/api/v1`;
const CHECKOUT_JS = 'https://checkout.razorpay.com/v1/checkout.js';
const KEY_ID = 'rzp_test_e2eStubKey';

/** Razorpay's SDK, as far as this page uses it — and a remote control for the spec. */
const CHECKOUT_STUB = `
(function () {
  var state = { instances: [], opens: 0, isOpen: false, last: null };
  window.__rzp = state;
  function Razorpay(options) {
    this.options = options;
    this.handlers = {};
    state.instances.push(this);
    state.last = this;
  }
  Razorpay.prototype.on = function (event, fn) { this.handlers[event] = fn; };
  Razorpay.prototype.open = function () { state.opens += 1; state.isOpen = true; };
  window.Razorpay = Razorpay;
  window.__rzpSucceed = function (paymentId) {
    var r = state.last; state.isOpen = false;
    r.options.handler({
      razorpay_order_id: r.options.order_id,
      razorpay_payment_id: paymentId,
      razorpay_signature: 'sig_' + paymentId
    });
  };
  window.__rzpDismiss = function () { var r = state.last; state.isOpen = false; r.options.modal.ondismiss(); };
  window.__rzpDecline = function () {
    var r = state.last;
    if (r.handlers['payment.failed']) r.handlers['payment.failed']({ error: { code: 'BAD_REQUEST_ERROR', description: 'Card declined' } });
  };
})();
`;

/* ========================================================================== *
 * The real order
 * ========================================================================== */

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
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

/** One unit, checkout, place the order. Answers the real order. */
async function placeOrder(page, request) {
  const product = await stockedRetailProduct(request, { quantity: 3 });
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
  expect(created.status()).toBe(201);
  const order = (await created.json()).data.order;
  await expect(page).toHaveURL(new RegExp(`/orders/${order.id}/pay$`));
  return order;
}

/** The order is cancelled afterwards, so its stock goes back for the specs after this one. */
async function cancelOrder(request, orderId) {
  const token = await tokenFor(request, 'customer');
  await request.post(`${API}/customer/orders/${orderId}/cancel`, {
    headers: { Authorization: `Bearer ${token}` },
    data: {},
  });
}

/* ========================================================================== *
 * The staged server and the stubbed Checkout
 * ========================================================================== */

/**
 * The payment attempt as the server would hold it, and what it answers.
 * `verifyAnswer`: 'paid' | 'pending' | 'timeout'.
 */
async function stageRazorpay(page, order, { verifyAnswer = 'paid', checkoutUnavailable = false, failFirstScriptLoad = false } = {}) {
  const server = {
    attempt: null,
    initiateCalls: 0,
    verifyCalls: [],
    cancelCalls: 0,
    scriptRequests: 0,
    otherRazorpayRequests: [],
    verifyAnswer,
    /** What the server has decided, when a spec states it. */
    recovery: null,
    /** The server refuses the next payment, whatever it told the page before. */
    refuseNextPayment: false,
    /** A stale page: the order still says it can be cancelled; the server refuses. */
    staleCanCancel: false,
  };
  const newPaymentId = (suffix) =>
    `${Date.now().toString(16).padStart(12, '0')}${suffix.repeat(12)}`.slice(-24);
  let paymentId = newPaymentId('a');
  const razorpayOrderId = `order_E2E${Date.now()}`;

  // Until a spec says the gateway has confirmed it is over, an attempt is unresolved.
  const recoveryView = () =>
    server.recovery
    ?? (server.attempt
      ? { retryEligible: false, retryBlockReason: 'PAYMENT_UNRESOLVED', requiresGatewayConfirmation: true }
      : { retryEligible: true, retryBlockReason: null, requiresGatewayConfirmation: false });

  const view = () => {
    const a = server.attempt;
    return {
      id: paymentId,
      orderId: order.id,
      amount: order.totals.grandTotal,
      currency: 'INR',
      provider: 'razorpay',
      method: 'UPI',
      status: a.status,
      redirectUrl: null,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      reference: a.status === 'PAID' ? a.reference : null,
      failure:
        a.failure
        ?? (a.status === 'CANCELLED' ? { code: 'CANCELLED_BY_CUSTOMER', message: 'Cancelled by the customer.' } : null),
      refundedAmount: 0,
      attempt: 1,
      initiatedAt: new Date().toISOString(),
      paidAt: a.status === 'PAID' ? new Date().toISOString() : null,
      updatedAt: new Date().toISOString(),
      // Exactly what the server sends for a live Razorpay attempt; null once settled.
      checkout:
        a.status === 'PENDING' && !checkoutUnavailable
          ? {
              keyId: KEY_ID,
              orderId: razorpayOrderId,
              amount: order.totals.grandTotal,
              currency: 'INR',
              name: 'Marketplace',
              description: `Order ${order.orderNumber}`,
              prefill: { name: 'E2E Customer', email: ACCOUNTS.customer },
            }
          : null,
    };
  };

  const json = (route, data, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: status < 400, message: 'ok', data }) });

  // The REAL order, carrying the decision about the staged attempt.
  await page.route(
    (url) => url.pathname === `/api/v1/customer/orders/${order.id}`,
    async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const body = await response.json();
      if (body?.data) {
        const recovery = recoveryView();
        body.data.paymentRecovery = recovery;
        const held = recovery.requiresGatewayConfirmation && !recovery.retryEligible;
        body.data.canCancel = server.staleCanCancel || (body.data.canCancel && !held);
      }
      return route.fulfill({ response, json: body });
    },
  );
  await page.route(
    (url) => url.pathname === `/api/v1/customer/orders/${order.id}/cancel`,
    (route) => {
      if (!server.staleCanCancel) return route.continue();
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          code: 'PAYMENT_UNRESOLVED',
          message: 'This order cannot be cancelled while its payment is being confirmed. Please check the payment status. If money has been debited, do not pay again while we verify the transaction.',
        }),
      });
    },
  );

  await page.route(
    (url) => url.pathname.startsWith('/api/v1/customer/payments'),
    async (route) => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      const method = request.method();

      if (method === 'POST' && pathname === '/api/v1/customer/payments') {
        server.initiateCalls += 1;
        if (server.refuseNextPayment) {
          server.refuseNextPayment = false;
          server.attempt ??= { status: 'FAILED', reference: null, failure: { code: 'EXPIRED', message: 'closed' } };
          server.recovery = { retryEligible: false, retryBlockReason: 'PAYMENT_UNRESOLVED', requiresGatewayConfirmation: true };
          return route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              code: 'PAYMENT_RETRY_BLOCKED',
              message: 'Payment status is still being confirmed. Please check the status before trying another payment. If money has been debited, do not pay again while we verify the transaction.',
            }),
          });
        }
        // A closed attempt is a new one; a live attempt is reused.
        if (server.attempt && server.attempt.status !== 'PENDING') {
          paymentId = newPaymentId('b');
          server.attempt = null;
          server.recovery = null;
        }
        const reused = Boolean(server.attempt);
        server.attempt ??= { status: 'PENDING', reference: null };
        const v = view();
        return json(route, {
          payment: {
            paymentId: v.id, provider: v.provider, redirectUrl: null, amount: v.amount, currency: v.currency,
            status: v.status, expiresAt: v.expiresAt, checkout: v.checkout, reused,
          },
        });
      }
      if (method === 'GET' && pathname === '/api/v1/customer/payments') {
        return json(route, server.attempt ? [view()] : []);
      }
      if (method === 'GET' && pathname === `/api/v1/customer/payments/${paymentId}`) {
        return json(route, { payment: view() });
      }
      if (method === 'POST' && pathname === `/api/v1/customer/payments/${paymentId}/verify`) {
        server.verifyCalls.push(JSON.parse(request.postData() ?? '{}'));
        if (server.verifyAnswer === 'timeout') return route.abort('timedout');
        if (server.verifyAnswer === 'paid') {
          server.attempt.status = 'PAID';
          server.attempt.reference = server.verifyCalls.at(-1)?.providerPayload?.razorpay_payment_id ?? null;
          return json(route, { verified: true, reason: null, payment: view() });
        }
        return json(route, { verified: false, reason: 'PAYMENT_NOT_CAPTURED', payment: view() });
      }
      if (method === 'POST' && pathname === `/api/v1/customer/payments/${paymentId}/cancel`) {
        server.cancelCalls += 1;
        server.attempt.status = 'CANCELLED';
        return json(route, { payment: view() });
      }
      return route.continue();
    },
  );

  // Checkout itself: the stub. Every other Razorpay host: refused outright.
  await page.route(/razorpay\.com/, async (route) => {
    if (route.request().url() === CHECKOUT_JS) {
      server.scriptRequests += 1;
      if (failFirstScriptLoad && server.scriptRequests === 1) {
        return route.fulfill({ status: 503, contentType: 'text/plain', body: 'unavailable' });
      }
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: CHECKOUT_STUB });
    }
    server.otherRazorpayRequests.push(route.request().url());
    return route.fulfill({ status: 404, body: '' });
  });

  return {
    server,
    get paymentId() {
      return paymentId;
    },
    razorpayOrderId,
    /** "The webhook arrived": the server now says PAID. */
    settlePaid: () => {
      server.attempt.status = 'PAID';
      server.attempt.reference = 'pay_E2E_WEBHOOK';
    },
    /** The attempt is closed on the record. Whether that is conclusive is `recovery`. */
    close: (status, failure) => {
      server.attempt ??= { status, reference: null };
      server.attempt.status = status;
      server.attempt.failure = failure ?? null;
    },
    confirmOver: () => {
      server.recovery = { retryEligible: true, retryBlockReason: null, requiresGatewayConfirmation: true };
    },
  };
}

async function openAttempt(page) {
  await page.getByRole('radio', { name: /upi/i }).check();
  await page.getByRole('button', { name: /^continue$/i }).click();
  await expect(page.getByText(/^ready to pay$/i)).toBeVisible({ timeout: 15_000 });
}

const rzp = (page) => page.evaluate(() => window.__rzp ?? null);
const payButton = (page, name) => page.getByRole('button', { name });

/* ========================================================================== */

test.describe('Razorpay Standard Checkout', () => {
  test('nothing opens until the buyer clicks; Checkout gets the SERVER\'s key, order and amount; dismissal changes nothing and offers no second payment', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      await openAttempt(page);

      // No auto-open: the script is not even fetched before the click.
      expect(staged.server.scriptRequests).toBe(0);
      expect(await rzp(page)).toBeNull();
      await expect(page.getByText(/no hosted checkout is configured/i)).toHaveCount(0);
      await expect(page.getByText(/choose upi, a card, net banking or a wallet there/i)).toBeVisible();

      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);

      const { options } = await page.evaluate(() => ({ options: { ...window.__rzp.last.options, handler: null, modal: null } }));
      expect(options).toMatchObject({
        key: KEY_ID,
        order_id: staged.razorpayOrderId,
        amount: order.totals.grandTotal,
        currency: 'INR',
        name: 'Marketplace',
        description: `Order ${order.orderNumber}`,
        prefill: { name: 'E2E Customer', email: ACCOUNTS.customer },
      });
      // Nothing narrows Checkout to the method picked on our page.
      expect(options).not.toHaveProperty('method');
      expect(options).not.toHaveProperty('config');

      // While Checkout is open, nothing can open a second.
      await expect(payButton(page, /pay now|reopen payment/i)).toHaveCount(0);

      await page.evaluate(() => window.__rzpDismiss());
      await expect(page.getByText(/the payment window was closed/i)).toBeVisible();
      await expect(page.getByText(/please check the status before trying another payment/i)).toBeVisible();
      await expect(page.getByText(/nothing has been (charged|taken)/i)).toHaveCount(0);
      expect(staged.server.verifyCalls).toHaveLength(0);
      // Closing the window cancels nothing, and offers no second payment.
      expect(staged.server.cancelCalls).toBe(0);
      expect(staged.server.attempt.status).toBe('PENDING');
      await expect(payButton(page, /pay now|reopen payment|try again|cancel payment/i)).toHaveCount(0);
      await expect(page.getByRole('button', { name: /check payment status/i })).toBeVisible();
      expect((await rzp(page)).opens).toBe(1);
      expect(staged.server.initiateCalls).toBe(1);
      expect(staged.server.otherRazorpayRequests).toEqual([]);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('a success callback sends exactly one verify with Razorpay\'s three fields, and "paid" appears only once the server says PAID', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order, { verifyAnswer: 'paid' });
    try {
      await openAttempt(page);
      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);
      await expect(page.getByText(/payment received/i)).toHaveCount(0);

      // Checkout reports success — twice, as a flaky SDK might.
      await page.evaluate(() => {
        window.__rzpSucceed('pay_E2E_SUCCESS');
        window.__rzp.last.options.handler({
          razorpay_order_id: window.__rzp.last.options.order_id,
          razorpay_payment_id: 'pay_E2E_SUCCESS',
          razorpay_signature: 'sig_pay_E2E_SUCCESS',
        });
      });

      await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 15_000 });
      expect(staged.server.verifyCalls).toEqual([
        {
          providerPayload: {
            razorpay_order_id: staged.razorpayOrderId,
            razorpay_payment_id: 'pay_E2E_SUCCESS',
            razorpay_signature: 'sig_pay_E2E_SUCCESS',
          },
        },
      ]);
      await expect(page.getByRole('button', { name: /view your order/i })).toBeVisible();
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('a verification the server cannot confirm yet keeps the attempt pending; the poll shows PAID when the server does', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order, { verifyAnswer: 'pending' });
    try {
      await openAttempt(page);
      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);
      await page.evaluate(() => window.__rzpSucceed('pay_E2E_AUTHORIZED'));

      await expect(page.getByText(/waiting for razorpay to confirm your payment/i)).toBeVisible();
      await expect(page.getByText(/payment received/i)).toHaveCount(0);
      expect(staged.server.verifyCalls).toHaveLength(1);

      // The webhook arrives server-side; the page learns of it only by asking.
      staged.settlePaid();
      await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 15_000 });
      // Still one verify: the poll reads, it never claims.
      expect(staged.server.verifyCalls).toHaveLength(1);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('a declined card is not the end: no verify, nothing failed, and a second try in the same Checkout succeeds', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order, { verifyAnswer: 'paid' });
    try {
      await openAttempt(page);
      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);

      await page.evaluate(() => window.__rzpDecline());
      await expect(page.getByText(/that payment didn.t go through/i)).toBeVisible();
      expect(staged.server.verifyCalls).toHaveLength(0);
      expect(staged.server.attempt.status).toBe('PENDING');
      await expect(page.getByText(/payment failed/i)).toHaveCount(0);

      // The same Checkout, the same Razorpay order: another method works.
      await page.evaluate(() => window.__rzpSucceed('pay_E2E_SECOND_TRY'));
      await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 15_000 });
      expect(staged.server.verifyCalls).toHaveLength(1);
      expect((await rzp(page)).opens).toBe(1);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('a verification lost to a network timeout recovers by asking the server, without a second verify', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order, { verifyAnswer: 'timeout' });
    try {
      await openAttempt(page);
      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);

      const reads = [];
      page.on('request', (req) => {
        if (req.method() === 'GET' && new URL(req.url()).pathname === `/api/v1/customer/payments/${staged.paymentId}`) reads.push(Date.now());
      });
      await page.evaluate(() => window.__rzpSucceed('pay_E2E_TIMEOUT'));

      await expect(page.getByText(/we couldn.t confirm your payment yet/i)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/payment received/i)).toHaveCount(0);
      // It asked the server what happened rather than guessing.
      await expect.poll(() => reads.length).toBeGreaterThan(0);

      staged.settlePaid();
      await expect(page.getByText(/payment received/i)).toBeVisible({ timeout: 15_000 });
      expect(staged.server.verifyCalls).toHaveLength(1);
      // The one induced failure — the aborted verify, and the browser's own
      // console line about it — and nothing else.
      expect(page.networkFailures.filter((line) => !/\/verify — net::ERR_TIMED_OUT/.test(line))).toEqual([]);
      expect(page.consoleErrors.filter((line) => !/ERR_TIMED_OUT/.test(line))).toEqual([]);
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('if Checkout cannot be loaded the buyer is told, and trying again loads it — with one script element', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order, { failFirstScriptLoad: true });
    try {
      await openAttempt(page);
      await payButton(page, /pay now/i).click();

      await expect(page.getByText(/razorpay checkout couldn.t be opened/i)).toBeVisible({ timeout: 25_000 });
      expect(staged.server.attempt.status).toBe('PENDING');
      expect(await page.locator(`script[src="${CHECKOUT_JS}"]`).count()).toBe(0);

      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);
      await expect(page.getByText(/razorpay checkout couldn.t be opened/i)).toHaveCount(0);
      expect(staged.server.scriptRequests).toBe(2);
      expect(await page.locator(`script[src="${CHECKOUT_JS}"]`).count()).toBe(1);

      await page.evaluate(() => window.__rzpDismiss());
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('after a refresh the SAME attempt is shown as unresolved: no Pay, no reopen, no new attempt', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      await openAttempt(page);
      expect(staged.server.initiateCalls).toBe(1);

      await page.reload();
      await settled(page);

      await expect(page.getByText(/payment status is still being confirmed/i).first()).toBeVisible({ timeout: 15_000 });
      await expect(payButton(page, /pay now|reopen payment|try again|cancel payment/i)).toHaveCount(0);
      await expect(page.getByRole('radio', { name: /upi/i })).toHaveCount(0);
      expect(staged.server.initiateCalls).toBe(1);
      expect(staged.server.scriptRequests).toBe(0);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('an attempt with no usable checkout details offers no Pay button and no cancel, only status', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order, { checkoutUnavailable: true });
    try {
      await page.getByRole('radio', { name: /upi/i }).check();
      await page.getByRole('button', { name: /^continue$/i }).click();

      await expect(page.getByText(/this payment can.t be opened right now/i)).toBeVisible({ timeout: 15_000 });
      await expect(payButton(page, /pay now|reopen payment/i)).toHaveCount(0);
      await expect(page.getByRole('button', { name: /check payment status/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /^cancel payment$/i })).toHaveCount(0);
      await expect(page.getByText(/nothing has been charged/i)).toHaveCount(0);
      expect(staged.server.cancelCalls).toBe(0);
      expect(staged.server.scriptRequests).toBe(0);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('retryEligible false: a closed attempt offers no retry, no method and no cash on delivery, and promises nothing', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      await openAttempt(page);
      // Worded exactly as the "gateway answered" expiry: the page must not care.
      staged.close('FAILED', { code: 'EXPIRED', message: 'The payment attempt expired.' });
      await page.reload();
      await settled(page);

      await expect(page.getByText(/payment status is still being confirmed/i).first()).toBeVisible({ timeout: 15_000 });
      await expect(payButton(page, /pay now|reopen payment|try again|cancel payment/i)).toHaveCount(0);
      await expect(page.getByRole('radio')).toHaveCount(0);
      await expect(page.getByText(/nothing has been (charged|taken)/i)).toHaveCount(0);
      await expect(page.getByText(/refunded/i)).toHaveCount(0);
      await expect(page.getByText(/^payment failed$/i)).toHaveCount(0);
      expect(staged.server.initiateCalls).toBe(1);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('retryEligible true: the confirmed failure offers a retry, which opens one new attempt', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      await openAttempt(page);
      const firstId = staged.paymentId;
      await payButton(page, /pay now/i).click();
      await expect.poll(async () => (await rzp(page))?.opens ?? 0).toBe(1);
      await page.evaluate(() => window.__rzpDismiss());
      await expect(payButton(page, /try again/i)).toHaveCount(0);

      // Only now has the server confirmed with the gateway that it is over.
      staged.close('FAILED', { code: 'EXPIRED', message: 'closed' });
      staged.confirmOver();
      await page.getByRole('button', { name: /check payment status/i }).click();

      await expect(payButton(page, /try again/i)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/this attempt is closed and your order is still waiting/i)).toBeVisible();
      await expect(page.getByText(/nothing has been charged/i)).toHaveCount(0);

      await payButton(page, /try again/i).click();
      await expect(payButton(page, /^pay now$/i)).toBeVisible({ timeout: 15_000 });
      expect(staged.server.initiateCalls).toBe(2);
      expect(staged.paymentId).not.toBe(firstId);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('a stale page cannot get past the server: its 409 is shown as a payment being verified', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      staged.server.refuseNextPayment = true;
      await page.getByRole('radio', { name: /upi/i }).check();
      await page.getByRole('button', { name: /^continue$/i }).click();

      await expect(page.getByText(/payment status is still being confirmed/i).first()).toBeVisible({ timeout: 15_000 });
      await expect(payButton(page, /pay now|reopen payment|try again|cancel payment/i)).toHaveCount(0);
      expect(staged.server.scriptRequests).toBe(0);
      // The refused request, and the browser's own console line about it.
      expect(page.networkFailures.filter((line) => !/customer\/payments/.test(line))).toEqual([]);
      expect(page.consoleErrors.filter((line) => !/409/.test(line))).toEqual([]);
    } finally {
      await cancelOrder(request, order.id);
    }
  });

  test('the order page while a payment is unresolved: no Pay now, no Cancel, and the reason', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      await openAttempt(page);
      await page.goto(`/orders/${order.id}`);
      await settled(page);

      await expect(page.getByText(/your payment is being verified/i)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: /check payment status/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /^pay now$/i })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^cancel order$/i })).toHaveCount(0);
      await expect(page.getByText(/nothing has been charged/i)).toHaveCount(0);
      await expect(page.getByText(/refunded in full/i)).toHaveCount(0);
      expect(staged.server.initiateCalls).toBe(1);
      page.expectClean();
    } finally {
      staged.server.staleCanCancel = false;
      await cancelOrder(request, order.id);
    }
  });

  test('a cancel the server refuses says why, promises nothing, and leaves the order alone', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const staged = await stageRazorpay(page, order);
    try {
      staged.server.staleCanCancel = true;
      await page.goto(`/orders/${order.id}`);
      await settled(page);

      await page.getByRole('button', { name: /^cancel order$/i }).click();
      await page.getByRole('dialog').getByRole('button', { name: /^cancel order$/i }).click();

      await expect(page.getByText(/cannot be cancelled while its payment is being confirmed/i)).toBeVisible({ timeout: 15_000 });
      // Not /refund/: the site footer links to the Refund Policy.
      await expect(page.getByText(/refunded/i)).toHaveCount(0);
      await expect(page.getByRole('heading', { name: /cancelled/i })).toHaveCount(0);
      expect(page.networkFailures.filter((line) => !/\/cancel/.test(line))).toEqual([]);
      expect(page.consoleErrors.filter((line) => !/409/.test(line))).toEqual([]);
    } finally {
      staged.server.staleCanCancel = false;
      await cancelOrder(request, order.id);
    }
  });

  test('the cancellation and refund policies no longer promise that nothing was charged', async ({ page }) => {
    // Cancelling while a payment is verified is the Cancellation Policy's rule now.
    await page.goto('/cancellation-policy');
    await settled(page);
    await expect(page.getByText(/unless an online payment for it is still being verified/i)).toBeVisible();
    await expect(page.getByText(/do not pay again while we verify the transaction/i)).toBeVisible();
    await expect(page.getByText(/nothing has been charged at that point/i)).toHaveCount(0);

    await page.goto('/refund-policy');
    await settled(page);
    await expect(page.getByText(/do not pay again while we verify the transaction/i)).toBeVisible();
    await expect(page.getByText(/nothing has been charged at that point/i)).toHaveCount(0);
  });

  test('the mock provider is untouched: its own controls, and no Razorpay script is ever requested', async ({ page, signIn, request }) => {
    test.setTimeout(120_000);
    await signIn('customer');
    const order = await placeOrder(page, request);
    const razorpayRequests = [];
    await page.route(/razorpay\.com/, (route) => {
      razorpayRequests.push(route.request().url());
      return route.fulfill({ status: 404, body: '' });
    });
    try {
      // The REAL server and the mock provider, unstaged.
      await page.getByRole('radio', { name: /upi/i }).check();
      await page.getByRole('button', { name: /^continue$/i }).click();
      await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/no hosted checkout is configured/i)).toBeVisible();
      await expect(page.getByRole('button', { name: /check payment status/i })).toBeVisible();
      await expect(payButton(page, /pay now|reopen payment/i)).toHaveCount(0);
      expect(razorpayRequests).toEqual([]);

      // A real attempt was opened here: close it, as a buyer would, before the order goes.
      await page.getByRole('button', { name: /^cancel payment$/i }).click();
      await expect(page.getByRole('button', { name: /try again/i })).toBeVisible();
      expect(razorpayRequests).toEqual([]);
      page.expectClean();
    } finally {
      await cancelOrder(request, order.id);
    }
  });
});
