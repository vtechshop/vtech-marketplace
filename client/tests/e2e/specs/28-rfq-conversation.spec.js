import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE RFQ AS ONE CONVERSATION — buyer and supplier, through the real pages
 * ==========================================================================
 *
 * A request is raised; the supplier quotes; the buyer counters; the supplier
 * accepts the counter; the buyer accepts and the order is created. Each side is
 * led to its next move by a real notification, and each page says, in words,
 * whether it is waiting on the reader or on the other side.
 *
 * Then the other endings — the buyer rejecting, the supplier declining — and
 * the access rules: a supplier cannot open another supplier's request.
 *
 * Requests are raised through the API (the request form itself is covered by
 * 04-b2b-discovery); everything a person does after that is done in the UI.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

async function helmet(request, buyerToken) {
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const product = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();
  return product;
}

async function raise(request, buyerToken, product, quantity = 100) {
  const response = await request.post(`${API}/customer/b2b/rfqs`, {
    ...bearer(buyerToken),
    data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: product.id, quantity, targetUnitPrice: 50000 }], requirements: 'ISI marked.' },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).data.rfq;
}

const banner = (page) => page.locator('#main-content [aria-live="polite"]').filter({ hasText: /required|waiting|completed/i }).first();
const bell = (page) => page.locator('header').getByRole('button', { name: /^notifications/i });

/** Open the bell and follow the unread notification about one request. */
async function followNotification(page, title, rfqNumber) {
  await bell(page).click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel.getByRole('tab', { name: /^unread/i })).toHaveAttribute('aria-selected', 'true');
  const item = panel.getByRole('link').filter({ hasText: title }).filter({ hasText: rfqNumber });
  await expect(item).toBeVisible();
  await item.click();
}

