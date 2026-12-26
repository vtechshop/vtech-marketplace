import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  STORE SETTINGS (SaaS S3): a seller's own store, as a DRAFT
 * ==========================================================================
 *
 * Against the real API of the e2e stack, where FEATURE_PREVIEW lets the
 * `stores` switch be turned on (stack.mjs; production ignores it):
 *
 *   while `stores` is off, the seller dashboard offers no store, and the
 *     settings page says stores are not switched on
 *   once it is on, the dashboard links to Store settings; the store is a
 *     DRAFT with an address made for it; details save and survive a reload;
 *     the address is checked while typing and can be changed
 *   a seller publishes the store; a signed-out shopper sees it at
 *     /store/<slug> with its products; pausing closes it ("not found")
 *   an unknown address shows "Store not found"
 *   a customer cannot open the page
 *
 * Every test puts the switch back OFF, so the platform is left as found.
 * Logo and banner uploads need Cloudinary, which this stack does not have:
 * they are covered by server/tests/integration/stores.api.test.js.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function token(request, role) {
  const response = await request.post(`${API}/auth/login`, {
    data: { email: ACCOUNTS[role], password: PASSWORD },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.accessToken;
}

async function setStores(request, enabled) {
  const admin = await token(request, 'admin');
  const response = await request.patch(`${API}/admin/features/stores`, {
    headers: bearer(admin),
    data: { enabled },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test.afterEach(async ({ request }) => {
  await setStores(request, false);
});

test('while stores is off, the dashboard offers no store and the page says why', async ({ page, signIn }) => {
  await signIn('vendor');
  await page.goto('/vendor/dashboard');
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Billing & invoice details' })).toBeVisible();
  await expect(page.getByTestId('vendor-store-link')).toHaveCount(0);

  await page.goto('/vendor/store');
  await settled(page);
  await expect(page.getByTestId('store-disabled')).toBeVisible();
  await expect(page.getByTestId('store-form')).toHaveCount(0);

  // The one refusal is the answer the page explains (FEATURE_DISABLED).
  expect(page.consoleErrors).toEqual([]);
  expect(
    page.networkFailures.filter((line) => !/^GET \S+\/api\/v1\/vendor\/store — HTTP 403$/.test(line)),
  ).toEqual([]);
});

test('a seller sets up their draft store: details, and an address checked while typing', async ({
  page,
  request,
  signIn,
}) => {
  await setStores(request, true);
  await signIn('vendor');
  await page.goto('/vendor/dashboard');
  await settled(page);

  await page.getByTestId('vendor-store-link').click();
  await expect(page).toHaveURL(/\/vendor\/store$/);
  await settled(page);
  await expect(page.getByTestId('store-status')).toHaveText('Draft');
  await expect(page.getByTestId('store-path')).toHaveText(/^\/store\/[a-z0-9-]+$/);

  // Details save, and survive a reload.
  const name = `E2E Store ${Date.now().toString(36)}`;
  await page.getByTestId('store-name').fill(name);
  await page.getByTestId('store-description').fill('Fresh stock every week.');
  await page.getByTestId('store-city').fill('Madurai');
  await page.getByTestId('store-show-address').check();
  await page.getByTestId('store-save').click();
  await expect(page.getByTestId('store-saved')).toBeVisible();

  await page.reload();
  await settled(page);
  await expect(page.getByTestId('store-name')).toHaveValue(name);
  await expect(page.getByTestId('store-description')).toHaveValue('Fresh stock every week.');
  await expect(page.getByTestId('store-city')).toHaveValue('Madurai');
  await expect(page.getByTestId('store-show-address')).toBeChecked();

  // A bad name is stopped before it is sent.
  await page.getByTestId('store-name').fill('x');
  await page.getByTestId('store-save').click();
  await expect(page.getByText('Store name must be at least 2 characters')).toBeVisible();
  await expect(page.getByTestId('store-saved')).toHaveCount(0);

  // The address: refused words are explained while typing, a free one saves.
  const slugInput = page.getByTestId('store-slug-input');
  await slugInput.fill('admin');
  await expect(page.getByTestId('store-slug-check')).toHaveText(/reserved/i);
  await expect(page.getByTestId('store-slug-save')).toBeDisabled();

  await slugInput.fill('Bad Address!');
  await expect(page.getByTestId('store-slug-check')).toHaveText(/lowercase letters/i);

  const slug = `e2e-${Date.now().toString(36)}`;
  await slugInput.fill(slug);
  await expect(page.getByTestId('store-slug-check')).toHaveText('Available');
  await page.getByTestId('store-slug-save').click();
  await expect(page.getByTestId('store-slug-saved')).toBeVisible();
  await expect(page.getByTestId('store-path')).toHaveText(`/store/${slug}`);

  await page.reload();
  await settled(page);
  await expect(page.getByTestId('store-path')).toHaveText(`/store/${slug}`);

  page.expectClean();
});

test('a seller publishes their store, shoppers see it, and pausing closes it', async ({
  page,
  request,
  browser,
  baseURL,
  signIn,
}) => {
  await setStores(request, true);
  await signIn('vendor');
  await page.goto('/vendor/store');
  await settled(page);
  const path = (await page.getByTestId('store-path').textContent()).trim();
  const storeName = await page.getByTestId('store-name').inputValue();

  // Publish, confirmed first.
  await page.getByTestId('store-publish').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(path);
  await dialog.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByTestId('store-visibility-status')).toHaveText('Open');
  // The address is locked once shoppers may have the link.
  await expect(page.getByTestId('store-slug-input')).toHaveCount(0);

  // A signed-out shopper sees the store and its own products.
  // A fresh context does not inherit the config's baseURL.
  const shopperContext = await browser.newContext({ baseURL });
  const shopper = await shopperContext.newPage();
  try {
    await shopper.goto(path);
    await expect(shopper.getByTestId('store-public-name')).toHaveText(storeName);
    await expect(shopper.getByTestId('store-public-products').locator('li').first()).toBeVisible();
    const firstProduct = shopper.getByTestId('store-public-products').locator('a[href^="/products/"]').first();
    await expect(firstProduct).toBeVisible();

    // The owner's "View your store" goes to the same page.
    await page.getByTestId('store-view-link').click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByTestId('store-public-name')).toHaveText(storeName);

    // Pause: shoppers get "not found", the seller sees Paused.
    await page.goto('/vendor/store');
    await settled(page);
    await page.getByTestId('store-pause').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(page.getByTestId('store-visibility-status')).toHaveText('Paused');
    await expect(page.getByTestId('store-publish')).toHaveText('Reopen store');

    await shopper.reload();
    await expect(shopper.getByTestId('store-not-found')).toBeVisible();
  } finally {
    await shopperContext.close();
  }

  page.expectClean();
});

test('an unknown store address shows "Store not found"', async ({ page }) => {
  await page.goto('/store/no-such-store-here');
  await expect(page.getByTestId('store-not-found')).toBeVisible();
  expect(page.consoleErrors).toEqual([]);
  expect(
    page.networkFailures.filter((line) => !/^GET \S+\/api\/v1\/stores\/no-such-store-here — HTTP 404$/.test(line)),
  ).toEqual([]);
});

test('a customer cannot open store settings', async ({ page, request, signIn }) => {
  await setStores(request, true);
  await signIn('customer');
  await page.goto('/vendor/store');
  await settled(page);
  await expect(page.getByTestId('store-form')).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/vendor\/store$/);

  page.expectClean();
});
