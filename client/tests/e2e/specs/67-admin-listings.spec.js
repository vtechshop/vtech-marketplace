import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  LISTINGS — every product, and taking ONE down, in the admin console
 * ==========================================================================
 *
 * The console's Listings screen over the real API: search and filters, a
 * suspension that needs a reason and a confirmation, the storefront losing the
 * listing, a reinstatement offered only where the server allows it, refusals in
 * the server's words, and the screen hidden from anyone without the
 * permission.
 *
 * It acts on one seeded listing (vendor B's welding gloves) and always puts it
 * back, so no spec after this one finds it missing.
 */

const API = `${API_URL}/api/v1`;
const SKU = 'AUD-B-GLOVE-01';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function adminToken(request) {
  const login = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS.admin, password: PASSWORD } });
  expect(login.status()).toBe(200);
  return (await login.json()).data.accessToken;
}

async function theListing(request, token) {
  const found = await request.get(`${API}/admin/products`, { ...bearer(token), params: { q: SKU } });
  expect(found.status()).toBe(200);
  const [listing] = (await found.json()).data;
  expect(listing, `the seeded listing ${SKU} is missing`).toBeTruthy();
  return listing;
}

/** Back on sale, whatever a spec left it as. */
async function putBack(request, token, id) {
  const listing = (await (await request.get(`${API}/admin/products/${id}`, bearer(token))).json()).data.product;
  if (listing?.status === 'SUSPENDED') {
    const res = await request.post(`${API}/admin/products/${id}/reinstate`, { ...bearer(token), data: { note: 'E2E: put back' } });
    expect(res.status(), await res.text()).toBe(200);
  }
}

const main = (page) => page.locator('#main-content');
const row = (page, id) => page.getByTestId(`admin-listing-${id}`);

test.describe('the Listings screen', () => {
  test('search, suspend with a reason, gone from the storefront, reinstate — the list follows each step', async ({ page, request, signIn }) => {
    test.setTimeout(120_000);
    const token = await adminToken(request);
    const listing = await theListing(request, token);
    expect(listing.status).toBe('PUBLISHED');

    try {
      await signIn('admin');
      await page.goto('/admin/listings');
      await settled(page);
      await expect(page.getByRole('link', { name: 'Listings' }).first()).toBeVisible();

      await main(page).getByLabel('Search', { exact: true }).fill(SKU);
      await expect(row(page, listing.id)).toBeVisible();
      await expect(row(page, listing.id)).toContainText('Live');
      await expect(row(page, listing.id)).toContainText(listing.seller.businessName);

      // Suspend: a reason is required, the dialog names the listing.
      await row(page, listing.id).getByRole('button', { name: 'Suspend' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText(`Suspend ${listing.name}?`);
      const confirm = dialog.getByRole('button', { name: 'Suspend listing' });
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel(/reason/i).fill('too short');
      await expect(confirm).toBeDisabled();
      await dialog.getByLabel(/reason/i).fill('Counterfeit labels reported by the brand owner.');
      await confirm.click();

      await expect(page.getByTestId('admin-listings-done')).toContainText(`${listing.name} was suspended`);
      await expect(row(page, listing.id)).toContainText('Suspended');
      await expect(page.getByTestId(`admin-listing-${listing.id}-reason`)).toContainText('Counterfeit labels reported by the brand owner.');

      // Off the storefront.
      expect((await request.get(`${API}/catalog/products/${listing.id}`)).status()).toBe(404);

      // The Suspended filter finds it.
      await main(page).getByLabel('Status', { exact: true }).selectOption('SUSPENDED');
      await expect(row(page, listing.id)).toBeVisible();

      // Reinstate: offered because the server says it may go back.
      await row(page, listing.id).getByRole('button', { name: 'Reinstate' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Reinstate listing' }).click();
      await expect(page.getByTestId('admin-listings-done')).toContainText(`${listing.name} is live again`);
      await main(page).getByLabel('Status', { exact: true }).selectOption('');
      await expect(row(page, listing.id)).toContainText('Live');
      expect((await request.get(`${API}/catalog/products/${listing.id}`)).status()).toBe(200);

      page.expectClean();
    } finally {
      await putBack(request, token, listing.id);
    }
  });

  test('a refusal is shown in the server\'s words, and nothing is shown as done', async ({ page, request, signIn }) => {
    const token = await adminToken(request);
    const listing = await theListing(request, token);

    await signIn('admin');
    // The server refuses this one request, as it does when the listing changed meanwhile.
    await page.route(`**/api/v1/admin/products/${listing.id}/suspend`, (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, code: 'CONFLICT', message: 'This product changed while the request was being handled. Reload it and try again.' }),
      }),
    );
    await page.goto('/admin/listings');
    await settled(page);
    await main(page).getByLabel('Search', { exact: true }).fill(SKU);
    await row(page, listing.id).getByRole('button', { name: 'Suspend' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/reason/i).fill('Counterfeit labels reported by the brand owner.');
    await dialog.getByRole('button', { name: 'Suspend listing' }).click();

    await expect(dialog).toContainText('This product changed while the request was being handled.');
    await expect(page.getByTestId('admin-listings-done')).toHaveCount(0);
    expect((await theListing(request, token)).status).toBe('PUBLISHED');

    expect(page.networkFailures).toEqual([expect.stringMatching(/^POST .*\/suspend — HTTP 409$/)]);
  });

  test('anyone without the permission is refused the screen, and the server refuses them too', async ({ page, request, signIn }) => {
    await signIn('vendor');
    await page.goto('/admin/listings');
    await expect(page).not.toHaveURL(/\/admin\/listings$/);

    const vendorLogin = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS.vendor, password: PASSWORD } });
    const vendorToken = (await vendorLogin.json()).data.accessToken;
    expect((await request.get(`${API}/admin/products`, bearer(vendorToken))).status()).toBe(403);
  });
});
