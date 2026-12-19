import crypto from 'node:crypto';
import { test, expect, settled, expectRendered, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE NARROW PHONE: 320, 360 AND 390 PIXELS
 * ==========================================================================
 *
 * 13-responsive walks the LIST pages of the storefront, the customer area, the
 * wholesale area and the admin console across eight widths, and other specs
 * measure a page or two of their own. What none of them measures is where the
 * long strings live — a single order, a single request, a form — nor any of the
 * seller's screens below 390px, nor 360px at all. An order number, a quotation
 * number or a tracking note that will not wrap is exactly what pushes a page
 * past a narrow screen, and it is on those pages, not on the lists.
 *
 * So this measures those, and only those, at the three narrow widths:
 *
 *   the customer   one order, its payment page, and the cancel confirmation
 *   the buyer      one wholesale order, and the request-for-quote form
 *   the seller     home, dashboard, products, a product's editor, stock,
 *                  orders, one order, requests, earnings — and the header's
 *                  Workspaces panel
 *   the admin      categories, payments, stock — and the open Console menu
 *
 * WHAT IS MEASURED IS THE DOCUMENT, not a picture: how far it scrolls sideways,
 * and, when it does, which elements run past the screen (leaving out anything
 * inside a strip that is meant to scroll within the screen). Neither <html> nor
 * <body> may be hiding the overflow instead of fitting.
 *
 * THIS IS WIDTH TESTING, NOT A DEVICE. The widths are set on the page, so 320
 * and 360 are a narrow viewport in the run's browser — under the iPhone project
 * that is WebKit with touch, but it is not "an iPhone at 320px", and it is not
 * claimed to be. The journeys by touch are 44 to 52; this takes none of them.
 *
 * The orders it looks at are placed over the accounts' own APIs: the customer's
 * order and its signed gateway confirmation as 48-mobile-orders does, the
 * wholesale order by a request, a quotation and an acceptance.
 *
 * PHONE PROJECTS ONLY — see 44-mobile-storefront.
 */

test.skip(({ isMobile }) => !isMobile, 'narrow-phone layout: runs only under a mobile device project');

const API = `${API_URL}/api/v1`;
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const WIDTHS = [320, 360, 390];

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

async function defaultAddress(request, token) {
  const body = (await (await request.get(`${API}/customer/addresses`, bearer(token))).json()).data;
  const addresses = body?.addresses ?? body ?? [];
  return addresses.find((a) => a.isDefault) ?? addresses[0];
}

/** A retail product the seeded vendor owns, with the stock it started with. */
async function vendorProduct(request, vendorToken) {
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

async function stockOf(request, vendorToken, productId) {
  const response = await request.get(`${API}/vendor/inventory/${productId}`, bearer(vendorToken));
  return (await response.json()).data.inventory.buckets.ALL;
}

async function setAvailable(request, vendorToken, product, available) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + available, reason: 'E2E narrow-phone check' },
  });
  expect(response.status()).toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E narrow-phone check — restore' },
  });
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
  return (await placed.json()).data.order.id;
}

