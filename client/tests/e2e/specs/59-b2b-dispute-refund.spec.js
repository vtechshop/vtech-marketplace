import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  A WHOLESALE DISPUTE, FROM THE BUYER'S COMPLAINT TO THE REFUND
 * ==========================================================================
 *
 * A dispute is the one complete way a business buyer gets money back once the
 * goods have moved. It crosses three accounts and it ends in a real refund, and
 * every step of it exists and is tested at the API — but nobody has ever taken
 * it through the screens. This does:
 *
 *   the buyer          opens a dispute on a shipped order, from the order's page
 *   the supplier       finds it in their disputes, reads it and answers
 *   the administrator  takes it for review and decides it for the buyer — which
 *                      refunds the order in full
 *   the buyer          sees it resolved, and the refund on the order
 *
 * EVERY ONE OF THOSE IS DONE IN THE PAGE. The test opens no dispute, sends no
 * response and records no decision itself.
 *
 * THE MONEY IS JUDGED ON THE SERVER. What the pages say is checked, but the
 * amount refunded, that it equals what was paid, and that it happened once are
 * read back from the server at the end.
 *
 * AND IT IS THE ADMINISTRATOR'S DECISION ALONE. The supplier the dispute is
 * against, a second supplier, and a customer are each shown — in the page and
 * by the server — that they cannot decide it; a second supplier cannot even
 * read it.
 *
 * WHAT IS ARRANGED FIRST, over the accounts' own APIs and as 54 and 55 arrange
 * it: a wholesale order, paid by the gateway's signed callback, and dispatched
 * by its supplier. The product's stock is set by this spec and put back.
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
    data: { setTo: reserved + available, reason: 'E2E wholesale dispute check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E wholesale dispute check — restore' },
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
    data: { orderId, method: 'UPI', idempotencyKey: `wholesale-dispute-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  expect(attempt.status(), await attempt.text()).toBeLessThan(400);
  const { paymentId } = (await attempt.json()).data.payment;

  const view = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  const { providerPaymentId, amount } = (await view.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_wholesale_dispute_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'wholesale_dispute_ref',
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

/** The supplier's own fulfilment calls, as far as a dispatched consignment. */
async function shipOrder(request, vendorToken, orderId) {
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
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `dispute-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${created.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Dispute Test Freight', trackingReference: `DSP-${orderId.slice(-6).toUpperCase()}` },
    }),
  );
}

/** The order's payments, as the administrator's reconciliation view holds them. */
async function paymentsFor(request, adminToken, orderId) {
  const list = await request.get(`${API}/admin/payments?orderId=${orderId}&limit=20`, bearer(adminToken));
  expect(list.status()).toBe(200);
  const payments = [];
  for (const row of (await list.json()).data ?? []) {
    const one = await request.get(`${API}/admin/payments/${row.id}`, bearer(adminToken));
    payments.push((await one.json()).data.payment);
  }
  return payments;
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

/** The page is not the administrator's dispute desk: no heading, no cases, no way to decide. */
async function expectNoDisputeDesk(page, who) {
  await page.goto('/admin/disputes');
  await settled(page);
  await expect(main(page).getByRole('heading', { level: 1, name: 'Disputes', exact: true }), `${who} was shown the dispute desk`).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(decide|review|take for review|record decision)$/i })).toHaveCount(0);
  await expect(page.locator('body')).toContainText(/access denied|forbidden|not have permission/i);
}

