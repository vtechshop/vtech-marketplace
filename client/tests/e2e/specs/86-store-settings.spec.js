import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { readyVendorStore } from '../storeReady.mjs';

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
 *   S6a. Publishing waits for the readiness checklist (logo, contact email,
 *     a product on sale...): the button stays off until every item is ticked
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

async function setSwitch(request, key, enabled) {
  const admin = await token(request, 'admin');
  const response = await request.patch(`${API}/admin/features/${key}`, {
    headers: bearer(admin),
    data: { enabled },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

const setStores = (request, enabled) => setSwitch(request, 'stores', enabled);

test.afterEach(async ({ request }) => {
  await setSwitch(request, 'storeDirectory', false);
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

  // S6a. The checklist: publishing stays off until every item is ticked.
  const checklist = page.getByTestId('store-readiness');
  await expect(checklist).toBeVisible();
  await expect(checklist.locator('li')).toHaveCount(6);
  await expect(page.getByTestId('store-readiness-publishedProduct')).toHaveAttribute('data-ok', 'true');
  if ((await checklist.getAttribute('data-ready')) === 'false') {
    await expect(page.getByTestId('store-publish')).toBeDisabled();
  }
  await readyVendorStore(request, await token(request, 'vendor'));
  await page.reload();
  await settled(page);
  await expect(page.getByTestId('store-readiness')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('store-readiness-logo')).toHaveAttribute('data-ok', 'true');
  await expect(page.getByTestId('store-readiness-contactEmail')).toHaveAttribute('data-ok', 'true');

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
    // S4b. Product links stay inside the store: /store/<slug>/products/<handle or id>.
    const firstProduct = shopper
      .getByTestId('store-public-products')
      .locator(`a[href^="${path}/products/"]`)
      .first();
    await expect(firstProduct).toBeVisible();
    await firstProduct.click();
    await expect(shopper).toHaveURL(new RegExp(`${path}/products/[^/]+$`));
    await expect(shopper.getByTestId('store-product-store-link')).toHaveText(storeName);
    await expect(shopper.getByRole('heading', { level: 1 })).toBeVisible();
    await shopper.getByTestId('store-product-store-link').click();
    await expect(shopper).toHaveURL(new RegExp(`${path}$`));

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

test('the store directory: only with both switches, lists the open store, finds it by name', async ({
  page,
  request,
  signIn,
}) => {
  await setStores(request, true);
  await signIn('vendor');
  await page.goto('/vendor/store');
  await settled(page);
  const storeName = await page.getByTestId('store-name').inputValue();
  if ((await page.getByTestId('store-visibility-status').textContent()).trim() !== 'Open') {
    await readyVendorStore(request, await token(request, 'vendor'));
    await page.reload();
    await settled(page);
    await page.getByTestId('store-publish').click();
    await page.getByRole('dialog').getByRole('button', { name: /^(Publish|Reopen)/ }).click();
    await expect(page.getByTestId('store-visibility-status')).toHaveText('Open');
  }

  // `stores` alone: no directory, no "Stores" link.
  await page.goto('/stores');
  await expect(page.getByTestId('stores-directory-off')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Stores', exact: true })).toHaveCount(0);

  await setSwitch(request, 'storeDirectory', true);
  await page.goto('/');
  await settled(page);
  await page.getByRole('navigation').getByRole('link', { name: 'Stores', exact: true }).first().click();
  await expect(page).toHaveURL(/\/stores$/);
  const list = page.getByTestId('stores-directory-list');
  await expect(list.getByTestId('stores-directory-item').filter({ hasText: storeName })).toBeVisible();

  await page.getByTestId('stores-directory-search').fill(storeName.slice(0, 4));
  await page.getByTestId('stores-directory-search').press('Enter');
  await expect(page).toHaveURL(/\?q=/);
  await expect(list.getByTestId('stores-directory-item').filter({ hasText: storeName })).toBeVisible();
  await page.getByTestId('stores-directory-search').fill('zzzz-no-such-store');
  await page.getByTestId('stores-directory-search').press('Enter');
  await expect(page.getByTestId('stores-directory-empty')).toBeVisible();

  // Pausing takes it off the list.
  await page.goto('/vendor/store');
  await settled(page);
  await page.getByTestId('store-pause').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByTestId('store-visibility-status')).toHaveText('Paused');
  await page.goto('/stores');
  await expect(page.getByTestId('stores-directory')).toBeVisible();
  await expect(page.getByTestId('stores-directory-item').filter({ hasText: storeName })).toHaveCount(0);

  expect(page.consoleErrors).toEqual([]);
  expect(page.networkFailures.filter((line) => !/\/api\/v1\/stores\?.* — HTTP 404$/.test(line))).toEqual([]);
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
