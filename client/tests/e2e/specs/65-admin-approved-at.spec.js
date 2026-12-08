import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ADMIN PRODUCT REVIEW — when a listing was approved
 * ==========================================================================
 *
 * An administrator sees "Approved" and "Approved at <date, time>" for an
 * approved listing — the time of its PRODUCT_APPROVED audit row, from the admin
 * product endpoint. Nothing says how it was approved. Pending, rejected and
 * changes-requested listings show no approval time, and no seller, shopper or
 * storefront page ever shows one.
 *
 * Seeded published products are sent back to review through the real seller
 * endpoints and are put back (published) before each test ends.
 */

const API = `${API_URL}/api/v1`;
const auth = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.ok(), `could not sign in ${email}`).toBe(true);
  return (await response.json()).data.accessToken;
}

/** A published product of the seeded vendor, by position from the END of the list (away from other specs' picks). */
async function publishedProduct(request, vendorToken, fromEnd) {
  const response = await request.get(`${API}/vendor/products?limit=60&status=PUBLISHED`, auth(vendorToken));
  expect(response.ok()).toBe(true);
  const items = (await response.json()).data.sort((a, b) => a.sku.localeCompare(b.sku));
  const product = items[items.length - 1 - fromEnd];
  expect(product, 'the seed should leave enough published products').toBeTruthy();
  return product;
}

/** Back to review the way a seller does: an edit (to DRAFT), then submit. */
async function sendToReview(request, vendorToken, product) {
  const edited = await request.patch(`${API}/vendor/products/${product.id}`, { ...auth(vendorToken), data: { name: product.name } });
  expect(edited.ok(), 'seller edit failed').toBe(true);
  const submitted = await request.post(`${API}/vendor/products/${product.id}/submit`, auth(vendorToken));
  expect(submitted.ok(), 'submit failed').toBe(true);
  expect((await submitted.json()).data.product.status).toBe('PENDING_REVIEW');
}

