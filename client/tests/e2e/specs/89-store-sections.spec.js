import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { readyVendorStore } from '../storeReady.mjs';

/**
 * ==========================================================================
 *  STORE HOME PAGE SECTIONS (SaaS S6b): sections, collections, preview, theme
 * ==========================================================================
 *
 * Against the real API of the e2e stack, where FEATURE_PREVIEW lets the
 * `stores` and `storeBuilder` switches be turned on (stack.mjs; production
 * ignores it):
 *
 *   a seller makes a collection, adds sections (a collection among them),
 *     moves one up, removes one, sees the server refuse a section left
 *     incomplete, saves; shoppers see nothing new until it is published; the
 *     owner's preview shows the draft; once published shoppers see it
 *   the preview is the owner's alone: signed out it asks for sign-in, another
 *     seller gets only their own store, a shopper account is refused
 *   a quick view opened on a store page wears the store's theme: its Add to
 *     cart is the store's brand colour (and the marketplace's once the
 *     builder is off)
 *
 * Every test puts the switches back OFF.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const BRAND = '#4c1d95';
const BRAND_RGB = 'rgb(76, 29, 149)';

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

/** The vendor's store, open to shoppers, with no sections and no collections. */
async function freshVendorStore(request) {
  const vendor = await token(request, 'vendor');
  const headers = bearer(vendor);
  const store = await readyVendorStore(request, vendor);
  if (store.status !== 'PUBLISHED') {
    const response = await request.post(`${API}/vendor/store/publish`, { headers, data: {} });
    expect(response.ok(), await response.text()).toBe(true);
  }
  const cleared = await request.put(`${API}/vendor/store/design/sections`, { headers, data: { sections: [] } });
  expect(cleared.ok(), await cleared.text()).toBe(true);
  // S6c. Menus can link to collections too: clear them (and the About page) first.
  const menus = await request.put(`${API}/vendor/store/design/navigation`, { headers, data: { header: [], footer: [] } });
  expect(menus.ok(), await menus.text()).toBe(true);
  const pages = await request.put(`${API}/vendor/store/design/pages`, { headers, data: { about: null } });
  expect(pages.ok(), await pages.text()).toBe(true);
  const published = await request.post(`${API}/vendor/store/design/publish`, { headers, data: {} });
  expect(published.ok(), await published.text()).toBe(true);
  const listed = await request.get(`${API}/vendor/store/design/collections`, { headers });
  expect(listed.ok(), await listed.text()).toBe(true);
  for (const collection of (await listed.json()).data.collections) {
    const removed = await request.delete(`${API}/vendor/store/design/collections/${collection.id}`, { headers });
    expect(removed.ok(), await removed.text()).toBe(true);
  }
  return { store, vendor };
}

/** One of the vendor's products on sale, as the picker lists it. */
async function sellableProduct(request, vendor) {
  const response = await request.get(`${API}/vendor/pickers/products?sellableOnly=true&channel=B2C&limit=20`, {
    headers: bearer(vendor),
  });
  expect(response.ok(), await response.text()).toBe(true);
  const product = (await response.json()).data.products.find((entry) => entry.sellable);
  expect(product, 'the e2e vendor has a product on sale').toBeTruthy();
  return product;
}

/** Add a section of `type`; its form opens. Answers the new section's position. */
async function addSection(page, type) {
  await page.getByTestId('sections-add-type').selectOption(type);
  await page.getByTestId('sections-add').click();
  const index = (await page.getByTestId('sections-item').count()) - 1;
  await expect(page.getByTestId(`sections-form-${index}`)).toBeVisible();
  return index;
}

/** The kinds of section drawn, in order (each is a direct child of the list). */
const sectionTypes = (locator) =>
  locator.locator(':scope > section').evaluateAll((nodes) => nodes.map((node) => node.dataset.testid.replace('store-section-', '')));

test.afterEach(async ({ request }) => {
  await setSwitch(request, 'storeBuilder', false);
  await setSwitch(request, 'stores', false);
});