test.describe('a negotiation, start to order', () => {
  test.describe.configure({ mode: 'serial' });

  let rfq;

  test('the buyer raises a request; the supplier sees it waiting on them', async ({ page, signIn, request }) => {
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    const addresses = (await (await request.get(`${API}/customer/addresses`, bearer(buyerToken))).json()).data;
    if ((addresses?.addresses ?? addresses ?? []).length === 0) {
      await request.post(`${API}/customer/addresses`, {
        ...bearer(buyerToken),
        data: {
          label: 'Office', type: 'WORK', recipientName: 'Bala Procure', recipientPhone: '+91 98765 43210',
          line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
        },
      });
    }
    rfq = await raise(request, buyerToken, await helmet(request, buyerToken));

    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/vendor/b2b/rfqs?view=action');
    await settled(page);
    await expect(page.getByRole('button', { name: /^action required/i })).toHaveAttribute('aria-pressed', 'true');
    const row = page.locator('#main-content article').filter({ hasText: rfq.rfqNumber });
    await expect(row).toContainText('New request');
    await expect(row).toContainText(/your action required/i);

    await row.getByRole('link', { name: `Open RFQ ${rfq.rfqNumber}` }).click();
    await settled(page);
    await expect(banner(page)).toContainText(/your action required/i);
    await expect(page.getByRole('heading', { level: 1, name: 'GuardPro Safety Helmet' })).toBeVisible();
    page.expectClean();
  });

  test('the supplier sends a quotation and is then waiting for the buyer', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/vendor/b2b/rfqs/${rfq.id}`);
    await settled(page);

    await page.getByRole('complementary').getByRole('button', { name: 'Send quotation' }).click();
    const dialog = page.getByRole('dialog', { name: 'Send quotation' });
    await dialog.getByLabel('Unit price (₹)').fill('520');
    await dialog.getByLabel('Lead time (days)').fill('7');
    await dialog.getByLabel('Shipping charge (₹)').fill('500');
    await dialog.getByLabel('Payment terms').fill('30 days net');
    await dialog.getByRole('button', { name: 'Send quotation' }).click();
    await expect(dialog).toHaveCount(0);

    await expect(banner(page)).toContainText(/waiting for buyer/i);
    const card = page.getByRole('region', { name: /your quotation/i });
    await expect(card).toContainText('₹520.00');
    await expect(card).toContainText('7 days');
    await expect(card).toContainText('₹500.00');
    page.expectClean();
  });

  test('the buyer is notified, opens the request from the bell, and counters', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/b2b');
    await settled(page);

    await followNotification(page, 'Quotation received', rfq.rfqNumber);
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/${rfq.id}$`));
    await settled(page);
    await expect(banner(page)).toContainText(/your action required/i);

    const card = page.getByRole('region', { name: /supplier’s quotation/i });
    await expect(card).toContainText('₹520.00');
    await card.getByRole('button', { name: 'Counter offer' }).click();

    const dialog = page.getByRole('dialog', { name: 'Counter offer' });
    await expect(dialog).toContainText('₹520.00');
    // Validated before it is sent.
    await dialog.getByLabel('Proposed unit price (₹)').fill('0');
    await dialog.getByRole('button', { name: 'Send counter offer' }).click();
    await expect(dialog.getByText('Enter a price above zero.')).toBeVisible();

    await dialog.getByLabel('Proposed unit price (₹)').fill('480');
    await dialog.getByLabel('Message').fill('Can you do ₹480 for 100?');
    await dialog.getByRole('button', { name: 'Send counter offer' }).click();
    await expect(dialog).toHaveCount(0);

    await expect(banner(page)).toContainText(/waiting for supplier/i);
    await expect(page.getByRole('region', { name: /your counter-offer/i })).toContainText('₹480.00');
    await expect(page.getByRole('button', { name: 'Accept quote' })).toHaveCount(0);
    page.expectClean();
  });

  test('the supplier is notified of the counter and accepts it', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/vendor/b2b/rfqs');
    await settled(page);

    await followNotification(page, 'Buyer sent a counter-offer', rfq.rfqNumber);
    await expect(page).toHaveURL(new RegExp(`/vendor/b2b/rfqs/${rfq.id}$`));
    await settled(page);
    await expect(page.getByText('Counter-offer received').first()).toBeVisible();
    await expect(page.getByText('Can you do ₹480 for 100?').first()).toBeVisible();

    await page.getByRole('complementary').getByRole('button', { name: 'Accept counter-offer' }).click();
    const dialog = page.getByRole('dialog', { name: 'Accept the counter-offer?' });
    await expect(dialog).toContainText('₹480.00');
    await dialog.getByRole('button', { name: 'Accept counter-offer' }).click();
    await expect(dialog).toHaveCount(0);

    await expect(banner(page)).toContainText(/waiting for buyer/i);
    await expect(page.getByText('Counter-offer accepted').first()).toBeVisible();
    page.expectClean();
  });

  test('the buyer accepts, and the order is created at the agreed price', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/b2b');
    await settled(page);

    await followNotification(page, 'Supplier accepted your offer', rfq.rfqNumber);
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/${rfq.id}$`));
    await settled(page);

    await page.getByRole('complementary').getByRole('button', { name: 'Accept quote' }).click();
    const dialog = page.getByRole('dialog', { name: 'Accept this quote?' });
    await expect(dialog).toContainText('₹480.00');
    await dialog.getByRole('button', { name: 'Accept and create order' }).click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByText('Quotation accepted — order created')).toBeVisible();
    await expect(banner(page)).toContainText(/completed/i);
    const orderLink = page.locator('#main-content ol').getByRole('link', { name: /^[A-Z0-9-]+$/ }).first();
    await orderLink.click();
    await expect(page).toHaveURL(/\/b2b\/orders\/[0-9a-f]{24}$/);
    await settled(page);
    await expect(page.locator('#main-content')).toContainText('₹480.00');
    page.expectClean();
  });
});

/**
 * One account per test. Switching accounts inside one test raced the app's own
 * session refresh in CI — the refresh re-set the cookie the fixture had just
 * cleared, and the second sign-in landed on the first account's dashboard.
 * Serial tests sharing the request is how this suite already avoids it.
 */
test.describe('the buyer rejects a quotation', () => {
  test.describe.configure({ mode: 'serial' });
  let rfq;

  test('the buyer rejects it with a reason', async ({ page, signIn, request }) => {
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    const vendorToken = await tokenFor(request, 'vendor');
    const product = await helmet(request, buyerToken);
    rfq = await raise(request, buyerToken, product, 80);
    const quoted = await request.post(`${API}/vendor/b2b/rfqs/${rfq.id}/quotations`, {
      ...bearer(vendorToken),
      data: { lines: [{ productId: product.id, quantity: 80, unitPrice: 53000 }], submit: true },
    });
    expect(quoted.status()).toBe(201);

    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/b2b/rfqs/${rfq.id}`);
    await settled(page);
    await page.getByRole('complementary').getByRole('button', { name: 'Reject' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reject this quotation?' });
    await dialog.getByLabel('Reason (optional)').fill('Found a closer supplier.');
    await dialog.getByRole('button', { name: 'Reject quotation' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Quote rejected').first()).toBeVisible();
    page.expectClean();
  });

  test('the supplier sees it closed and is told why', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/vendor/b2b/rfqs?view=rejected');
    await settled(page);
    await expect(page.locator('#main-content article').filter({ hasText: rfq.rfqNumber })).toContainText('Rejected by buyer');
    await followNotification(page, 'Quotation rejected', rfq.rfqNumber);
    await expect(page).toHaveURL(new RegExp(`/vendor/b2b/rfqs/${rfq.id}$`));
    await settled(page);
    await expect(page.getByText('Found a closer supplier.').first()).toBeVisible();
    page.expectClean();
  });
});

