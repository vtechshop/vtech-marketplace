import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  WHOLESALE, FROM CATALOGUE TO ORDER, BY TOUCH
 * ==========================================================================
 *
 * 04-b2b-discovery holds what the wholesale catalogue offers and 28-rfq-
 * conversation holds the whole negotiation — but 28 walks it at 1280px, where
 * the actions sit in a side column. On a phone they sit in a bar pinned to the
 * bottom of the screen and open as sheets, and nothing in the suite has taken
 * a request from catalogue to order that way. This does, with taps:
 *
 *   the buyer   switches to Wholesale from the phone's compact control, finds a
 *               product in the catalogue, and sends a request for a quote
 *   the seller  opens that request and sends a quotation from the pinned bar
 *   the buyer   is led back by the bell, accepts, and the order exists at the
 *               quoted price
 *
 * EVERY STEP IS THE PERSON'S OWN, THROUGH THE PAGE. The only things done over
 * the API are making sure the seeded buyer has a delivery address, exactly as
 * 28-rfq-conversation does, and that the helmet has the stock this order needs
 * (see `ensureHelmetStock`). Accounts change by signing out with the header's
 * own button first — see 20-cash-on-delivery for why.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS — see 44-mobile-storefront.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const PRODUCT = 'GuardPro Safety Helmet';
const QUANTITY = 100;

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

/** The buyer needs somewhere to deliver to before an order can be created. */
async function ensureBuyerAddress(request) {
  const buyerToken = await tokenFor(request, 'b2bBuyer');
  const addresses = (await (await request.get(`${API}/customer/addresses`, bearer(buyerToken))).json()).data;
  if ((addresses?.addresses ?? addresses ?? []).length > 0) return;
  await request.post(`${API}/customer/addresses`, {
    ...bearer(buyerToken),
    data: {
      label: 'Office', type: 'WORK', recipientName: 'Bala Procure', recipientPhone: '+91 98765 43210',
      line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
    },
  });
}

/**
 * At least QUANTITY helmets available to the order this spec creates.
 *
 * The helmet is shared with most wholesale specs, and the suite's database is
 * shared by every project: by the time a phone project reaches this spec, earlier
 * wholesale orders may still hold their stock for up to 30 minutes. Topped up
 * through the seller's own inventory API, as `stockedRetailProduct` does — only
 * when short and only upwards, so no spec after this one loses stock to it. The
 * server's own stock check still decides the acceptance below.
 */
async function ensureHelmetStock(request) {
  const buyerToken = await tokenFor(request, 'b2bBuyer');
  const vendorToken = await tokenFor(request, 'vendor');
  const listed = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const helmet = listed.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(helmet, 'the seeded GuardPro helmet').toBeTruthy();
  const stock = await request.get(`${API}/vendor/inventory/${helmet.id}`, bearer(vendorToken));
  expect(stock.status(), 'the seller API refused the stock read').toBe(200);
  const { onHand, reserved } = (await stock.json()).data.inventory.buckets.ALL;
  if (onHand - reserved >= QUANTITY) return;
  const topUp = await request.post(`${API}/vendor/inventory/${helmet.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + QUANTITY, reason: 'E2E: wholesale stock for a quote on a phone' },
  });
  expect(topUp.status(), 'the seller API refused the stock top-up').toBe(200);
}

/** The page really is running as the device this project asks for. */
async function expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch }) {
  expect(hasTouch, 'this project has no touch').toBe(true);
  expect(page.viewportSize()).toEqual(viewport);

  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    scale: window.devicePixelRatio,
    agent: navigator.userAgent,
    vendor: navigator.vendor,
    touchEvents: 'ontouchstart' in window,
    chrome: typeof window.chrome,
  }));

  // A fractional scale can round a visible window's width by a pixel.
  expect(Math.abs(seen.width - viewport.width), `the page is ${seen.width}px wide`).toBeLessThanOrEqual(1);
  expect(seen.scale).toBeCloseTo(deviceScaleFactor, 3);
  expect(seen.agent).toBe(userAgent);
  expect(seen.agent).toMatch(/Mobile/);
  expect(seen.touchEvents, 'the page has no touch events').toBe(true);
  if (browserName === 'webkit') {
    expect(seen.vendor).toBe('Apple Computer, Inc.');
    expect(seen.chrome, 'a Chromium page is answering as WebKit').toBe('undefined');
  }
  if (browserName === 'chromium') expect(seen.vendor).toBe('Google Inc.');
}

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A control the shopper must press is fully inside the screen's width. */
async function expectInsideTheScreen(page, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${what} has no box`).not.toBeNull();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

const main = (page) => page.locator('#main-content');
const banner = (page) => main(page).locator('[aria-live="polite"]').filter({ hasText: /required|waiting|completed/i }).first();
const bell = (page) => page.locator('header').getByRole('button', { name: /^notifications/i });
/** The one a person on this screen can actually press: the pinned bar's, not the hidden side column's. */
const shown = (page, name) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).last();