/** The customer opens a UPI attempt; the gateway confirms it, signed. */
async function payAtGateway(request, { customerToken, adminToken }, orderId) {
  const attempt = await request.post(`${API}/customer/payments`, {
    ...bearer(customerToken),
    data: { orderId, method: 'UPI', idempotencyKey: `narrow-${Date.now()}-${Math.random().toString(36).slice(2)}` },
  });
  expect(attempt.status(), await attempt.text()).toBeLessThan(400);
  const { paymentId } = (await attempt.json()).data.payment;
  const adminView = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  const { providerPaymentId, amount } = (await adminView.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_narrow_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'narrow_ref',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

/** A wholesale order: the buyer asks, the supplier quotes, the buyer accepts. */
async function placeWholesaleOrder(request) {
  const buyerToken = await tokenFor(request, 'b2bBuyer');
  const vendorToken = await tokenFor(request, 'vendor');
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
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const product = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();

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
  const orders = (await (await request.get(`${API}/customer/b2b/orders?limit=5`, bearer(buyerToken))).json()).data;
  const order = orders.find((entry) => entry.b2b?.quotationId === quotationId) ?? orders[0];
  expect(order, 'the accepted quotation produced no wholesale order').toBeTruthy();
  return order.id;
}

/** The seeded wholesale helmet every wholesale order here is for, with the stock it started with. */
async function wholesaleHelmet(request, { buyerToken, vendorToken }) {
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const found = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(found, 'the seeded GuardPro helmet').toBeTruthy();
  return { id: found.id, name: found.name, onHand: (await stockOf(request, vendorToken, found.id)).onHand };
}

/** A request with one submitted quotation on it, not accepted — something to compare. */
async function quotedRequest(request, { buyerToken, vendorToken }, helmet) {
  const raised = await request.post(`${API}/customer/b2b/rfqs`, {
    ...bearer(buyerToken),
    data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: helmet.id, quantity: 150, targetUnitPrice: 50000 }], requirements: 'ISI marked, palletised.' },
  });
  expect(raised.status(), await raised.text()).toBe(201);
  const { rfq } = (await raised.json()).data;
  const quoted = await request.post(`${API}/vendor/b2b/rfqs/${rfq.id}/quotations`, {
    ...bearer(vendorToken),
    data: {
      lines: [{ productId: helmet.id, quantity: 150, unitPrice: 51250 }],
      terms: { deliveryDays: 12, paymentTerms: '45 days net, 2% early settlement' },
      submit: true,
    },
  });
  expect(quoted.status(), await quoted.text()).toBeLessThan(300);
  return rfq;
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
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `narrow-ship-${orderId}` } }),
  );
  const consignment = { carrier: 'Narrow Width Freight & Logistics', tracking: `NRW-${orderId.slice(-8).toUpperCase()}` };
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${created.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: consignment.carrier, trackingReference: consignment.tracking },
    }),
  );
  return { ...consignment, shipmentNumber: created.data.shipment.shipmentNumber };
}

/** A dispute the buyer raises on their own order, with one answer from the supplier. */
async function openDispute(request, { buyerToken, vendorToken }, orderId) {
  const description =
    'Twelve of the hundred helmets arrived with cracked shells and the outer cartons were crushed on one side.';
  const opened = await request.post(`${API}/customer/b2b/disputes`, {
    ...bearer(buyerToken),
    data: { orderId, reason: 'DAMAGED', description },
  });
  expect(opened.status(), await opened.text()).toBeLessThan(300);
  const { dispute } = (await opened.json()).data;
  const reply = 'We are sorry to hear it. Please send photographs of the cartons and we will arrange replacements.';
  const answered = await request.post(`${API}/vendor/b2b/disputes/${dispute.id}/responses`, {
    ...bearer(vendorToken),
    data: { body: reply, proposedResolution: 'Replace the twelve damaged units at no charge.' },
  });
  expect(answered.status(), await answered.text()).toBeLessThan(300);
  return { id: dispute.id, disputeNumber: dispute.disputeNumber, description, reply };
}

/** The document at this width: its sideways scroll, and what causes it. */
async function measure(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const overflow = root.scrollWidth - window.innerWidth;
    /** Inside a strip that scrolls within the screen: meant to, and not the page's fault. */
    const contained = (node) => {
      for (let el = node.parentElement; el; el = el.parentElement) {
        if (getComputedStyle(el).overflowX !== 'visible' && el.getBoundingClientRect().right <= window.innerWidth + 1) {
          return true;
        }
      }
      return false;
    };
    return {
      overflow,
      htmlOverflowX: getComputedStyle(root).overflowX,
      bodyOverflowX: getComputedStyle(document.body).overflowX,
      culprits:
        overflow > 1
          ? [...document.querySelectorAll('body *')]
              .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !contained(el))
              .slice(0, 8)
              .map((el) => {
                const box = el.getBoundingClientRect();
                return `<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 70)}"> right=${Math.round(box.right)} width=${Math.round(box.width)} "${el.textContent.trim().slice(0, 36)}"`;
              })
          : [],
    };
  });
}