test('a seller builds the home page from sections; shoppers see only what is published', async ({
  page,
  request,
  browser,
  baseURL,
  signIn,
}) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  const { store, vendor } = await freshVendorStore(request);
  const product = await sellableProduct(request, vendor);

  await signIn('vendor');

  // A collection, with one of the seller's products.
  await page.goto('/vendor/store');
  await settled(page);
  await page.getByTestId('store-collections-link').click();
  await expect(page).toHaveURL(/\/vendor\/store\/collections$/);
  await settled(page);
  await page.getByTestId('collections-new').click();
  await page.getByTestId('collections-title').fill('Our picks');
  const form = page.getByTestId('collections-form');
  await form.getByPlaceholder('Search your products by name or SKU').fill(product.sku);
  await form.getByRole('button', { name: new RegExp(product.sku) }).click();
  await expect(page.getByTestId('collections-products')).toContainText(product.name);
  await page.getByTestId('collections-save').click();
  await expect(page.getByTestId('collections-item')).toHaveCount(1);
  await expect(page.getByTestId('collections-item')).toContainText('Our picks');
  await expect(page.getByTestId('collections-item')).toContainText('1 product');

  // Sections.
  await page.goto('/vendor/store/sections');
  await settled(page);
  await expect(page.getByTestId('sections-empty')).toBeVisible();

  const hero = await addSection(page, 'hero');
  await page.getByTestId(`sections-form-${hero}`).getByTestId('field-heading').fill('Welcome to our store');

  const featured = await addSection(page, 'featuredCollection');
  await page.getByTestId(`sections-form-${featured}`).getByTestId('field-collection').selectOption({ label: 'Our picks (1)' });

  const text = await addSection(page, 'richText');
  await page.getByTestId(`sections-form-${text}`).getByTestId('field-body').fill('**Fresh** stock every week');

  const quotes = await addSection(page, 'testimonials');
  const badges = await addSection(page, 'trustBadges');
  await expect(page.getByTestId(`sections-form-${badges}`).getByTestId('field-badge-replacement')).toBeChecked();

  // The text up to the top; the quotes removed.
  await page.getByTestId(`sections-up-${text}`).click();
  await page.getByTestId(`sections-up-${text - 1}`).click();
  await page.getByTestId(`sections-remove-${quotes}`).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('sections-item')).toHaveCount(4);
  await expect(page.getByTestId('sections-item').evaluateAll((items) => items.map((item) => item.dataset.type))).resolves.toEqual([
    'richText',
    'hero',
    'featuredCollection',
    'trustBadges',
  ]);

  // The server's checks are shown on the section they belong to.
  await page.getByTestId('sections-edit-1').click();
  await page.getByTestId('sections-form-1').getByTestId('field-heading').fill('');
  await page.getByTestId('sections-save').click();
  await expect(page.getByTestId('sections-error')).toBeVisible();
  await expect(page.getByTestId('sections-problems-1')).toBeVisible();
  await page.getByTestId('sections-form-1').getByTestId('field-heading').fill('Welcome to our store');

  await page.getByTestId('sections-save').click();
  await expect(page.getByTestId('sections-notice')).toContainText('Draft saved');
  await expect(page.getByTestId('sections-state')).toHaveText('Unpublished changes');

  const shopperContext = await browser.newContext({ baseURL });
  const shopper = await shopperContext.newPage();
  try {
    // Saved is not published.
    await shopper.goto(`/store/${store.slug}`);
    await expect(shopper.getByTestId('store-public-name')).toBeVisible();
    await expect(shopper.getByTestId('store-sections')).toHaveCount(0);

    // The owner's preview shows the draft.
    await page.getByTestId('sections-preview').click();
    await expect(page).toHaveURL(/\/vendor\/store\/preview$/);
    await settled(page);
    await expect(page.getByTestId('store-preview-banner')).toBeVisible();
    await expect(page.getByTestId('store-preview-unpublished')).toBeVisible();
    const preview = page.getByTestId('store-sections');
    await expect(preview).toBeVisible();
    expect(await sectionTypes(preview)).toEqual(['richText', 'hero', 'featuredCollection', 'trustBadges']);
    await expect(page.getByTestId('store-section-richText').locator('strong')).toHaveText('Fresh');
    await expect(page.getByTestId('store-section-featuredCollection')).toContainText(product.name);
    await expect(page.getByTestId('store-trust-replacement')).toContainText('within 7 days of delivery');

    // Published: shoppers see it, in that order.
    await page.getByTestId('store-preview-edit').click();
    await expect(page).toHaveURL(/\/vendor\/store\/sections$/);
    await settled(page);
    await page.getByTestId('sections-publish').click();
    await expect(page.getByTestId('sections-notice')).toContainText('Published');
    await expect(page.getByTestId('sections-state')).toHaveText(/^Published · version \d+$/);

    await shopper.reload();
    const live = shopper.getByTestId('store-sections');
    await expect(live).toBeVisible();
    expect(await sectionTypes(live)).toEqual(['richText', 'hero', 'featuredCollection', 'trustBadges']);
    await expect(shopper.getByTestId('store-section-hero')).toContainText('Welcome to our store');
    const picked = shopper.getByTestId('store-section-featuredCollection').getByRole('link', { name: product.name }).first();
    await expect(picked).toHaveAttribute('href', new RegExp(`^/store/${store.slug}/products/`));

    // A collection on the page cannot be deleted.
    await page.goto('/vendor/store/collections');
    await settled(page);
    await page.getByTestId('collections-delete').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByTestId('collections-delete-error')).toBeVisible();
    await expect(page.getByTestId('collections-item')).toHaveCount(1);

    // Builder off: the sections go with it; nothing is lost.
    await setSwitch(request, 'storeBuilder', false);
    await shopper.reload();
    await expect(shopper.getByTestId('store-public-name')).toBeVisible();
    await expect(shopper.getByTestId('store-sections')).toHaveCount(0);
  } finally {
    await shopperContext.close();
  }

  expect(page.consoleErrors).toEqual([]);
  expect(
    page.networkFailures.filter(
      (line) =>
        !/^PUT \S+\/api\/v1\/vendor\/store\/design\/sections — HTTP 422$/.test(line) &&
        !/^DELETE \S+\/api\/v1\/vendor\/store\/design\/collections\/[0-9a-f]{24} — HTTP 409$/.test(line),
    ),
  ).toEqual([]);
});

