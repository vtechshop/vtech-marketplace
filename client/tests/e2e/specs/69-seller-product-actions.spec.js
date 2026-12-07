import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  UNPUBLISH AND DELETE, BESIDE EDIT ON "YOUR PRODUCTS"
 * ==========================================================================
 *
 * Both buttons are the seller status change the API already has
 * (`PATCH /vendor/products/:id/status`). These specs drive them through the
 * page: the confirmation and what it explains, the result, a server refusal
 * shown as it is, which statuses get which buttons, and a phone-width layout.
 *
 * Shared seed data is left as it was found. Unpublish uses vendor B's helmet,
 * which no other spec reads, and puts it back on sale through submit and
 * review. Delete is final, so it is only ever done to a draft this spec made.
 */

const API = `${API_URL}/api/v1`;
const HELMET = 'AUD-B-HELM-01';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, who) {
  const login = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[who], password: PASSWORD } });
  expect(login.status()).toBe(200);
  return (await login.json()).data.accessToken;
}

async function theHelmet(request, adminToken) {
  const found = await request.get(`${API}/admin/products`, { ...bearer(adminToken), params: { q: HELMET } });
  const [listing] = (await found.json()).data;
  expect(listing, `the seeded listing ${HELMET} is missing`).toBeTruthy();
  return listing;
}

/** Back on sale through the normal route, whatever the spec left it as. */
async function putBack(request, { adminToken, sellerToken, id }) {
  let { status } = await theHelmet(request, adminToken);
  if (status === 'PUBLISHED') return;
  if (status === 'SUSPENDED') {
    expect((await request.post(`${API}/admin/products/${id}/reinstate`, { ...bearer(adminToken), data: {} })).status()).toBe(200);
    return;
  }
  if (status === 'DRAFT') {
    const submitted = await request.post(`${API}/vendor/products/${id}/submit`, bearer(sellerToken));
    expect(submitted.status(), await submitted.text()).toBe(200);
    status = 'PENDING_REVIEW';
  }
  const approved = await request.post(`${API}/admin/products/${id}/review`, { ...bearer(adminToken), data: { decision: 'APPROVED' } });
  expect(approved.status(), await approved.text()).toBe(200);
}