/** The page, as it stands, fits the screen it is on. Soft: every page is judged. */
async function expectFits(page, what) {
  const { width } = page.viewportSize();
  const m = await measure(page);
  const at = `${what} at ${width}px`;
  expect.soft(m.htmlOverflowX, `${at}: <html> hides horizontal overflow instead of fitting`).not.toMatch(/hidden|clip/);
  expect.soft(m.bodyOverflowX, `${at}: <body> hides horizontal overflow instead of fitting`).not.toMatch(/hidden|clip/);
  expect
    .soft(m.overflow, `${at}: the page scrolls sideways by ${m.overflow}px\n${m.culprits.join('\n')}`)
    .toBeLessThanOrEqual(1);
}

/** Something opened over the page — a panel, a menu, a dialog — sits inside the screen. */
async function expectInside(page, locator, what) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const { width } = page.viewportSize();
  const at = `${what} at ${width}px`;
  expect.soft(box.x, `${at} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect.soft(box.x + box.width, `${at} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

/** Open each path at each narrow width, and judge it. */
async function sweep(page, paths) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of paths) {
      await page.goto(path);
      await settled(page);
      await expect(page, `${path} redirected away`).toHaveURL(new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      await expectRendered(page);
      await expectFits(page, path);
    }
  }
}

const main = (page) => page.locator('#main-content');