test.describe('a wholesale dispute is raised, answered and decided', () => {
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

  test('the buyer raises it, the supplier answers, the administrator finds for the buyer, and the order is refunded in full', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(300_000);
    await setAvailable(request, vendorToken, helmet, 500);
    const order = await placeWholesaleOrder(request, { buyerToken, vendorToken }, helmet);
    await payAtGateway(request, { buyerToken, adminToken }, order.id);
    await shipOrder(request, vendorToken, order.id);

    // What was paid — the figure every refund below is measured against.
    const [paidPayment] = await paymentsFor(request, adminToken, order.id);
    expect(paidPayment).toMatchObject({ status: 'PAID', refundedAmount: 0 });
    const paid = paidPayment.amount;
    expect(paid).toBe(order.totals.grandTotal);
    expect((await buyerOrder(request, buyerToken, order.id)).order).toMatchObject({
      status: 'SHIPPED',
      paymentStatus: 'VERIFIED',
      refundedAmount: 0,
      disputeId: null,
    });

    const buyerOrderPage = `/b2b/orders/${order.id}`;
    const complaint = 'Fourteen of the hundred helmets arrived with cracked shells and two cartons were crushed.';
    const answer = 'We are sorry. The pallet was intact when it left us; please send photographs of the cartons.';

    // -------------------------------------------------------------- THE BUYER
    await signIn('b2bBuyer');
    await page.goto(buyerOrderPage);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(orderStatus(page)).toHaveText('Shipped');
    await expect(main(page).getByText('This order is in dispute')).toHaveCount(0);
    await expect(action(page, 'Confirm delivery')).toBeVisible();

    // OPEN A DISPUTE, through the order's own dialog.
    await action(page, 'Open a dispute').click();
    const dialog = page.getByRole('dialog', { name: 'Open a dispute' });
    await expect(dialog).toBeVisible();
    // Too little to say anything is not enough to raise one.
    await dialog.getByLabel('What happened?').fill('Damaged');
    await expect(dialog.getByRole('button', { name: 'Open the dispute', exact: true })).toBeDisabled();
    await dialog.getByLabel('Reason').selectOption('DAMAGED');
    await dialog.getByLabel('What happened?').fill(complaint);
    const [opened] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/v1/customer/b2b/disputes' && r.request().method() === 'POST',
      ),
      dialog.getByRole('button', { name: 'Open the dispute', exact: true }).click(),
    ]);
    expect(opened.status(), await opened.text()).toBeLessThan(300);
    const dispute = (await opened.json()).data.dispute;
    expect(dispute).toMatchObject({ orderId: order.id, reason: 'DAMAGED', status: 'OPEN' });
    await expect(dialog).toHaveCount(0);

    // THE ORDER IS FROZEN: disputed, and nothing that would move it is offered.
    await expect(orderStatus(page)).toHaveText('Disputed');
    await expect(main(page).getByText('This order is in dispute')).toBeVisible();
    for (const name of ['Confirm delivery', 'Open a dispute', 'Cancel order', 'Request a refund']) {
      await expect(action(page, name), `“${name}” is still offered on a disputed order`).toHaveCount(0);
    }
    expect((await buyerOrder(request, buyerToken, order.id)).order).toMatchObject({
      status: 'DISPUTED',
      disputeId: dispute.id,
      refundedAmount: 0,
    });

    // THE DISPUTE, from the order: theirs, as they wrote it, and unanswered.
    await main(page).getByRole('button', { name: 'Open the dispute', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/b2b/disputes/${dispute.id}$`));
    await settled(page);
    await expect(main(page)).toContainText(dispute.disputeNumber);
    await expect(main(page)).toContainText(complaint);
    await expect(main(page)).toContainText('Arrived damaged');
    await expect(main(page).getByText('The supplier has not responded yet.')).toBeVisible();
    // And it is in their list.
    await page.goto('/b2b/disputes');
    await settled(page);
    await expect(main(page).getByRole('link', { name: dispute.disputeNumber })).toBeVisible();
    page.expectClean();

    // ----------------------------------------------------------- THE SUPPLIER
    await signOut(page);
    await signIn('vendor');
    await page.goto('/vendor/b2b/disputes');
    await settled(page);
    await main(page).getByRole('link', { name: dispute.disputeNumber }).click();
    await expect(page).toHaveURL(new RegExp(`/vendor/b2b/disputes/${dispute.id}$`));
    await settled(page);
    await expect(main(page)).toContainText(dispute.disputeNumber);
    await expect(main(page)).toContainText(complaint);
    // It is about THEIR order: the dispute leads to it, on their own desk.
    await expect(main(page).getByRole('link').filter({ hasText: 'Open the order' })).toHaveAttribute(
      'href',
      `/vendor/b2b/orders/${order.id}`,
    );
    // The supplier answers. Deciding is not theirs: no such control is on the page.
    await expect(page.getByRole('button', { name: /^(decide|take for review|record decision)$/i })).toHaveCount(0);
    await expect(action(page, 'Withdraw the dispute')).toHaveCount(0);
    await main(page).getByLabel('Your response').fill(answer);
    await main(page).getByLabel('Proposed resolution').fill('Replace the damaged units at no charge.');
    const [responded] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === `/api/v1/vendor/b2b/disputes/${dispute.id}/responses` &&
          r.request().method() === 'POST',
      ),
      action(page, 'Send').click(),
    ]);
    expect(responded.status(), await responded.text()).toBeLessThan(300);
    await expect(main(page).getByText(answer)).toBeVisible();
    await expect(main(page).getByText('Proposed: Replace the damaged units at no charge.')).toBeVisible();
    await expect(main(page).getByText('No response from you yet.')).toHaveCount(0);
    page.expectClean();

    // The supplier concerned cannot reach the dispute desk, in the page or on the server.
    await expectNoDisputeDesk(page, 'the supplier');
    const resolveUrl = `${API}/admin/disputes/${dispute.id}/resolve`;
    const asVendor = await request.post(resolveUrl, { ...bearer(vendorToken), data: { outcome: 'SELLER_FAVOURED' } });
    expect(asVendor.status(), 'the supplier concerned decided their own dispute').toBe(403);
    expect((await request.get(`${API}/admin/disputes`, bearer(vendorToken))).status()).toBe(403);
    page.expectClean();

    // ------------------------------------------------------ ANOTHER SUPPLIER
    await signOut(page);
    await signIn('vendorB');
    const before = page.networkFailures.length;
    const refused = page.waitForResponse(
      (r) => new URL(r.url()).pathname === `/api/v1/vendor/b2b/disputes/${dispute.id}`,
    );
    await page.goto(`/vendor/b2b/disputes/${dispute.id}`);
    const refusal = await refused;
    expect([403, 404], `another supplier was answered ${refusal.status()} for this dispute`).toContain(refusal.status());
    await settled(page);
    await expect(main(page)).not.toContainText(complaint);
    await expect(main(page)).not.toContainText(order.orderNumber);
    await page.goto('/vendor/b2b/disputes');
    await settled(page);
    await expect(main(page).getByText(dispute.disputeNumber)).toHaveCount(0);
    // The only thing that failed for them is that refusal.
    const theirs = page.networkFailures.slice(before);
    expect(theirs.length).toBeGreaterThan(0);
    for (const failure of theirs) {
      expect(failure).toMatch(new RegExp(`^GET \\S+/api/v1/vendor/b2b/disputes/${dispute.id} — HTTP (403|404)$`));
    }
    const failuresSoFar = page.networkFailures.length;

    // ------------------------------------------------------------ A CUSTOMER
    await signOut(page);
    await signIn('customer');
    await expectNoDisputeDesk(page, 'a customer');
    const customerToken = await tokenFor(request, 'customer');
    const asCustomer = await request.post(resolveUrl, { ...bearer(customerToken), data: { outcome: 'BUYER_FAVOURED' } });
    expect(asCustomer.status(), 'a customer decided a dispute').toBe(403);
    // None of those refusals moved anything.
    expect((await paymentsFor(request, adminToken, order.id))[0].refundedAmount).toBe(0);
    expect((await buyerOrder(request, buyerToken, order.id)).order.status).toBe('DISPUTED');

    // ------------------------------------------------------ THE ADMINISTRATOR
    await signOut(page);
    await signIn('admin');
    await page.goto('/admin/disputes');
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Disputes', exact: true })).toBeVisible();
    const caseCard = main(page).locator('.rounded-card').filter({ hasText: dispute.disputeNumber });
    await expect(caseCard).toContainText('Seller Responded');
    await caseCard.getByRole('button', { name: 'Review', exact: true }).click();

    // BOTH SIDES, read before deciding.
    const caseDialog = page.getByRole('dialog').filter({ hasText: dispute.disputeNumber }).first();
    await expect(caseDialog).toContainText(complaint);
    await expect(caseDialog).toContainText(answer);
    await expect(caseDialog).toContainText('Seller');

    // TAKEN FOR REVIEW.
    const [reviewed] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname.startsWith(`/api/v1/admin/disputes/${dispute.id}`) && r.request().method() === 'POST',
      ),
      caseDialog.getByRole('button', { name: 'Take for review', exact: true }).click(),
    ]);
    expect(reviewed.status(), await reviewed.text()).toBeLessThan(300);
    await expect(page.getByRole('dialog', { name: `${dispute.disputeNumber} — Under Review` })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Take for review', exact: true })).toHaveCount(0);

    // DECIDED FOR THE BUYER, in full — through the panel and its second ask.
    await page.getByRole('button', { name: 'Decide', exact: true }).click();
    const decide = page.getByRole('dialog', { name: `Decide ${dispute.disputeNumber}` });
    await expect(decide).toBeVisible();
    // Nothing can be recorded until an outcome is chosen.
    await expect(decide.getByRole('button', { name: 'Record decision', exact: true })).toBeDisabled();
    await decide.getByLabel('Outcome').selectOption('BUYER_FAVOURED');
    await expect(decide).toContainText('The full remaining refundable amount is returned to the buyer.');
    await decide.getByLabel('Note (optional)').fill('Photographs confirm transit damage.');
    await decide.getByRole('button', { name: 'Record decision', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Confirm this decision' });
    await expect(confirm).toContainText('The buyer will be refunded the full remaining amount on this order.');
    await expect(confirm).toContainText('the order is closed as Refunded');
    // Asked, and not yet decided: no money has moved.
    expect((await paymentsFor(request, adminToken, order.id))[0].refundedAmount).toBe(0);
    const [resolved] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/v1/admin/disputes/${dispute.id}/resolve` && r.request().method() === 'POST',
      ),
      confirm.getByRole('button', { name: 'Yes, decide it', exact: true }).click(),
    ]);
    expect(resolved.status(), await resolved.text()).toBe(200);
    expect((await resolved.json()).data.refunded, 'the decision refunded something other than what was paid').toBe(paid);
    await expect(confirm).toHaveCount(0);
    await expect(decide).toHaveCount(0);

    // THE DESK SHOWS IT DECIDED, and what the decision was.
    await expect(caseCard).toContainText('Resolved');
    await caseCard.getByRole('button', { name: 'View', exact: true }).click();
    const decided = page.getByRole('dialog').filter({ hasText: dispute.disputeNumber }).first();
    await expect(decided).toContainText('Already decided');
    await expect(decided).toContainText(`${formatMoney(paid)} refunded`);
    await expect(decided).toContainText('Photographs confirm transit damage.');
    // A decided case offers no second decision.
    await expect(page.getByRole('button', { name: /^(decide|take for review)$/i })).toHaveCount(0);
    await decided.getByRole('button', { name: 'Close', exact: true }).first().click();
    expect(page.networkFailures.slice(failuresSoFar), 'the administrator’s pages had a failed request').toEqual([]);

    // -------------------------------------------------------- THE BUYER AGAIN
    await signOut(page);
    await signIn('b2bBuyer');
    await page.goto(`/b2b/disputes/${dispute.id}`);
    await settled(page);
    await expect(main(page)).toContainText(dispute.disputeNumber);
    await expect(main(page)).toContainText('Resolved');
    await expect(main(page)).toContainText(`Buyer Favoured · ${formatMoney(paid)} refunded`);
    await expect(main(page)).toContainText(answer);
    // Decided: nothing more to send, nothing to withdraw.
    await expect(main(page).getByLabel('Your response')).toHaveCount(0);
    await expect(action(page, 'Withdraw the dispute')).toHaveCount(0);

    await page.goto(buyerOrderPage);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(main(page)).toContainText(`${formatMoney(paid)} has been refunded to your original payment method.`);
    await expect(main(page)).toContainText(/payment status:\s*refunded/i);
    // The order is over: refunded in full, so it is REFUNDED — not Disputed, and
    // not back to Shipped, where it could still be "confirmed delivered".
    await expect(orderStatus(page)).toHaveText('Refunded');
    await expect(main(page).getByText('This order is in dispute'), 'a decided dispute is still announced on the order').toHaveCount(0);
    await expect(main(page).getByText(/fulfilment is paused until it is settled/i)).toHaveCount(0);
    for (const name of ['Confirm delivery', 'Open a dispute', 'Cancel order', 'Request a refund']) {
      await expect(action(page, name), `“${name}” is offered on a refunded order`).toHaveCount(0);
    }
    await expect(main(page).getByRole('button', { name: /^pay now$/i })).toHaveCount(0);

    // ------------------------------------------------- THE SERVER, READ BACK
    const finalDispute = (await (await request.get(`${API}/customer/b2b/disputes/${dispute.id}`, bearer(buyerToken))).json()).data.dispute;
    expect(finalDispute.status).toBe('RESOLVED');
    expect(finalDispute.isLive).toBe(false);
    expect(finalDispute.resolution).toMatchObject({ outcome: 'BUYER_FAVOURED', refundAmount: paid });

    const payments = await paymentsFor(request, adminToken, order.id);
    expect(payments, 'the order has more than the one payment it was paid with').toHaveLength(1);
    const [payment] = payments;
    expect(payment.amount).toBe(paid);
    expect(payment.refundedAmount, 'the refund is not exactly what was paid').toBe(paid);
    expect(payment.status).toBe('REFUNDED');
    expect(payment.refundableAmount).toBe(0);
    // One refund, for the whole amount — not two halves, and not twice.
    expect(payment.refunds.map((refund) => [refund.amount, refund.status])).toEqual([[paid, 'COMPLETED']]);

    const finalOrder = (await buyerOrder(request, buyerToken, order.id)).order;
    expect(finalOrder.channel).toBe('B2B');
    expect(finalOrder.paymentStatus).toBe('REFUNDED');
    expect(finalOrder.refundedAmount).toBe(paid);
    // Refunded in full, so the order ends at REFUNDED and is released from its
    // dispute: no longer linked to one, and with nothing left for anyone to do.
    expect(finalOrder.status).toBe('REFUNDED');
    expect(finalOrder.disputeId, 'the order is still linked to its closed dispute').toBeNull();
    const flags = await buyerOrder(request, buyerToken, order.id);
    expect(flags).toMatchObject({
      canConfirmDelivery: false,
      canCancel: false,
      canRequestRefund: false,
      canDispute: false,
    });
    // Neither side can confirm a delivery on it, asked directly.
    const buyerConfirm = await request.post(`${API}/customer/b2b/orders/${order.id}/confirm-delivery`, { ...bearer(buyerToken), data: {} });
    expect(buyerConfirm.status(), 'the buyer confirmed delivery of a refunded order').toBe(409);
    const supplierConfirm = await request.post(`${API}/vendor/b2b/orders/${order.id}/confirm-delivery`, { ...bearer(vendorToken), data: {} });
    expect(supplierConfirm.status(), 'the supplier recorded delivery of a refunded order').toBe(409);

    // Deciding it again changes nothing: the standing decision, and no second refund.
    const again = await request.post(resolveUrl, { ...bearer(adminToken), data: { outcome: 'BUYER_FAVOURED' } });
    expect(again.status()).toBeLessThan(300);
    const afterAgain = (await paymentsFor(request, adminToken, order.id))[0];
    expect(afterAgain.refundedAmount).toBe(paid);
    expect(afterAgain.refunds).toHaveLength(1);

    // And after all of that the order has not moved.
    expect((await buyerOrder(request, buyerToken, order.id)).order.status).toBe('REFUNDED');

    expect(page.consoleErrors).toEqual([]);
    expect(page.networkFailures.slice(failuresSoFar), 'a request failed after the refusals this test asked for').toEqual([]);
  });

  test('a dispute the buyer withdraws puts a shipped order back to Shipped, with nothing left saying it is in dispute', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(180_000);
    await setAvailable(request, vendorToken, helmet, 500);
    const order = await placeWholesaleOrder(request, { buyerToken, vendorToken }, helmet);
    await payAtGateway(request, { buyerToken, adminToken }, order.id);
    await shipOrder(request, vendorToken, order.id);
    const [paidPayment] = await paymentsFor(request, adminToken, order.id);

    await signIn('b2bBuyer');
    await page.goto(`/b2b/orders/${order.id}`);
    await settled(page);
    await expect(orderStatus(page)).toHaveText('Shipped');

    // RAISED, through the order's own dialog.
    await action(page, 'Open a dispute').click();
    const dialog = page.getByRole('dialog', { name: 'Open a dispute' });
    await dialog.getByLabel('Reason').selectOption('LATE');
    await dialog.getByLabel('What happened?').fill('The consignment has not arrived and the carrier has no record of it.');
    const [opened] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/v1/customer/b2b/disputes' && r.request().method() === 'POST',
      ),
      dialog.getByRole('button', { name: 'Open the dispute', exact: true }).click(),
    ]);
    expect(opened.status(), await opened.text()).toBeLessThan(300);
    const dispute = (await opened.json()).data.dispute;
    await expect(orderStatus(page)).toHaveText('Disputed');
    await expect(action(page, 'Confirm delivery')).toHaveCount(0);

    // WITHDRAWN, from the dispute's own page.
    await main(page).getByRole('button', { name: 'Open the dispute', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/b2b/disputes/${dispute.id}$`));
    await settled(page);
    const [withdrawn] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === `/api/v1/customer/b2b/disputes/${dispute.id}/withdraw` &&
          r.request().method() === 'POST',
      ),
      action(page, 'Withdraw the dispute').click(),
    ]);
    expect(withdrawn.status(), await withdrawn.text()).toBe(200);
    await expect(action(page, 'Withdraw the dispute')).toHaveCount(0);
    await expect(main(page).getByLabel('Your response')).toHaveCount(0);

    // THE ORDER IS BACK WHERE IT STOOD — Shipped — and carries on from there.
    await page.goto(`/b2b/orders/${order.id}`);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(order.orderNumber);
    await expect(orderStatus(page)).toHaveText('Shipped');
    await expect(main(page).getByText('This order is in dispute'), 'a withdrawn dispute is still announced on the order').toHaveCount(0);
    await expect(main(page).getByText(/fulfilment is paused until it is settled/i)).toHaveCount(0);
    await expect(action(page, 'Confirm delivery')).toBeVisible();
    // It has had its dispute: a second one is not offered.
    await expect(action(page, 'Open a dispute')).toHaveCount(0);

    // The server agrees, and no money moved.
    const after = await buyerOrder(request, buyerToken, order.id);
    expect(after.order).toMatchObject({ status: 'SHIPPED', disputeId: null, paymentStatus: 'VERIFIED', refundedAmount: 0 });
    expect(after).toMatchObject({ canConfirmDelivery: true, canDispute: false });
    const [payment] = await paymentsFor(request, adminToken, order.id);
    expect(payment).toMatchObject({ status: 'PAID', refundedAmount: 0, amount: paidPayment.amount });
    expect(payment.refunds).toHaveLength(0);

    // And it really does carry on: delivery is confirmed with the page's own button.
    const [confirmed] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === `/api/v1/customer/b2b/orders/${order.id}/confirm-delivery` &&
          r.request().method() === 'POST',
      ),
      action(page, 'Confirm delivery').click(),
    ]);
    expect(confirmed.status()).toBe(200);
    await expect(orderStatus(page)).toHaveText('Delivered');

    page.expectClean();
  });
});