test('the draft preview is the owner’s alone', async ({ page, request }) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  const { store, vendor } = await freshVendorStore(request);
  const saved = await request.put(`${API}/vendor/store/design/sections`, {
    headers: bearer(vendor),
    data: { sections: [{ type: 'richText', settings: { heading: 'Draft only', body: 'Not published yet' } }] },
  });
  expect(saved.ok(), await saved.text()).toBe(true);

  // The owner: their draft, never cached.
  const own = await request.get(`${API}/vendor/store/design/preview`, { headers: bearer(vendor) });
  expect(own.status()).toBe(200);
  expect(own.headers()['cache-control']).toContain('no-store');
  const ownBody = (await own.json()).data.preview;
  expect(ownBody.store.slug).toBe(store.slug);
  expect(ownBody.sections.map((section) => section.type)).toEqual(['richText']);

  // Signed out: refused.
  const anonymous = await request.get(`${API}/vendor/store/design/preview`);
  expect(anonymous.status()).toBe(401);

  // A shopper account: refused.
  const customer = await token(request, 'customer');
  const asShopper = await request.get(`${API}/vendor/store/design/preview`, { headers: bearer(customer) });
  expect(asShopper.status()).toBe(403);

  // Another seller: only ever their own store, never this one's draft.
  const other = await token(request, 'vendorB');
  const asOther = await request.get(`${API}/vendor/store/design/preview`, { headers: bearer(other) });
  const otherText = await asOther.text();
  expect(otherText).not.toContain('Draft only');
  expect(otherText).not.toContain(store.slug);

  // Shoppers see none of it.
  const shopperView = await request.get(`${API}/stores/${store.slug}`);
  expect(shopperView.ok()).toBe(true);
  expect(await shopperView.text()).not.toContain('Draft only');

  // The page, signed out, asks for sign-in.
  await page.goto('/vendor/store/preview');
  await expect(page).toHaveURL(/\/login/);
});

test('a quick view opened on a store page wears the store’s theme', async ({ page, request }) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  const { store, vendor } = await freshVendorStore(request);
  const themed = await request.put(`${API}/vendor/store/design/theme`, {
    headers: bearer(vendor),
    data: { preset: 'bold', brand: BRAND },
  });
  expect(themed.ok(), await themed.text()).toBe(true);
  const published = await request.post(`${API}/vendor/store/design/publish`, { headers: bearer(vendor), data: {} });
  expect(published.ok(), await published.text()).toBe(true);

  await page.goto(`/store/${store.slug}`);
  await settled(page);
  await expect(page.getByTestId('store-theme')).toHaveAttribute('data-store-theme', 'bold');
  const opener = page.getByTestId('store-public-products').getByRole('button', { name: /^quick view:/i }).first();
  await opener.focus();
  await page.keyboard.press('Enter');

  const quickView = page.getByTestId('quick-view');
  await expect(quickView).toBeVisible();
  await expect(quickView).toHaveAttribute('data-store-theme', 'bold');
  expect(
    await quickView.evaluate((element) => getComputedStyle(element).getPropertyValue('--color-brand-600').trim()),
  ).toBe(BRAND);
  const addToCart = quickView.getByRole('button', { name: 'Add to cart' });
  await expect(addToCart).toBeVisible();
  expect(await addToCart.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(BRAND_RGB);
  // Its details link stays inside the store.
  await expect(quickView.getByRole('link', { name: /view details/i })).toHaveAttribute(
    'href',
    new RegExp(`^/store/${store.slug}/products/`),
  );
  await page.keyboard.press('Escape');
  await expect(quickView).toHaveCount(0);

  // Builder off: the same quick view is the marketplace's.
  await setSwitch(request, 'storeBuilder', false);
  await page.reload();
  await settled(page);
  await page.getByTestId('store-public-products').getByRole('button', { name: /^quick view:/i }).first().click();
  await expect(quickView).toBeVisible();
  await expect(quickView).not.toHaveAttribute('data-store-theme', /.+/);
  expect(await quickView.getByRole('button', { name: 'Add to cart' }).evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
    BRAND_RGB,
  );

  page.expectClean();
});
