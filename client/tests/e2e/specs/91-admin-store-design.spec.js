import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { readyVendorStore } from '../storeReady.mjs';

/**
 * ==========================================================================
 *  ADMINISTRATORS AND STORE DESIGNS (SaaS S6d)
 * ==========================================================================
 *
 * Against the real API of the e2e stack (FEATURE_PREVIEW lets `stores` and
 * `storeBuilder` be switched on; production ignores it):
 *
 *   an administrator opens a store, sees its published design (sections,
 *     menus, About page, revisions), views it as shoppers see it and views the
 *     seller's draft; removes it with a reason; shoppers then see the
 *     marketplace's look with the default menus and the policy links, and the
 *     admin list finds it under "Design removed"
 *   the seller sees why on their design pages, and publishing again brings
 *     the design back
 *
 * Every test puts the switches back OFF and leaves the store's design empty
 * and published (which also ends a removal).
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const BRAND = '#4c1d95';
const REASON = 'The hero picture shows another shop’s logo.';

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

async function send(request, vendor, method, path, data) {
  const response = await request[method](`${API}/vendor/store/design${path}`, { headers: bearer(vendor), data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

/** No sections, menus or About page, published; then no collections. Ends a removal. */
async function resetDesign(request, vendor) {
  await send(request, vendor, 'put', '/sections', { sections: [] });
  await send(request, vendor, 'put', '/navigation', { header: [], footer: [] });
  await send(request, vendor, 'put', '/pages', { about: null });
  await send(request, vendor, 'post', '/publish', {});
  const listed = await request.get(`${API}/vendor/store/design/collections`, { headers: bearer(vendor) });
  for (const collection of (await listed.json()).data.collections) {
    await request.delete(`${API}/vendor/store/design/collections/${collection.id}`, { headers: bearer(vendor) });
  }
}

test.afterEach(async ({ request }) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  await resetDesign(request, await token(request, 'vendor'));
  await setSwitch(request, 'storeBuilder', false);
  await setSwitch(request, 'stores', false);
});

test('an administrator reviews a store’s design, removes it; the seller publishes again', async ({
  page,
  request,
  browser,
  baseURL,
  signIn,
}) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  const vendor = await token(request, 'vendor');
  const store = await readyVendorStore(request, vendor);
  if (store.status !== 'PUBLISHED') {
    const response = await request.post(`${API}/vendor/store/publish`, { headers: bearer(vendor), data: {} });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await resetDesign(request, vendor);

  // The seller's published design: a theme, a hero, menus and an About page.
  await send(request, vendor, 'put', '/theme', { preset: 'bold', brand: BRAND });
  await send(request, vendor, 'put', '/sections', {
    sections: [{ type: 'hero', settings: { heading: 'Fresh from our farm' } }],
  });
  await send(request, vendor, 'put', '/navigation', {
    header: [{ label: 'Everything', link: { kind: 'catalog' } }],
    footer: [{ label: 'Our story', link: { kind: 'page', page: 'about' } }],
  });
  await send(request, vendor, 'put', '/pages', { about: { heading: 'Our story', body: 'We pick fruit at dawn.' } });
  await send(request, vendor, 'post', '/publish', {});
  // The draft moves on.
  await send(request, vendor, 'put', '/sections', {
    sections: [{ type: 'hero', settings: { heading: 'Draft heading' } }],
  });

  // The administrator reads it.
  await signIn('admin');
  await page.goto(`/admin/stores/${store.id}`);
  await settled(page);
  const card = page.getByTestId('admin-store-design');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('admin-store-design-sections')).toHaveText(/Hero/);
  await expect(card.getByTestId('admin-store-design-menus')).toContainText('Everything');
  await expect(card.getByTestId('admin-store-design-about')).toContainText('We pick fruit at dawn.');
  await expect(card.getByTestId('admin-store-design-summary')).toContainText('Draft has changes');
  await expect(card.getByTestId('admin-store-design-revisions').locator('li').first()).toContainText('Live');

  // As shoppers see it, then the seller's draft.
  await card.getByTestId('admin-store-design-view').click();
  await expect(page.getByTestId('admin-design-preview')).toBeVisible();
  await expect(page.getByTestId('store-section-hero')).toContainText('Fresh from our farm');
  await expect(page.getByTestId('admin-design-preview-about')).toContainText('We pick fruit at dawn.');
  await expect(page.getByTestId('store-footer-policies')).toBeVisible();
  await page.getByTestId('admin-design-preview-tab-draft').click();
  await expect(page.getByTestId('store-section-hero')).toContainText('Draft heading');
  await page.goBack();
  await page.goBack();
  await settled(page);

  // Remove it, with a reason.
  await page.getByTestId('admin-store-design-remove').click();
  await expect(page.getByTestId('admin-store-design-confirm')).toBeDisabled();
  await page.getByTestId('admin-store-design-reason').fill(REASON);
  await page.getByTestId('admin-store-design-confirm').click();
  await expect(page.getByTestId('admin-store-design-removed')).toBeVisible();
  await expect(page.getByTestId('admin-store-design-removal')).toContainText(REASON);
  await expect(page.getByTestId('admin-store-design-remove')).toHaveCount(0);

  // The admin list finds it under "Design removed".
  await page.goto('/admin/stores?design=removed');
  await settled(page);
  await expect(page.getByTestId('admin-stores-row').filter({ hasText: store.name })).toContainText('Design removed');

  // Shoppers: the marketplace's look, the default menus, the policy links.
  const shopperContext = await browser.newContext({ baseURL });
  const shopper = await shopperContext.newPage();
  await shopper.goto(`/store/${store.slug}`);
  await settled(shopper);
  await expect(shopper.getByTestId('store-section-hero')).toHaveCount(0);
  await expect(shopper.getByTestId('store-menu-link')).toHaveText(['Home', 'All products']);
  await expect(shopper.getByTestId('store-footer-policies')).toBeVisible();
  await shopper.goto(`/store/${store.slug}/pages/about`);
  await expect(shopper.getByTestId('store-page-not-found')).toBeVisible();

  // The seller sees why, and publishes again.
  await signIn('vendor');
  await page.goto('/vendor/store/sections');
  await settled(page);
  await expect(page.getByTestId('design-removed-notice')).toContainText(REASON);
  await page.getByTestId('sections-publish').click();
  await expect(page.getByTestId('design-removed-notice')).toHaveCount(0);

  await shopper.goto(`/store/${store.slug}`);
  await settled(shopper);
  await expect(shopper.getByTestId('store-section-hero')).toContainText('Draft heading');
  await expect(shopper.getByTestId('store-menu-link')).toHaveText(['Everything']);
  await shopperContext.close();

  await page.expectClean();
});
