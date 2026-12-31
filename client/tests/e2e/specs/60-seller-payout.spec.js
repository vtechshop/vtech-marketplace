import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  A SELLER IS PAID FOR WHAT THEY SOLD
 * ==========================================================================
 *
 * This is the only way money reaches a seller, and every part of it exists and
 * is tested at the API — but nobody has ever taken it through the screens:
 *
 *   an order is delivered      and the seller's earnings page shows the sale
 *   the seller adds a bank     through the form, and it comes back verified
 *   the seller asks to be paid with the page's own button, once
 *   the payout is made         by the configured (mock) payout provider
 *   the administrator          finds that payout on the payouts screen
 *
 * EVERYTHING THE SELLER DOES IS DONE IN THE PAGE. The test saves no
 * destination and requests no payout itself.
 *
 * THE MONEY IS JUDGED ON THE SERVER, AND RELATIVELY. The seeded seller is not
 * assumed to start at nothing: the balance, the payouts and the destination are
 * read first, and what must hold is how they moved.
 *
 * TWO TERMS ARE CHANGED FOR THE LENGTH OF THIS SPEC, and put back whatever
 * happens. Earnings are normally held for a return window, and a destination
 * cannot be paid for a day after it changes; both would stop a journey that has
 * to finish in one sitting. They are set to zero by the administrator's own
 * settings API — nothing is written to the database and no clock is moved — and
 * the values they had are restored afterwards. So "Release due earnings", which
 * needs a hold to elapse, is not something this spec can show.
 *
 * WHAT IS ARRANGED FIRST, over the accounts' own APIs as 55 and 59 arrange it:
 * a wholesale order, paid by the gateway's signed callback, dispatched by its
 * supplier and confirmed delivered by its buyer.
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const QUANTITY = 100;

/** What the seller types. The account number never comes back, so it is never asserted. */
const BANK = {
  accountHolderName: 'Asha Industrial Supplies',
  accountNumber: '50100234567812',
  ifsc: 'HDFC0001234',
  bankName: 'HDFC Bank',
};

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

/* -------------------------------------------------------------------------- *
 * The platform's settlement terms
 * -------------------------------------------------------------------------- */

async function settlementTerms(request, adminToken) {
  const response = await request.get(`${API}/admin/settings`, bearer(adminToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data.settings.settlement;
}

async function setSettlementTerms(request, adminToken, settlement) {
  const response = await request.patch(`${API}/admin/settings`, { ...bearer(adminToken), data: { settlement } });
  expect(response.status(), `the admin settings API refused the settlement terms: ${await response.text()}`).toBe(200);
  return (await response.json()).data.settings.settlement;
}

/* -------------------------------------------------------------------------- *
 * Stock, and a delivered wholesale order
 * -------------------------------------------------------------------------- */

async function stockOf(request, vendorToken, productId) {
  const response = await request.get(`${API}/vendor/inventory/${productId}`, bearer(vendorToken));
  return (await response.json()).data.inventory.buckets.ALL;
}

async function setAvailable(request, vendorToken, product, available) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + available, reason: 'E2E seller payout check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E seller payout check — restore' },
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
  return order;
}