/** Put a product back in the catalogue (published), whatever state the test left it in. */
async function restore(request, vendorToken, adminToken, productId) {
  const current = (await (await request.get(`${API}/vendor/products/${productId}`, auth(vendorToken))).json()).data.product;
  if (current.status === 'PUBLISHED') return;
  if (current.status !== 'PENDING_REVIEW') {
    if (current.status !== 'DRAFT') {
      await request.patch(`${API}/vendor/products/${productId}`, { ...auth(vendorToken), data: { name: current.name } });
    }
    await request.post(`${API}/vendor/products/${productId}/submit`, auth(vendorToken));
  }
  const reviewed = await request.post(`${API}/admin/products/${productId}/review`, {
    ...auth(adminToken),
    data: { decision: 'APPROVED', reviewNote: 'Restored by the e2e suite' },
  });
  expect(reviewed.ok(), 'could not restore the product').toBe(true);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const panelField = (page, label) =>
  page.locator('#main-content dt', { hasText: new RegExp(`^${escape(label)}$`) }).locator('xpath=following-sibling::dd[1]');

/** Open the listing from the review queue. */
async function openFromQueue(page, product) {
  await page.goto('/admin/products');
  await settled(page);
  await page.locator('#main-content').getByRole('button', { name: new RegExp(escape(product.name)) }).first().click();
  await expect(page.getByRole('heading', { name: product.name }).first()).toBeVisible({ timeout: 15_000 });
}

test.describe('the approval time, in the admin product review', () => {
  test('approved in the review panel: it stays open and shows "Approved" and when — and nothing about how', async ({ page, request, signIn }) => {
    const vendorToken = await tokenFor(request, ACCOUNTS.vendor);
    const adminToken = await tokenFor(request, ACCOUNTS.admin);
    const product = await publishedProduct(request, vendorToken, 0);
    await sendToReview(request, vendorToken, product);
    try {
      await signIn('admin');
      await openFromQueue(page, product);

      // Pending: no approval time.
      await expect(page.getByText('Approved at', { exact: true })).toHaveCount(0);
      expect((await (await request.get(`${API}/admin/products/${product.id}`, auth(adminToken))).json()).data.approvedAt).toBeNull();

      await page.getByRole('button', { name: 'Approve and publish' }).click();

      // The panel stays on the listing, now approved, with the time of its approval.
      await expect(panelField(page, 'Status')).toHaveText('Approved', { timeout: 15_000 });
      const approvedAt = (await (await request.get(`${API}/admin/products/${product.id}`, auth(adminToken))).json()).data.approvedAt;
      expect(approvedAt).toBeTruthy();
      const shown = panelField(page, 'Approved at');
      await expect(shown).toBeVisible();
      await expect(shown.locator('time')).toHaveAttribute('dateTime', approvedAt);
      const expected = await page.evaluate(
        (value) => new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }),
        approvedAt,
      );
      await expect(shown).toHaveText(expected);
      // The existing "nothing to decide" notice; the decision buttons are gone.
      await expect(page.getByText('No longer awaiting review')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Approve and publish' })).toHaveCount(0);
      // Nothing says how it was approved.
      for (const how of [/approved by/i, /manually approved/i, /ai[ -]approved/i, /auto-approved/i]) {
        await expect(panelField(page, 'Approved at')).not.toHaveText(how);
        await expect(panelField(page, 'Status')).not.toHaveText(how);
      }
      // And the listing really is published.
      expect((await request.get(`${API}/catalog/products/${product.id}`)).status()).toBe(200);
      page.expectClean();
    } finally {
      await restore(request, vendorToken, adminToken, product.id);
    }
  });

  /*
   * Changes requested, here. A REJECTED listing cannot be put back through the
   * real endpoints (REJECTED leads only to DRAFT or ARCHIVED, and no seller route
   * takes it to DRAFT), and this suite shares one database — so the rejected
   * case is covered by the server suite (vendorProducts.api.test.js), where each
   * test has its own database.
   */
  test('changes requested: the panel closes as before, and there is no approval time', async ({ page, request, signIn }) => {
    const vendorToken = await tokenFor(request, ACCOUNTS.vendor);
    const adminToken = await tokenFor(request, ACCOUNTS.admin);
    const product = await publishedProduct(request, vendorToken, 1);
    await sendToReview(request, vendorToken, product);
    try {
      await signIn('admin');
      await openFromQueue(page, product);
      await expect(page.getByText('Approved at', { exact: true })).toHaveCount(0);

      await page.getByLabel('Note to the seller').fill('Checked by the e2e suite');
      await page.getByRole('button', { name: 'Request changes', exact: true }).click();
      // As before: the panel closes after a request for changes.
      await expect(page.getByRole('heading', { name: product.name })).toHaveCount(0, { timeout: 15_000 });
      const view = (await (await request.get(`${API}/admin/products/${product.id}`, auth(adminToken))).json()).data;
      expect(view.product.status).toBe('DRAFT');
      expect(view.approvedAt).toBeNull();
      await expect(page.getByText('Approved at', { exact: true })).toHaveCount(0);
      page.expectClean();
    } finally {
      await restore(request, vendorToken, adminToken, product.id);
    }
  });

  test('a seller, a shopper and the storefront never see an approval time', async ({ page, request, signIn }) => {
    const vendorToken = await tokenFor(request, ACCOUNTS.vendor);
    const product = await publishedProduct(request, vendorToken, 0);

    // The APIs they use carry no such field.
    for (const [who, response] of [
      ['seller: product', await request.get(`${API}/vendor/products/${product.id}`, auth(vendorToken))],
      ['seller: list', await request.get(`${API}/vendor/products?limit=60`, auth(vendorToken))],
      ['storefront: product', await request.get(`${API}/catalog/products/${product.id}`)],
      ['storefront: list', await request.get(`${API}/catalog/products`)],
    ]) {
      expect(response.ok(), who).toBe(true);
      expect(await response.text(), who).not.toContain('approvedAt');
    }
    // The admin endpoint stays closed to the seller.
    const refused = await request.get(`${API}/admin/products/${product.id}`, auth(vendorToken));
    expect(refused.status()).toBe(403);
    expect(await refused.text()).not.toContain('approvedAt');

    // Nor do their pages.
    await signIn('vendor');
    await page.goto(`/vendor/products/${product.id}`);
    await settled(page);
    await expect(page.locator('#main-content')).not.toContainText(/approved at/i);
    await page.goto(`/products/${product.id}`);
    await settled(page);
    await expect(page.locator('#main-content')).not.toContainText(/approved at/i);
    page.expectClean();
  });
});
