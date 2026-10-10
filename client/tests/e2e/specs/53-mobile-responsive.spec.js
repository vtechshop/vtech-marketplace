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
    data: { lines: [{ productId: product.id, quantity: 100, targetUnitPrice: 50000 }], requirements: 'ISI marked.' },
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