/** A sheet or dialog sits inside the screen, side to side. */
async function expectDialogFits(page, dialog, what) {
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

async function signOutByTapping(page) {
  const signOut = page.getByRole('button', { name: /^sign out$/i });
  await expectInsideTheScreen(page, signOut, 'Sign out');
  await signOut.tap();
  await expect(signOut).toHaveCount(0, { timeout: 15_000 });
}

test.describe('wholesale on a phone', () => {
  test('a buyer requests a quote, the supplier quotes, the buyer accepts and the order is created — by tapping', async ({
    page,
    signIn,
    request,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    test.setTimeout(240_000);
    await ensureBuyerAddress(request);
    await ensureHelmetStock(request);

    // ------------------------------------------------------------------ BUYER
    await signIn('b2bBuyer');
    await page.goto('/products');
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });

    // INTO WHOLESALE, from the phone's one compact control.
    const mode = page.getByRole('button', { name: /^shopping:/i });
    await expect(mode).toHaveAccessibleName(/shopping: retail/i);
    await expectInsideTheScreen(page, mode, 'the shopping-mode control');
    await mode.tap();
    await expect(mode).toHaveAttribute('aria-expanded', 'true');
    const wholesale = page.getByRole('link', { name: /^wholesale/i });
    await expectInsideTheScreen(page, wholesale, 'the Wholesale option');
    await wholesale.tap();
    await expect(page).toHaveURL(/\/b2b$/);
    await settled(page);
    await expect(mode).toHaveAccessibleName(/shopping: wholesale/i);
    await expect(mode).toHaveAttribute('aria-expanded', 'false');
    await expect(main(page).getByRole('heading', { level: 1, name: 'Wholesale home' })).toHaveCount(1);
    expect(await sideways(page), 'the wholesale home scrolls sideways').toBeLessThanOrEqual(1);

    // THE CATALOGUE, and the product found by typing into its search.
    const toCatalogue = main(page).getByRole('link', { name: /view all listings/i }).first();
    await expectInsideTheScreen(page, toCatalogue, 'the way into the catalogue');
    await toCatalogue.tap();
    await expect(main(page).getByRole('heading', { name: /wholesale catalogue/i })).toBeVisible({ timeout: 20_000 });
    await settled(page);
    const search = page.getByLabel(/search wholesale products/i);
    await expectInsideTheScreen(page, search, 'the wholesale search field');
    await search.tap();
    await search.fill('GuardPro');
    await expect(page).toHaveURL(/[?&]q=GuardPro/);
    await settled(page);
    // The listing has followed the search: what does not match has gone.
    await expect(main(page).getByRole('link', { name: /CutMaster 1200W Heavy Grinder/i })).toHaveCount(0);
    const listed = main(page).getByRole('link', { name: new RegExp(PRODUCT, 'i') }).first();
    await expect(listed).toBeVisible();
    await expectInsideTheScreen(page, listed, 'the listed product');
    expect(await sideways(page), 'the wholesale catalogue scrolls sideways').toBeLessThanOrEqual(1);

    // THE PRODUCT: its wholesale terms, and the way to ask for a price.
    await listed.tap();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await expect(main(page).getByRole('heading', { level: 1, name: PRODUCT })).toBeVisible({ timeout: 20_000 });
    await settled(page);
    const productId = new URL(page.url()).pathname.split('/').pop();
    await expect(main(page).getByText(/^minimum order$/i)).toBeVisible();
    const ask = main(page).getByRole('link', { name: /request a quote/i }).filter({ visible: true }).first();
    await expectInsideTheScreen(page, ask, 'Request a quote');
    expect(await sideways(page), 'the wholesale product page scrolls sideways').toBeLessThanOrEqual(1);

    // THE REQUEST, with the product carried across rather than typed.
    await ask.tap();
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/new\\?productId=${productId}`));
    await expect(main(page).getByText(/selected product/i)).toBeVisible({ timeout: 20_000 });
    await expect(main(page)).toContainText(PRODUCT);
    const quantity = page.getByLabel(/^quantity/i);
    const send = main(page).getByRole('button', { name: /send request/i });
    await expectInsideTheScreen(page, quantity, 'the quantity field');
    await expectInsideTheScreen(page, send, 'Send request');
    expect(await sideways(page), 'the request form scrolls sideways').toBeLessThanOrEqual(1);
    await quantity.tap();
    await quantity.fill(String(QUANTITY));
    // Delivery city, state (from the list) and PIN code are required.
    await page.getByLabel(/^delivery city/i).fill('Chennai');
    await page.getByLabel(/^state/i).selectOption('Tamil Nadu');
    await page.getByLabel(/^pin code/i).fill('600001');
    const created = page.waitForResponse(
      (r) => /\/api\/v1\/customer\/b2b\/rfqs$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST',
    );
    await send.tap();
    const createdAnswer = await created;
    expect(createdAnswer.status()).toBe(201);
    expect(createdAnswer.request().postDataJSON().lines[0]).toMatchObject({ productId, quantity: QUANTITY });
    const rfq = (await createdAnswer.json()).data.rfq;
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/${rfq.id}$`), { timeout: 20_000 });
    await settled(page);
    await expect(banner(page)).toContainText(/waiting for supplier/i);
    await expect(main(page)).toContainText(rfq.rfqNumber);
    expect(await sideways(page), 'the buyer’s request page scrolls sideways').toBeLessThanOrEqual(1);
    page.expectClean();

    // --------------------------------------------------------------- SUPPLIER
    await signOutByTapping(page);
    await signIn('vendor');
    await page.goto('/vendor/b2b/rfqs?view=action');
    await settled(page);
    const row = main(page).locator('article').filter({ hasText: rfq.rfqNumber });
    await expect(row).toContainText(/your action required/i);
    const openRfq = row.getByRole('link', { name: `Open RFQ ${rfq.rfqNumber}` });
    await expectInsideTheScreen(page, openRfq, 'the request in the supplier’s list');
    expect(await sideways(page), 'the supplier’s request list scrolls sideways').toBeLessThanOrEqual(1);
    await openRfq.tap();
    await expect(page).toHaveURL(new RegExp(`/vendor/b2b/rfqs/${rfq.id}$`));
    await settled(page);
    await expect(banner(page)).toContainText(/your action required/i);
    await expect(main(page).getByRole('heading', { level: 1, name: PRODUCT })).toBeVisible();
    expect(await sideways(page), 'the supplier’s request page scrolls sideways').toBeLessThanOrEqual(1);

    // THE QUOTATION, from the bar pinned to the phone's screen.
    const quote = shown(page, 'Send quotation');
    await expect(quote).toBeInViewport();
    await expectInsideTheScreen(page, quote, 'Send quotation');
    await quote.tap();
    const quoteSheet = page.getByRole('dialog', { name: 'Send quotation' });
    await expectDialogFits(page, quoteSheet, 'the quotation sheet');
    for (const [label, value] of [
      ['Unit price (₹)', '520'],
      ['Lead time (days)', '7'],
      ['Shipping charge (₹)', '500'],
      ['Payment terms', '30 days net'],
    ]) {
      const field = quoteSheet.getByLabel(label);
      await expectInsideTheScreen(page, field, `the quotation's ${label} field`);
      await field.tap();
      await field.fill(value);
    }
    const sendQuote = quoteSheet.getByRole('button', { name: 'Send quotation' });
    await expectInsideTheScreen(page, sendQuote, 'the sheet’s Send quotation');
    await sendQuote.tap();
    await expect(quoteSheet).toHaveCount(0);
    await expect(banner(page)).toContainText(/waiting for buyer/i);
    const sent = page.getByRole('region', { name: /your quotation/i });
    await expect(sent).toContainText('₹520.00');
    await expect(sent).toContainText('7 days');
    page.expectClean();

    // ------------------------------------------------------------------ BUYER
    await signOutByTapping(page);
    await signIn('b2bBuyer');
    await page.goto('/b2b');
    await settled(page);

    // LED BACK BY THE BELL.
    await expectInsideTheScreen(page, bell(page), 'the notification bell');
    await bell(page).tap();
    const panel = page.getByRole('dialog', { name: 'Notifications' });
    await expectDialogFits(page, panel, 'the notification panel');
    const notice = panel.getByRole('link').filter({ hasText: 'Quotation received' }).filter({ hasText: rfq.rfqNumber });
    await expect(notice).toBeVisible();
    await expectInsideTheScreen(page, notice, 'the quotation notification');
    await notice.tap();
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/${rfq.id}$`));
    await settled(page);
    await expect(banner(page)).toContainText(/your action required/i);
    await expect(page.getByRole('region', { name: /supplier’s quotation/i })).toContainText('₹520.00');

    // ACCEPT, from the pinned bar; the confirmation fits and says the price.
    const accept = shown(page, 'Accept quote');
    await expect(accept).toBeInViewport();
    await expectInsideTheScreen(page, accept, 'Accept quote');
    await expectInsideTheScreen(page, shown(page, 'Counter offer'), 'Counter offer');
    await accept.tap();
    const confirm = page.getByRole('dialog', { name: 'Accept this quote?' });
    await expectDialogFits(page, confirm, 'the acceptance dialog');
    await expect(confirm).toContainText('₹520.00');
    const createOrder = confirm.getByRole('button', { name: 'Accept and create order' });
    await expectInsideTheScreen(page, createOrder, 'Accept and create order');
    await createOrder.tap();
    await expect(confirm).toHaveCount(0);

    // THE ORDER EXISTS, at the quoted price.
    await expect(main(page).getByText('Quotation accepted — order created')).toBeVisible();
    await expect(banner(page)).toContainText(/completed/i);
    const orderLink = main(page).locator('ol').getByRole('link', { name: /^[A-Z0-9-]+$/ }).first();
    await expectInsideTheScreen(page, orderLink, 'the link to the order');
    await orderLink.tap();
    await expect(page).toHaveURL(/\/b2b\/orders\/[0-9a-f]{24}$/);
    await settled(page);
    await expect(main(page)).toContainText('₹520.00');
    await expect(main(page)).toContainText(PRODUCT);
    // Named, so a page wider than the phone says which of its parts is.
    const wide = await page.evaluate(() => {
      const limit = document.documentElement.clientWidth;
      return [...document.querySelectorAll('#main-content *')]
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && box.right > limit + 1)
        .map(
          ({ el, box }) =>
            `<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 80)}"> right=${Math.round(box.right)} width=${Math.round(box.width)} "${el.textContent.trim().slice(0, 40)}"`,
        );
    });
    expect(await sideways(page), `the wholesale order page scrolls sideways:\n${wide.join('\n')}`).toBeLessThanOrEqual(1);
    expect(wide, 'part of the wholesale order page runs past the screen').toEqual([]);
    // The cards are whole: each one's right edge is on the screen.
    for (const title of ['What you ordered', 'History', 'Payment', 'Delivering to']) {
      const card = main(page).locator('.rounded-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
      await expectInsideTheScreen(page, card, `the “${title}” card`);
    }

    page.expectClean();
  });
});