/** A fresh retail draft belonging to vendor B, so Delete never touches shared data. */
async function freshDraft(request, sellerToken, adminToken) {
  const helmet = await theHelmet(request, adminToken);
  const source = (await (await request.get(`${API}/vendor/products/${helmet.id}`, bearer(sellerToken))).json()).data.product;
  const sku = `E2E-DEL-${Date.now()}`;
  const created = await request.post(`${API}/vendor/products`, {
    ...bearer(sellerToken),
    data: {
      name: `Spare Visor ${sku}`,
      sku,
      category: source.category?.id ?? source.category,
      channels: ['B2C'],
      b2c: { mrp: 19900, retailPrice: 14900, taxRateBasisPoints: 500 },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  return (await created.json()).data.product;
}

test.describe('Your products: Unpublish and Delete beside Edit', () => {
  test.describe.configure({ mode: 'serial' });

  test('Unpublish asks first, takes the product off sale into Draft, and offers it back only through review', async ({ page, request, signIn }) => {
    test.setTimeout(120_000);
    const adminToken = await tokenFor(request, 'admin');
    const sellerToken = await tokenFor(request, 'vendorB');
    const helmet = await theHelmet(request, adminToken);
    expect(helmet.status).toBe('PUBLISHED');
    expect((await request.get(`${API}/catalog/products/${helmet.id}`)).status()).toBe(200);

    try {
      await signIn('vendorB');
      await page.goto('/vendor/products');
      await settled(page);

      const actions = page.getByTestId(`vendor-product-${helmet.id}-actions`);
      // Edit, Unpublish and Delete side by side, in that order.
      await expect(actions.getByRole('button')).toHaveText(['Edit', 'Unpublish', 'Delete']);

      // Cancelling changes nothing.
      await page.getByTestId(`vendor-product-unpublish-${helmet.id}`).click();
      const dialog = page.getByRole('dialog', { name: 'Unpublish this product?' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      expect((await theHelmet(request, adminToken)).status).toBe('PUBLISHED');

      // Confirming does it, and the dialog said what would happen.
      await page.getByTestId(`vendor-product-unpublish-${helmet.id}`).click();
      await expect(dialog).toContainText('comes off sale straight away');
      await expect(dialog).toContainText('can no longer buy it');
      await expect(dialog).toContainText('submit it for review');
      await expect(dialog).toContainText('Orders already placed, your stock and the product’s history are kept');
      await page.getByTestId('vendor-product-action-confirm').click();

      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('vendor-product-action-done')).toContainText('is unpublished and back in Draft');
      expect((await theHelmet(request, adminToken)).status).toBe('DRAFT');
      expect((await request.get(`${API}/catalog/products/${helmet.id}`)).status()).toBe(404);

      // The row now offers what a draft can do: submit, edit, delete. No Unpublish.
      await expect(actions.getByRole('button')).toHaveText(['Submit for review', 'Edit', 'Delete']);

      page.expectClean();
    } finally {
      await putBack(request, { adminToken, sellerToken, id: helmet.id });
      expect((await theHelmet(request, adminToken)).status).toBe('PUBLISHED');
    }
  });

  test('a refusal from the server is shown in the dialog, not hidden', async ({ page, request, signIn }) => {
    test.setTimeout(120_000);
    const adminToken = await tokenFor(request, 'admin');
    const sellerToken = await tokenFor(request, 'vendorB');
    const helmet = await theHelmet(request, adminToken);
    expect(helmet.status).toBe('PUBLISHED');

    try {
      await signIn('vendorB');
      await page.goto('/vendor/products');
      await settled(page);
      await page.getByTestId(`vendor-product-unpublish-${helmet.id}`).click();

      // While the seller is deciding, the platform team suspends the listing.
      const suspended = await request.post(`${API}/admin/products/${helmet.id}/suspend`, {
        ...bearer(adminToken),
        data: { reason: 'Certification under review.' },
      });
      expect(suspended.status()).toBe(200);

      await page.getByTestId('vendor-product-action-confirm').click();

      // The server's own words, and the dialog stays open on them.
      const error = page.getByTestId('vendor-product-action-error');
      await expect(error).toContainText('suspended by the platform team');
      await expect(page.getByRole('dialog', { name: 'Unpublish this product?' })).toBeVisible();
      expect((await theHelmet(request, adminToken)).status).toBe('SUSPENDED');

      // That one refusal is the only failed call, and it is the expected one.
      expect(page.networkFailures).toHaveLength(1);
      expect(page.networkFailures[0]).toMatch(new RegExp(`PATCH .*/vendor/products/${helmet.id}/status — HTTP 400`));
      page.networkFailures.length = 0;

      await page.getByRole('button', { name: 'Cancel' }).click();
      page.expectClean();
    } finally {
      await putBack(request, { adminToken, sellerToken, id: helmet.id });
      expect((await theHelmet(request, adminToken)).status).toBe('PUBLISHED');
    }
  });

  test('Delete explains it archives rather than erases, and leaves the product listed as Archived with no actions', async ({ page, request, signIn }) => {
    const adminToken = await tokenFor(request, 'admin');
    const sellerToken = await tokenFor(request, 'vendorB');
    const draft = await freshDraft(request, sellerToken, adminToken);

    await signIn('vendorB');
    await page.goto('/vendor/products');
    await settled(page);

    const actions = page.getByTestId(`vendor-product-${draft.id}-actions`);
    await expect(actions.getByRole('button')).toHaveText(['Submit for review', 'Edit', 'Delete']);

    await page.getByTestId(`vendor-product-delete-${draft.id}`).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this product?' });
    await expect(dialog).toContainText('is archived');
    await expect(dialog).toContainText('This cannot be undone');
    await expect(dialog).toContainText('It is not erased');
    await expect(dialog).toContainText('orders, invoices, payments, stock records and history');
    await expect(dialog).toContainText(draft.sku);
    await dialog.getByRole('button', { name: 'Delete product' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('vendor-product-action-done')).toContainText('is deleted. It is archived and kept for your records');

    // Kept, not erased: still the seller's, now ARCHIVED.
    const stored = await request.get(`${API}/vendor/products/${draft.id}`, bearer(sellerToken));
    expect(stored.status()).toBe(200);
    expect((await stored.json()).data.product.status).toBe('ARCHIVED');

    // Listed under Archived; only Edit remains (the editor says it is locked).
    await expect(actions.getByRole('button')).toHaveText(['Edit']);
    await page.getByLabel('Status').selectOption('ARCHIVED');
    await settled(page);
    await expect(page.getByTestId(`vendor-product-${draft.id}-actions`)).toBeVisible();

    page.expectClean();
  });

  test('a product under review offers neither: it must be withdrawn first', async ({ page, request, signIn }) => {
    const adminToken = await tokenFor(request, 'admin');
    const sellerToken = await tokenFor(request, 'vendorB');
    const draft = await freshDraft(request, sellerToken, adminToken);

    // Under review is reached only by submitting, which needs an image this
    // stack cannot upload — so the row is checked for the status it has, and
    // the server's refusal for PENDING_REVIEW is pinned in the backend suite.
    await signIn('vendorB');
    await page.goto('/vendor/products');
    await settled(page);
    await page.route(`**/api/v1/vendor/products?*`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data = body.data.map((item) => (item.id === draft.id ? { ...item, status: 'PENDING_REVIEW' } : item));
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await settled(page);

    await expect(page.getByTestId(`vendor-product-${draft.id}-actions`).getByRole('button')).toHaveText(['Edit']);

    page.expectClean();
    // Tidy: the draft this spec made is archived so it does not linger as live work.
    await page.unroute(`**/api/v1/vendor/products?*`);
    expect((await request.patch(`${API}/vendor/products/${draft.id}/status`, { ...bearer(sellerToken), data: { status: 'ARCHIVED' } })).status()).toBe(200);
  });

  test('at phone width the three actions fit beside each other with no sideways scroll', async ({ page, request, signIn }) => {
    const adminToken = await tokenFor(request, 'admin');
    const helmet = await theHelmet(request, adminToken);

    await page.setViewportSize({ width: 360, height: 780 });
    await signIn('vendorB');
    await page.goto('/vendor/products');
    await settled(page);

    const actions = page.getByTestId(`vendor-product-${helmet.id}-actions`);
    // The row may be further down the list; bring it on screen, then all three
    // buttons must be fully visible together without scrolling sideways.
    await actions.scrollIntoViewIfNeeded();
    for (const name of ['Edit', 'Unpublish', 'Delete']) {
      // eslint-disable-next-line no-await-in-loop
      await expect(actions.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    page.expectClean();
  });
});