test.describe('the supplier rejects a request before quoting', () => {
  test.describe.configure({ mode: 'serial' });
  let rfq;

  test('the supplier rejects it', async ({ page, signIn, request }) => {
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    rfq = await raise(request, buyerToken, await helmet(request, buyerToken), 60);

    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/vendor/b2b/rfqs/${rfq.id}`);
    await settled(page);
    await page.getByRole('complementary').getByRole('button', { name: 'Reject request' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reject this request?' });
    await dialog.getByRole('button', { name: 'Reject request' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(banner(page)).toContainText(/completed/i);
    page.expectClean();
  });

  test('the buyer sees it declined, with nothing left to accept', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/b2b/rfqs/${rfq.id}`);
    await settled(page);
    await expect(page.getByText('Declined by supplier').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Accept quote' })).toHaveCount(0);
    page.expectClean();
  });
});

test.describe('access', () => {
  test('another supplier cannot open the request', async ({ page, signIn, request }) => {
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    const rfq = await raise(request, buyerToken, await helmet(request, buyerToken), 70);

    await signIn('vendorB');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/vendor/b2b/rfqs/${rfq.id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Request not found' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(rfq.rfqNumber);
  });
});

test.describe('on a phone', () => {
  for (const [width, height] of [
    [390, 844],
    [360, 800],
    [320, 800],
  ]) {
    test(`${width}px: the actions stay reachable and nothing scrolls sideways`, async ({ page, signIn, request }) => {
      const buyerToken = await tokenFor(request, 'b2bBuyer');
      const vendorToken = await tokenFor(request, 'vendor');
      const product = await helmet(request, buyerToken);
      const rfq = await raise(request, buyerToken, product, 120);
      await request.post(`${API}/vendor/b2b/rfqs/${rfq.id}/quotations`, {
        ...bearer(vendorToken),
        data: { lines: [{ productId: product.id, quantity: 120, unitPrice: 51500 }], submit: true },
      });

      await signIn('b2bBuyer');
      await page.setViewportSize({ width, height });
      for (const path of ['/b2b?tab=rfqs', `/b2b/rfqs/${rfq.id}`]) {
        await page.goto(path);
        await settled(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      }

      // The pinned bar: in view, inside the screen, and not covering the end of the page.
      const accept = page.getByRole('button', { name: 'Accept quote' }).last();
      await expect(accept).toBeInViewport();
      const bar = await accept.boundingBox();
      expect(bar.x).toBeGreaterThanOrEqual(0);
      expect(bar.x + bar.width).toBeLessThanOrEqual(width);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await send.scrollIntoViewIfNeeded();
      await expect(send).toBeInViewport();

      // The counter-offer opens as a sheet inside the screen.
      await page.getByRole('button', { name: 'Counter offer' }).last().click();
      const sheet = page.getByRole('dialog', { name: 'Counter offer' });
      const box = await sheet.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
      await expect(sheet.getByRole('button', { name: 'Send counter offer' })).toBeVisible();
      await page.keyboard.press('Escape');

      // The notification panel fits the screen.
      await bell(page).click();
      const panel = page.getByRole('dialog', { name: 'Notifications' });
      const panelBox = await panel.boundingBox();
      expect(panelBox.x).toBeGreaterThanOrEqual(0);
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(width + 0.5);
      expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(height + 0.5);
      page.expectClean();
    });
  }
});