test.describe('at 320, 360 and 390 pixels', () => {
  let vendorToken;
  let product;
  /** The wholesale product, once a test here has set its stock — put back with the rest. */
  let helmet = null;

  /**
   * The customer's orders are for a product whose stock this spec sets itself.
   * The suite shares one database, and by the time this runs the catalogue's
   * own stock is whatever earlier specs left of it.
   */
  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    vendorToken = await tokenFor(request, 'vendor');
    product = await vendorProduct(request, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the stock as the other specs expect it.
    const request = await playwright.request.newContext();
    await restore(request, vendorToken, product);
    // The retail product and the wholesale helmet can be ONE item — the seeded
    // helmet is sold on both channels. Its baseline is then the retail one, taken
    // here before anything touched it; the helmet's own was taken after the
    // customer test above had squeezed the same shelf to 20, and restoring that
    // second would undo the first and leave nothing available to the specs after.
    if (helmet && helmet.id !== product.id) await restore(request, vendorToken, helmet);
    await request.dispose();
  });

  test('the customer: one order, its payment page, and the cancel confirmation', async ({ page, signIn, request }) => {
    test.setTimeout(180_000);
    const customerToken = await tokenFor(request, 'customer');
    const adminToken = await tokenFor(request, 'admin');
    await setAvailable(request, vendorToken, product, 20);
    const unpaid = await placeRetailOrder(request, customerToken, product);
    const paid = await placeRetailOrder(request, customerToken, product);
    await payAtGateway(request, { customerToken, adminToken }, paid);

    await signIn('customer');
    await sweep(page, [`/orders/${unpaid}`, `/orders/${unpaid}/pay`, `/orders/${paid}`, `/orders/${paid}/pay`]);

    // The cancel confirmation, at each width: inside the screen, and nothing pushed wide.
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/orders/${unpaid}`);
      await settled(page);
      const cancel = main(page).getByRole('button', { name: /^cancel order$/i });
      await expectInside(page, cancel, 'Cancel order');
      await cancel.tap();
      const dialog = page.getByRole('dialog');
      await expectInside(page, dialog, 'the cancel confirmation');
      for (const button of await dialog.getByRole('button').all()) {
        await expectInside(page, button, `the confirmation's “${(await button.innerText()).trim()}” button`);
      }
      // The page behind is not measured here: an open dialog locks the page's
      // scrolling on purpose, so its sideways scroll says nothing while one is
      // up. It was measured, unlocked, by the sweep above.
    }
    page.expectClean();
  });

  test('the wholesale buyer: one wholesale order, and the request-for-quote form', async ({ page, signIn, request }) => {
    test.setTimeout(180_000);
    // The helmet's stock is set here, like the retail product's above: by now the
    // shared database holds whatever earlier specs — and earlier projects — left.
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    helmet ??= await wholesaleHelmet(request, { buyerToken, vendorToken });
    await setAvailable(request, vendorToken, helmet, 500);
    const orderId = await placeWholesaleOrder(request);
    await signIn('b2bBuyer');
    await sweep(page, [`/b2b/orders/${orderId}`, '/b2b/rfqs/new']);

    // The order's cards are whole at every width: each one's edges are on the screen.
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/b2b/orders/${orderId}`);
      await settled(page);
      for (const title of ['What you ordered', 'History', 'Payment', 'Delivering to']) {
        const card = main(page).locator('.rounded-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
        await card.scrollIntoViewIfNeeded();
        await expectInside(page, card, `the “${title}” card`);
      }
    }
    page.expectClean();
  });

  test('the wholesale buyer’s other screens: comparing quotations, orders and disputes with rows in them, a shipped order, a dispute, and paying', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(300_000);
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    const adminToken = await tokenFor(request, 'admin');
    const tokens = { buyerToken, vendorToken };
    helmet ??= await wholesaleHelmet(request, tokens);
    await setAvailable(request, vendorToken, helmet, 1000);

    // What there is to look at: a request with a quotation to compare, an order
    // still unpaid, and an order paid and shipped — placed, paid for and
    // dispatched by the accounts that own each step.
    const compared = await quotedRequest(request, tokens, helmet);
    const unpaidId = await placeWholesaleOrder(request);
    const shippedId = await placeWholesaleOrder(request);
    await payAtGateway(request, { customerToken: buyerToken, adminToken }, shippedId);
    const consignment = await shipOrder(request, vendorToken, shippedId);
    const numberOf = async (id) =>
      (await (await request.get(`${API}/customer/b2b/orders/${id}`, bearer(buyerToken))).json()).data.order.orderNumber;
    const unpaidNumber = await numberOf(unpaidId);
    const shippedNumber = await numberOf(shippedId);

    const comparePage = `/b2b/rfqs/${compared.id}/compare`;
    const shippedPage = `/b2b/orders/${shippedId}`;
    const card = (title) =>
      main(page).locator('.rounded-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    const checkoutSteps = page.getByRole('list', { name: 'Checkout progress' });

    await signIn('b2bBuyer');

    // COMPARING, THE ORDER LIST, THE SHIPPED ORDER, AND BOTH PAYMENT PAGES.
    await sweep(page, [
      comparePage,
      '/b2b?tab=compare',
      '/b2b/orders',
      shippedPage,
      `/orders/${unpaidId}/pay`,
      `/orders/${shippedId}/pay`,
    ]);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });

      // The comparison is a wide table on purpose. It scrolls INSIDE its own
      // card, which sits on the screen — it does not make the page any wider.
      await page.goto(comparePage);
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1, name: 'Compare quotations' })).toBeVisible();
      await expect(main(page)).toContainText(compared.rfqNumber);
      const scroller = main(page).locator('.overflow-x-auto').filter({ has: page.locator('table') }).first();
      await expectInside(page, scroller, 'the comparison table’s own scroll area');
      const table = await scroller.evaluate((el) => ({ content: el.scrollWidth, shown: el.clientWidth }));
      expect.soft(table.content, `at ${width}px the comparison table does not scroll within its card`).toBeGreaterThan(table.shown + 1);
      // Under it, what each listing publishes — cards that must be whole.
      const published = main(page).getByRole('heading', { name: 'Published wholesale terms' });
      await published.scrollIntoViewIfNeeded();
      await expectInside(page, published, 'the published-terms heading');
      const terms = await main(page).locator('section ul > li .rounded-card').all();
      expect(terms.length, 'the comparison shows no published-terms card').toBeGreaterThan(0);
      for (const item of terms) {
        await item.scrollIntoViewIfNeeded();
        await expectInside(page, item, 'a published-terms card');
      }
      await expectFits(page, 'the comparison, after its table is measured');

      // The workspace tab that lists what there is to compare.
      await page.goto('/b2b?tab=compare');
      await settled(page);
      await expect(main(page)).toContainText(compared.rfqNumber);
      await expectInside(page, main(page).getByRole('link', { name: 'Compare', exact: true }).first(), 'the Compare tab');

      // The order list, with both orders in it.
      await page.goto('/b2b/orders');
      await settled(page);
      for (const number of [unpaidNumber, shippedNumber]) {
        const row = main(page).locator('li, article, .rounded-card').filter({ hasText: number }).last();
        await row.scrollIntoViewIfNeeded();
        await expectInside(page, row, `order ${number} in the list`);
        await expectInside(page, main(page).getByText(number).first(), `order number ${number}`);
      }

      // The shipped order: its consignment, who carries it, and its reference.
      await page.goto(shippedPage);
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(shippedNumber);
      await expect(main(page).locator('h1 + *').first()).toHaveText('Shipped');
      for (const title of ['What you ordered', 'Consignments', 'History', 'Payment', 'Delivering to']) {
        await card(title).scrollIntoViewIfNeeded();
        await expectInside(page, card(title), `the “${title}” card`);
      }
      await expect(card('Consignments')).toContainText(consignment.shipmentNumber);
      await expectInside(page, card('Consignments').getByText(consignment.carrier, { exact: true }), 'the carrier');
      await expectInside(page, card('Consignments').getByText(consignment.tracking, { exact: true }), 'the tracking reference');
      for (const name of ['Confirm delivery', 'Open a dispute']) {
        const button = main(page).getByRole('button', { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expectInside(page, button, name);
      }

      // "OPEN A DISPUTE": the dialog and everything in it, on the screen.
      await main(page).getByRole('button', { name: 'Open a dispute', exact: true }).tap();
      const dialog = page.getByRole('dialog', { name: 'Open a dispute' });
      await expectInside(page, dialog, 'the dispute dialog');
      await expectInside(page, dialog.getByLabel('Reason'), 'the dispute’s Reason');
      await expectInside(page, dialog.getByLabel('What happened?'), 'the dispute’s description field');
      for (const name of ['Cancel', 'Open the dispute']) {
        const button = dialog.getByRole('button', { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expectInside(page, button, `the dialog’s ${name}`);
      }
      // Closed without raising anything: this dispute is not the one looked at below.
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).tap();
      await expect(dialog).toHaveCount(0);
      await expectFits(page, 'the shipped order, after its dispute dialog is closed');

      // PAYING, unpaid: the wholesale variant — no retail checkout steps, the
      // ways to pay within reach, and the way back still the wholesale order.
      await page.goto(`/orders/${unpaidId}/pay`);
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
      await expect(main(page)).toContainText(unpaidNumber);
      await expect(checkoutSteps, `at ${width}px a wholesale order was shown the retail checkout steps`).toHaveCount(0);
      const upi = main(page).getByRole('radio', { name: /upi/i });
      await expectInside(page, main(page).locator('label').filter({ has: page.getByRole('radio', { name: /upi/i }) }), 'the UPI option');
      await expect(upi).not.toBeChecked();
      await expectInside(page, main(page).getByRole('button', { name: /^continue$/i }), 'Continue');
      const back = main(page).getByRole('link', { name: /back to the order/i });
      await expectInside(page, back, 'Back to the order');
      await expect(back).toHaveAttribute('href', `/b2b/orders/${unpaidId}`);

      // PAYING, already paid: it says so, and offers nothing to pay.
      await page.goto(`/orders/${shippedId}/pay`);
      await settled(page);
      await expectInside(page, main(page).getByText(/payment received/i), 'the paid notice');
      await expect(checkoutSteps).toHaveCount(0);
      await expect(main(page).getByRole('radio')).toHaveCount(0);
      await expect(main(page).locator(`a[href="/orders/${shippedId}"]`)).toHaveCount(0);
    }
    page.expectClean();

    // A DISPUTE, raised by the buyer and answered by the supplier.
    const dispute = await openDispute(request, tokens, shippedId);
    const disputePage = `/b2b/disputes/${dispute.id}`;
    await sweep(page, ['/b2b/disputes', disputePage]);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });

      // The list, with the dispute in it.
      await page.goto('/b2b/disputes');
      await settled(page);
      const row = main(page).locator('.rounded-card').filter({ hasText: dispute.disputeNumber });
      await expectInside(page, row, 'the dispute in the list');
      await expectInside(page, row.getByRole('link', { name: dispute.disputeNumber }), 'the dispute’s number');
      await expectInside(page, row.getByRole('button', { name: 'Open', exact: true }), 'the dispute’s Open');

      // The dispute itself: what was said, the answer, and the way to reply.
      await page.goto(disputePage);
      await settled(page);
      await expect(main(page)).toContainText(dispute.disputeNumber);
      await expectInside(page, main(page).getByText(dispute.description), 'the dispute’s description');
      await expectInside(page, main(page).getByText(dispute.reply), 'the supplier’s answer');
      await expectInside(page, main(page).getByRole('button', { name: 'Open the order', exact: true }), 'Open the order');
      const response = main(page).getByLabel('Your response');
      await response.scrollIntoViewIfNeeded();
      await expectInside(page, response, 'the reply field');
      for (const name of ['Withdraw the dispute', 'Send']) {
        const button = main(page).getByRole('button', { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        await expectInside(page, button, name);
      }
      for (const item of await main(page).locator('.rounded-card').all()) {
        await item.scrollIntoViewIfNeeded();
        await expectInside(page, item, 'a card on the dispute page');
      }
      await expectFits(page, 'the dispute, scrolled to its reply form');
    }
    page.expectClean();
  });

  test('the seller: every seller screen, one order, a product’s editor, and the Workspaces panel', async ({
    page,
    signIn,
    request,
  }) => {
    test.setTimeout(240_000);
    const vendorToken = await tokenFor(request, 'vendor');
    const products = (await (await request.get(`${API}/vendor/products?limit=5`, bearer(vendorToken))).json()).data;
    expect(products.length, 'the seeded seller has no products').toBeGreaterThan(0);
    const orders = (await (await request.get(`${API}/vendor/b2b/orders?limit=5`, bearer(vendorToken))).json()).data ?? [];
    expect(orders.length, 'the seeded seller has no order to open').toBeGreaterThan(0);

    await signIn('vendor');
    await sweep(page, [
      '/vendor',
      '/vendor/dashboard',
      '/vendor/products',
      `/vendor/products/${products[0].id}`,
      '/vendor/inventory',
      '/vendor/b2b/orders',
      `/vendor/b2b/orders/${orders[0].id}`,
      '/vendor/b2b/rfqs',
      '/vendor/settlements',
    ]);

    // The header's Workspaces panel, opened by touch at each width.
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/vendor/dashboard');
      await settled(page);
      const workspaces = page.locator('header ul button[aria-expanded]');
      await workspaces.scrollIntoViewIfNeeded();
      await workspaces.tap();
      await expect(workspaces).toHaveAttribute('aria-expanded', 'true');
      const panel = page.getByRole('navigation', { name: 'Workspaces' });
      await expectInside(page, panel, 'the Workspaces panel');
      for (const link of await panel.getByRole('link').all()) {
        await expectInside(page, link, `the Workspaces panel's “${(await link.innerText()).split('\n')[0].trim()}” link`);
      }
      await expectFits(page, 'the seller dashboard with the Workspaces panel open');
    }
    page.expectClean();
  });

  test('the administrator: categories, payments, stock, and the open Console menu', async ({ page, signIn }) => {
    test.setTimeout(180_000);
    await signIn('admin');
    await sweep(page, ['/admin/categories', '/admin/payments', '/admin/inventory']);

    // The compact Console menu, opened by touch at each width: all of it on the screen.
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/admin/dashboard');
      await settled(page);
      const bar = page.getByRole('navigation', { name: 'Console sections' }).filter({ visible: true });
      await expect(bar, 'the compact Console bar is not what this width shows').toHaveCount(1);
      const toggle = bar.getByRole('button', { name: /^Console/ });
      await expectInside(page, toggle, 'the Console control');
      await toggle.tap();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expectInside(page, bar, 'the open Console menu');
      const links = await bar.getByRole('link').all();
      expect(links.length, 'the open Console menu lists no sections').toBeGreaterThan(5);
      for (const link of links) {
        await expectInside(page, link, `the Console menu's “${(await link.innerText()).trim()}” link`);
      }
      await expectFits(page, 'the console with its menu open');
    }
    page.expectClean();
  });
});