/** The buyer opens a UPI attempt; the gateway confirms it, signed. */
async function payAtGateway(request, { buyerToken, adminToken }, orderId) {
  const attempt = await request.post(`${API}/customer/payments`, {
    ...bearer(buyerToken),
    data: { orderId, method: 'UPI', idempotencyKey: `seller-payout-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  expect(attempt.status(), await attempt.text()).toBeLessThan(400);
  const { paymentId } = (await attempt.json()).data.payment;

  const view = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  const { providerPaymentId, amount } = (await view.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_seller_payout_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'seller_payout_ref',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

/** The supplier dispatches it and the buyer confirms it arrived — which is what earns. */
async function deliverOrder(request, { buyerToken, vendorToken }, orderId) {
  const base = `${API}/vendor/b2b/orders/${orderId}`;
  const step = async (label, promise) => {
    const response = await promise;
    expect(response.status(), `${label}: ${await response.text()}`).toBeLessThan(300);
    return response.json();
  };
  await step('process', request.post(`${base}/process`, { ...bearer(vendorToken), data: {} }));
  await step('ready to ship', request.post(`${base}/ready-to-ship`, { ...bearer(vendorToken), data: {} }));
  const created = await step(
    'create shipment',
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `payout-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${created.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Payout Test Freight', trackingReference: `PAY-${orderId.slice(-6).toUpperCase()}` },
    }),
  );
  await step(
    'confirm delivery',
    request.post(`${API}/customer/b2b/orders/${orderId}/confirm-delivery`, { ...bearer(buyerToken), data: {} }),
  );
}

/* -------------------------------------------------------------------------- *
 * The seller's money, as the server holds it
 * -------------------------------------------------------------------------- */

async function sellerId(request, token) {
  const response = await request.get(`${API}/vendor/me`, bearer(token));
  expect(response.status()).toBe(200);
  const { seller } = (await response.json()).data;
  expect(seller?.id, 'the account has no seller profile').toBeTruthy();
  return seller.id;
}

async function sellerMoney(request, token) {
  const response = await request.get(`${API}/vendor/settlements/balance`, bearer(token));
  expect(response.status()).toBe(200);
  return (await response.json()).data;
}

/** Every payout the seller has, newest first. */
async function sellerPayouts(request, token) {
  const response = await request.get(`${API}/vendor/payouts?limit=100`, bearer(token));
  expect(response.status()).toBe(200);
  return (await response.json()).data ?? [];
}

/** The seller's statement lines for one order. */
async function statementFor(request, token, orderNumber) {
  const response = await request.get(`${API}/vendor/settlements?limit=100`, bearer(token));
  expect(response.status()).toBe(200);
  return ((await response.json()).data ?? []).filter((entry) => entry.orderNumber === orderNumber);
}

/* -------------------------------------------------------------------------- *
 * The page
 * -------------------------------------------------------------------------- */

const main = (page) => page.locator('#main-content');
/** One of the four figures, found by the sentence under it. */
const figure = (page, description) => main(page).getByText(description, { exact: true }).locator('..');
const AVAILABLE = 'Can be sent to your bank account on request.';
const PAYING_OUT = 'Requested, and being transferred to your bank.';
const PAID_TO_DATE = 'Everything withdrawn to your bank so far.';

/** The administrator signs in in a browser of their own. */
async function signInAsAdmin(page) {
  await page.goto('/login');
  const emailField = page.getByLabel(/email/i);
  await expect(emailField, 'the login form never rendered').toBeVisible({ timeout: 30_000 });
  await emailField.fill(ACCOUNTS.admin);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.describe('a seller is paid for a delivered order', () => {
  let adminToken;
  let vendorToken;
  let otherVendorToken;
  let buyerToken;
  let customerToken;
  let helmet;
  /** The terms as they stood before this spec touched them. */
  let originalTerms;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    otherVendorToken = await tokenFor(request, 'vendorB');
    buyerToken = await tokenFor(request, 'b2bBuyer');
    customerToken = await tokenFor(request, 'customer');
    helmet = await wholesaleProduct(request, buyerToken, vendorToken);

    originalTerms = await settlementTerms(request, adminToken);
    const temporary = await setSettlementTerms(request, adminToken, {
      sellerHoldDays: 0,
      destinationChangeCoolingHours: 0,
    });
    expect(temporary).toMatchObject({ sellerHoldDays: 0, destinationChangeCoolingHours: 0 });
    console.log(
      `[60] settlement terms for this spec: sellerHoldDays ${originalTerms.sellerHoldDays} -> 0, ` +
        `destinationChangeCoolingHours ${originalTerms.destinationChangeCoolingHours} -> 0`,
    );
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Whatever happened above: the terms go back to what they were, and the stock with them.
    const request = await playwright.request.newContext();
    try {
      if (originalTerms) {
        const restored = await setSettlementTerms(request, adminToken, {
          sellerHoldDays: originalTerms.sellerHoldDays,
          destinationChangeCoolingHours: originalTerms.destinationChangeCoolingHours,
        });
        expect(await settlementTerms(request, adminToken)).toEqual(originalTerms);
        console.log(
          `[60] settlement terms restored: sellerHoldDays ${restored.sellerHoldDays}, ` +
            `destinationChangeCoolingHours ${restored.destinationChangeCoolingHours}`,
        );
      }
    } finally {
      if (helmet) await restore(request, vendorToken, helmet);
      await request.dispose();
    }
  });

  test('the sale shows as earnings, the seller adds a bank account and is paid, and the administrator sees the payout', async ({
    page,
    signIn,
    request,
    browser,
  }) => {
    test.setTimeout(300_000);

    /* ---------------------------------------------------------------------- *
     * Where the seller stands before any of it
     * ---------------------------------------------------------------------- */
    const seller = await sellerId(request, vendorToken);
    const otherSeller = await sellerId(request, otherVendorToken);
    expect(otherSeller).not.toBe(seller);

    const before = await sellerMoney(request, vendorToken);
    const payoutsBefore = await sellerPayouts(request, vendorToken);
    expect(before.terms).toMatchObject({ holdDays: 0, payoutRequestsOpen: true });

    /* ---------------------------------------------------------------------- *
     * A delivered order, which is what earns
     * ---------------------------------------------------------------------- */
    await setAvailable(request, vendorToken, helmet, 500);
    const order = await placeWholesaleOrder(request, { buyerToken, vendorToken }, helmet);
    await payAtGateway(request, { buyerToken, adminToken }, order.id);
    await deliverOrder(request, { buyerToken, vendorToken }, order.id);

    const delivered = (await (await request.get(`${API}/customer/b2b/orders/${order.id}`, bearer(buyerToken))).json()).data.order;
    expect(delivered).toMatchObject({ status: 'DELIVERED', paymentStatus: 'VERIFIED' });

    // The earning, as the seller's own statement records it.
    const lines = await statementFor(request, vendorToken, order.orderNumber);
    const sale = lines.find((entry) => entry.type === 'SELLER_EARNING');
    expect(sale, 'delivering the order created no earning for its seller').toBeTruthy();
    expect(sale).toMatchObject({ state: 'PAYABLE', direction: 'CREDIT' });
    const earned = lines.reduce((sum, entry) => sum + entry.signedAmount, 0);
    expect(earned).toBeGreaterThan(0);
    expect(earned).toBeLessThanOrEqual(order.totals.grandTotal);

    const earning = await sellerMoney(request, vendorToken);
    expect(earning.balance.payable - before.balance.payable, 'the balance did not rise by what the order earned').toBe(earned);
    expect(earning.balance.held).toBe(before.balance.held);
    const available = earning.balance.available;
    expect(available).toBeGreaterThanOrEqual(earning.terms.minimumPayoutAmount);
    console.log(
      `[60] order ${order.orderNumber} grand total ${order.totals.grandTotal}; earned ${earned}; ` +
        `available ${before.balance.available} -> ${available}; minimum payout ${earning.terms.minimumPayoutAmount}`,
    );

    /* ---------------------------------------------------------------------- *
     * THE SELLER — sees the sale on their earnings page
     * ---------------------------------------------------------------------- */
    await signIn('vendor');
    await page.goto('/vendor/settlements');
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Earnings', exact: true })).toBeVisible();

    await expect(figure(page, AVAILABLE)).toContainText(formatMoney(available));
    await expect(figure(page, PAID_TO_DATE)).toContainText(formatMoney(before.balance.lifetime.paid));

    const saleRow = main(page)
      .getByRole('listitem')
      .filter({ hasText: order.orderNumber })
      .filter({ hasText: 'Sale' });
    await expect(saleRow).toHaveCount(1);
    await expect(saleRow).toContainText('Available');
    await expect(saleRow).toContainText(`+${formatMoney(sale.amount)}`);

    /* ---------------------------------------------------------------------- *
     * THE SELLER — gives somewhere to send it
     * ---------------------------------------------------------------------- */
    const requestButton = main(page).getByRole('button', { name: /^Request / });
    let destination = before.destination;

    if (!destination?.isPayable) {
      // Nowhere to send it yet, so it cannot be asked for.
      await expect(requestButton, 'a payout can be requested with no verified destination').toBeDisabled();

      const opener = destination
        ? main(page).getByRole('button', { name: 'Change', exact: true })
        : main(page).getByRole('button', { name: 'Add bank details', exact: true });
      if (!destination) await expect(main(page).getByText('Add your bank details')).toBeVisible();
      await opener.click();

      const form = page.getByRole('dialog', { name: destination ? 'Change payout destination' : 'Add payout destination' });
      const save = form.getByRole('button', { name: 'Save destination', exact: true });
      await expect(save).toBeDisabled();
      await form.getByLabel('Account holder name').fill(BANK.accountHolderName);
      await form.getByLabel('Account number', { exact: true }).fill(BANK.accountNumber);
      // A mistyped second entry is said, and cannot be saved.
      await form.getByLabel('Confirm account number').fill(`${BANK.accountNumber.slice(0, -1)}0`);
      await form.getByLabel('IFSC').fill(BANK.ifsc);
      await expect(form.getByText('The account numbers do not match')).toBeVisible();
      await expect(save).toBeDisabled();
      await form.getByLabel('Confirm account number').fill(BANK.accountNumber);
      await form.getByLabel('Bank name (optional)').fill(BANK.bankName);
      await expect(save).toBeEnabled();

      const [saved] = await Promise.all([
        page.waitForResponse(
          (r) => new URL(r.url()).pathname === '/api/v1/vendor/payouts/destination' && r.request().method() === 'PUT',
        ),
        save.click(),
      ]);
      expect(saved.status(), await saved.text()).toBe(200);
      // Only what the form asks for was sent: no seller, no role, no status.
      expect(Object.keys(saved.request().postDataJSON()).sort()).toEqual(
        ['accountHolderName', 'accountNumber', 'bankName', 'confirmAccountNumber', 'ifsc'].sort(),
      );
      // And the number that was typed does not come back.
      expect(await saved.text()).not.toContain(BANK.accountNumber);
      await expect(form).toHaveCount(0);

      destination = (await sellerMoney(request, vendorToken)).destination;
    }

    // Usable, by the application's own account of it — and the page says the same.
    expect(destination).toMatchObject({ status: 'VERIFIED', isPayable: true });
    const getPaid = main(page).getByText(destination.maskedAccount).locator('../../..');
    await expect(getPaid).toContainText('Verified');
    await expect(getPaid).toContainText(destination.accountHolderName);
    await expect(main(page).getByText('Add your bank details')).toHaveCount(0);
    await expect(main(page)).not.toContainText(BANK.accountNumber);

    /* ---------------------------------------------------------------------- *
     * THE SELLER — asks to be paid, with the page's own button, once
     * ---------------------------------------------------------------------- */
    await expect(requestButton).toHaveText(`Request ${formatMoney(available)}`);
    await expect(requestButton).toBeEnabled();
    await requestButton.click();

    const confirm = page.getByRole('dialog', { name: 'Request this payout?' });
    await expect(confirm).toContainText(formatMoney(available));
    await expect(confirm).toContainText(destination.maskedAccount);
    const payMe = confirm.getByRole('button', { name: 'Yes, pay me' });

    // The request is held at the door for a moment, so that what the page does
    // WHILE it is in flight can be looked at. It is then let through untouched.
    const requests = [];
    let letThrough;
    const held = new Promise((resolve) => {
      letThrough = resolve;
    });
    const isPayoutRequest = (r) => new URL(r.url()).pathname === '/api/v1/vendor/payouts' && r.method() === 'POST';
    page.on('request', (r) => {
      if (isPayoutRequest(r)) requests.push(r);
    });
    await page.route('**/api/v1/vendor/payouts', async (route) => {
      if (route.request().method() === 'POST') await held;
      await route.continue();
    });

    const responded = page.waitForResponse((r) => isPayoutRequest(r.request()));
    await payMe.click();
    await expect.poll(() => requests.length, 'the page never sent the payout request').toBe(1);
    // In flight: it cannot be pressed a second time.
    await expect(payMe, 'the payout can be requested again while the first request is in flight').toBeDisabled();
    letThrough();

    const requested = await responded;
    expect(requested.status(), await requested.text()).toBe(201);
    await page.unroute('**/api/v1/vendor/payouts');
    // It carried a key and nothing else: no amount, no seller, no destination.
    expect(Object.keys(requested.request().postDataJSON())).toEqual(['idempotencyKey']);
    const made = (await requested.json()).data;
    expect(made.duplicate).toBe(false);
    const payout = made.payout;
    // The mock provider settles a transfer as it is asked for it.
    expect(payout).toMatchObject({ status: 'PAID', amount: available, currency: 'INR' });
    expect(payout.destination.last4).toBe(destination.last4);

    await expect(confirm).toHaveCount(0);
    expect(requests, 'the page asked for the payout more than once').toHaveLength(1);

    /* ---------------------------------------------------------------------- *
     * THE SELLER — sees it paid
     * ---------------------------------------------------------------------- */
    const after = await sellerMoney(request, vendorToken);
    await expect(figure(page, AVAILABLE)).toContainText(formatMoney(after.balance.available));
    await expect(figure(page, PAYING_OUT)).toContainText(formatMoney(after.balance.processing));
    await expect(figure(page, PAID_TO_DATE)).toContainText(formatMoney(after.balance.lifetime.paid));

    const payoutRow = main(page).getByText(payout.payoutNumber).locator('..');
    await expect(payoutRow).toContainText(formatMoney(payout.amount));
    await expect(payoutRow).toContainText('Paid');
    await expect(payoutRow).toContainText(`••••${destination.last4}`);
    await expect(main(page).getByText('No payouts yet')).toHaveCount(0);

    // The sale is no longer waiting, and there is nothing left to ask for.
    await expect(saleRow).toContainText('Withdrawn');
    await expect(saleRow).not.toContainText('Available');
    await expect(requestButton).toBeDisabled();
    await expect(requestButton).toHaveText(`Request ${formatMoney(0)}`);
    await expect(main(page).getByText('There is nothing available to withdraw.')).toBeVisible();

    // And it is still all there after a reload: it was the server's, not the page's.
    await page.reload();
    await settled(page);
    await expect(figure(page, PAID_TO_DATE)).toContainText(formatMoney(after.balance.lifetime.paid));
    await expect(main(page).getByText(payout.payoutNumber).locator('..')).toContainText('Paid');

    /* ---------------------------------------------------------------------- *
     * THE SERVER — the money, read back
     * ---------------------------------------------------------------------- */
    // Everything that was available went out, and only that.
    expect(after.balance).toMatchObject({ available: 0, payable: 0, held: before.balance.held, processing: before.balance.processing });
    expect(after.balance.lifetime.paid - before.balance.lifetime.paid).toBe(payout.amount);
    expect(payout.amount).toBe(Math.max(0, before.balance.payable) + earned);

    // Exactly one payout more than there was.
    const payoutsAfter = await sellerPayouts(request, vendorToken);
    expect(payoutsAfter).toHaveLength(payoutsBefore.length + 1);
    const added = payoutsAfter.filter((row) => !payoutsBefore.some((old) => old.id === row.id));
    expect(added.map((row) => row.id)).toEqual([payout.id]);

    // The order's lines are paid.
    for (const entry of await statementFor(request, vendorToken, order.orderNumber)) {
      expect(entry.state, `the ${entry.type} line of ${order.orderNumber} was not paid out`).toBe('PAID');
    }

    // The administrator's record of it: this seller's, made by the mock provider, once.
    const adminView = await request.get(`${API}/admin/payouts/${payout.id}`, bearer(adminToken));
    expect(adminView.status(), 'the administrator could not read the payout').toBe(200);
    const record = (await adminView.json()).data.payout;
    expect(record).toMatchObject({
      id: payout.id,
      payoutNumber: payout.payoutNumber,
      payeeType: 'SELLER',
      sellerId: seller,
      affiliateId: null,
      amount: payout.amount,
      status: 'PAID',
      provider: 'mock',
      initiatedByAdmin: false,
      attempts: 1,
    });
    expect(record.providerReference).toBeTruthy();
    expect(record.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(payout.amount);

    // The destination is this seller's own, and still usable.
    const ownDestination = await request.get(`${API}/vendor/payouts/destination`, bearer(vendorToken));
    expect((await ownDestination.json()).data.destination).toMatchObject({
      id: destination.id,
      status: 'VERIFIED',
      isPayable: true,
      last4: destination.last4,
    });

    /* ---------------------------------------------------------------------- *
     * WHO ELSE CAN SEE IT — nobody but the administrator
     * ---------------------------------------------------------------------- */
    // A second seller: it is not found, it is not in their list, and their destination is not this one.
    const strangerRead = await request.get(`${API}/vendor/payouts/${payout.id}`, bearer(otherVendorToken));
    expect(strangerRead.status(), 'another seller read this seller’s payout').toBe(404);
    expect((await sellerPayouts(request, otherVendorToken)).map((row) => row.id)).not.toContain(payout.id);
    const strangerDestination = (await (await request.get(`${API}/vendor/payouts/destination`, bearer(otherVendorToken))).json()).data.destination;
    expect(strangerDestination?.id ?? null).not.toBe(destination.id);
    const strangerAdminRead = await request.get(`${API}/admin/payouts/${payout.id}`, bearer(otherVendorToken));
    expect(strangerAdminRead.status()).toBe(403);

    // The seller themselves has no way into the administrator's view of it.
    expect((await request.get(`${API}/admin/payouts/${payout.id}`, bearer(vendorToken))).status()).toBe(403);
    expect((await request.get(`${API}/admin/payouts`, bearer(vendorToken))).status()).toBe(403);

    // A customer: not as a seller, and not as an administrator.
    for (const path of [`/vendor/payouts/${payout.id}`, '/vendor/payouts', '/vendor/payouts/destination', '/vendor/settlements/balance']) {
      const response = await request.get(`${API}${path}`, bearer(customerToken));
      expect(response.status(), `a customer read ${path}`).toBe(403);
    }
    for (const path of [`/admin/payouts/${payout.id}`, '/admin/payouts', '/admin/settlements/overview', '/admin/settlements/balances']) {
      const response = await request.get(`${API}${path}`, bearer(customerToken));
      expect(response.status(), `a customer read ${path}`).toBe(403);
    }
    const customerPays = await request.post(`${API}/vendor/payouts`, {
      ...bearer(customerToken),
      data: { idempotencyKey: `customer-attempt-${Date.now()}` },
    });
    expect(customerPays.status(), 'a customer requested a seller payout').toBe(403);

    // Nobody signed out reads it either.
    expect((await request.get(`${API}/vendor/payouts/${payout.id}`)).status()).toBe(401);
    expect((await request.get(`${API}/admin/payouts/${payout.id}`)).status()).toBe(401);

    // Only this seller's payouts answer to this seller; none of it is listed under the other one.
    const underOther = await request.get(`${API}/admin/payouts?sellerId=${otherSeller}&limit=100`, bearer(adminToken));
    expect(((await underOther.json()).data ?? []).map((row) => row.id)).not.toContain(payout.id);

    page.expectClean();

    /* ---------------------------------------------------------------------- *
     * THE ADMINISTRATOR — in a browser of their own, finds the payout
     * ---------------------------------------------------------------------- */
    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      const pageErrors = [];
      adminPage.on('pageerror', (error) => pageErrors.push(error.message));

      await signInAsAdmin(adminPage);
      const listed = adminPage.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/v1/admin/payouts' && r.request().method() === 'GET',
      );
      await adminPage.goto('/admin/payouts');
      const listedRows = (await (await listed).json()).data;
      await settled(adminPage);
      await expect(main(adminPage).getByRole('heading', { level: 1, name: 'Payouts', exact: true })).toBeVisible();

      // What the page was given for it is the record read above.
      const listedRow = listedRows.find((row) => row.id === payout.id);
      expect(listedRow, 'the payout is not in the list the administrator was given').toBeTruthy();
      expect(listedRow).toMatchObject({ sellerId: seller, amount: payout.amount, status: 'PAID', payeeType: 'SELLER' });
      // It appears once.
      await expect(main(adminPage).getByText(payout.payoutNumber)).toHaveCount(1);

      const card = main(adminPage).getByText(payout.payoutNumber).locator('../..');
      await expect(card).toContainText(formatMoney(payout.amount));
      await expect(card).toContainText('Paid');
      await expect(card).toContainText('Seller');
      await expect(card).not.toContainText('Affiliate');
      await expect(card).not.toContainText('manual');
      await expect(card).toContainText(`${destination.accountHolderName} ••••${destination.last4}`);
      await expect(card).toContainText('via mock');
      await expect(card).toContainText(record.providerReference);
      // Settled: there is nothing to retry and nothing to cancel.
      await expect(card.getByRole('button')).toHaveCount(0);

      // Filtered to what was paid to sellers, it is still there; to affiliates, it is not.
      await main(adminPage).getByLabel('Status').selectOption('PAID');
      await main(adminPage).getByLabel('Payee').selectOption('SELLER');
      await expect(main(adminPage).getByText(payout.payoutNumber)).toHaveCount(1);
      await main(adminPage).getByLabel('Payee').selectOption('AFFILIATE');
      await expect(main(adminPage).getByText(payout.payoutNumber)).toHaveCount(0);

      expect(pageErrors).toEqual([]);
    } finally {
      await adminContext.close();
    }

    // Looking at it changed nothing: still one payout, still paid.
    expect(await sellerPayouts(request, vendorToken)).toHaveLength(payoutsBefore.length + 1);
    const final = await sellerMoney(request, vendorToken);
    expect(final.balance).toMatchObject({ available: 0, lifetime: { paid: after.balance.lifetime.paid } });
    console.log(
      `[60] payout ${payout.payoutNumber}: amount ${payout.amount}, status ${record.status}, provider ${record.provider}; ` +
        `available ${available} -> ${final.balance.available}; paid to date ${before.balance.lifetime.paid} -> ${final.balance.lifetime.paid}; ` +
        `destination ${destination.status}`,
    );
  });
});
