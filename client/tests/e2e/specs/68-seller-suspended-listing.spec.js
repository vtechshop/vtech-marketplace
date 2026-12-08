import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A SUSPENDED LISTING, CORRECTED BY ITS SELLER
 * ==========================================================================
 *
 * The platform team takes one of vendor B's listings down. Vendor B sees why,
 * and that saving a correction moves it to Draft and needs review again. They
 * save one: the listing is Draft, still off the storefront, and the platform
 * team's "Reinstate" no longer applies to it. Only submit + review brings it
 * back — which the spec does at the end, with the original text, so no later
 * spec finds it missing or changed.
 */

const API = `${API_URL}/api/v1`;
const SKU = 'AUD-B-GLOVE-01';
const REASON = 'Counterfeit labels reported by the brand owner.';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, who) {
  const login = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[who], password: PASSWORD } });
  expect(login.status()).toBe(200);
  return (await login.json()).data.accessToken;
}

async function theListing(request, adminToken) {
  const found = await request.get(`${API}/admin/products`, { ...bearer(adminToken), params: { q: SKU } });
  const [listing] = (await found.json()).data;
  expect(listing, `the seeded listing ${SKU} is missing`).toBeTruthy();
  return listing;
}

/** Back on sale exactly as it was, whatever the spec left it as. */
async function putBack(request, { adminToken, sellerToken, id, original }) {
  const status = (await theListing(request, adminToken)).status;
  if (status === 'SUSPENDED') {
    expect((await request.post(`${API}/admin/products/${id}/reinstate`, { ...bearer(adminToken), data: {} })).status()).toBe(200);
    return;
  }
  if (status === 'PUBLISHED') return;
  if (status === 'DRAFT') {
    const restored = await request.patch(`${API}/vendor/products/${id}`, { ...bearer(sellerToken), data: { shortDescription: original } });
    expect(restored.status(), await restored.text()).toBe(200);
    const submitted = await request.post(`${API}/vendor/products/${id}/submit`, bearer(sellerToken));
    expect(submitted.status(), await submitted.text()).toBe(200);
  }
  const approved = await request.post(`${API}/admin/products/${id}/review`, { ...bearer(adminToken), data: { decision: 'APPROVED' } });
  expect(approved.status(), await approved.text()).toBe(200);
}

test('the seller sees why it was taken down, corrects it into Draft, and it stays off sale until reviewed', async ({ page, request, signIn }) => {
  test.setTimeout(120_000);
  const adminToken = await tokenFor(request, 'admin');
  const sellerToken = await tokenFor(request, 'vendorB');
  const listing = await theListing(request, adminToken);
  expect(listing.status).toBe('PUBLISHED');
  const original = (await (await request.get(`${API}/vendor/products/${listing.id}`, bearer(sellerToken))).json()).data.product.shortDescription ?? '';

  try {
    const suspended = await request.post(`${API}/admin/products/${listing.id}/suspend`, { ...bearer(adminToken), data: { reason: REASON } });
    expect(suspended.status()).toBe(200);

    await signIn('vendorB');

    // The list marks it.
    await page.goto('/vendor/products');
    await settled(page);
    await expect(page.getByTestId(`vendor-product-${listing.id}-suspended`)).toContainText('moves to Draft and needs review again');

    // The editor says why, and what saving does.
    await page.goto(`/vendor/products/${listing.id}`);
    await settled(page);
    const notice = page.getByTestId('product-suspended-notice');
    await expect(notice).toContainText('Suspended by the platform team');
    await expect(notice).toContainText(REASON);
    await expect(notice).toContainText('saving any change');
    await expect(page.getByRole('button', { name: 'Submit for review' })).toHaveCount(0);

    // The correction.
    await page.getByLabel('Short description').fill('Genuine branded welding gloves, labels corrected.');
    await page.getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByTestId('product-suspended-notice')).toHaveCount(0);
    await expect(page.locator('#main-content').getByText('DRAFT', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit for review' })).toBeVisible();

    // Still off sale, and the platform team's shortcut no longer applies.
    expect((await request.get(`${API}/catalog/products/${listing.id}`)).status()).toBe(404);
    expect((await request.post(`${API}/admin/products/${listing.id}/reinstate`, { ...bearer(adminToken), data: {} })).status()).toBe(409);
    expect((await theListing(request, adminToken)).status).toBe('DRAFT');

    page.expectClean();
  } finally {
    await putBack(request, { adminToken, sellerToken, id: listing.id, original });
    expect((await theListing(request, adminToken)).status).toBe('PUBLISHED');
  }
});
