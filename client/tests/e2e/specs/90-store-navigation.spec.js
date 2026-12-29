import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { readyVendorStore } from '../storeReady.mjs';

/**
 * ==========================================================================
 *  STORE COLLECTIONS, MENUS AND PAGES (SaaS S6c)
 * ==========================================================================
 *
 * Against the real API of the e2e stack (FEATURE_PREVIEW lets `stores` and
 * `storeBuilder` be switched on; production ignores it):
 *
 *   a seller makes a hand-picked collection with its own web address and a
 *     category collection, builds a header and footer menu, writes an About
 *     page; the owner's preview shows the draft; shoppers see the default
 *     menus until it is published, then the seller's: the menu leads to the
 *     collection's page and the About page, the footer to the platform's
 *     policies; hiding the collection takes its page and menu link away
 *   a collection page wears the store's theme (its quick view's Add to cart
 *     is the store's brand colour); hidden, unknown and builder-off
 *     collections and pages are one "not found"
 *
 * Every test puts the switches back OFF and leaves the store's menus empty.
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

/** Empty menus, no About page, no sections, published; then no collections. */
async function resetDesign(request, vendor) {
  const headers = bearer(vendor);
  for (const [path, data] of [
    ['sections', { sections: [] }],
    ['navigation', { header: [], footer: [] }],
    ['pages', { about: null }],
  ]) {
    const response = await request.put(`${API}/vendor/store/design/${path}`, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
  }
  const published = await request.post(`${API}/vendor/store/design/publish`, { headers, data: {} });
  expect(published.ok(), await published.text()).toBe(true);
  const listed = await request.get(`${API}/vendor/store/design/collections`, { headers });
  expect(listed.ok(), await listed.text()).toBe(true);
  for (const collection of (await listed.json()).data.collections) {
    const removed = await request.delete(`${API}/vendor/store/design/collections/${collection.id}`, { headers });
    expect(removed.ok(), await removed.text()).toBe(true);
  }
}

/** The vendor's store, open to shoppers, with a clean design. */
async function freshVendorStore(request) {
  const vendor = await token(request, 'vendor');
  const store = await readyVendorStore(request, vendor);
  if (store.status !== 'PUBLISHED') {
    const response = await request.post(`${API}/vendor/store/publish`, { headers: bearer(vendor), data: {} });
    expect(response.ok(), await response.text()).toBe(true);
  }
  await resetDesign(request, vendor);
  return { store, vendor };
}

/** One of the vendor's products on sale, with its category. */
async function sellableProduct(request, vendor) {
  const response = await request.get(`${API}/vendor/pickers/products?sellableOnly=true&channel=B2C&limit=20`, {
    headers: bearer(vendor),
  });
  expect(response.ok(), await response.text()).toBe(true);
  const product = (await response.json()).data.products.find((entry) => entry.sellable);
  expect(product, 'the e2e vendor has a product on sale').toBeTruthy();
  const detail = await request.get(`${API}/catalog/products/${product.id}`);
  expect(detail.ok(), await detail.text()).toBe(true);
  const category = (await detail.json()).data.product.category;
  return { ...product, category: typeof category === 'object' ? category?.id : category };
}

const menuLabels = (locator) => locator.getByTestId('store-menu-link').allTextContents();

test.afterEach(async ({ request }) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  await resetDesign(request, await token(request, 'vendor'));
  await setSwitch(request, 'storeBuilder', false);
  await setSwitch(request, 'stores', false);
});

test('a seller builds collections, menus and an About page; shoppers see them once published', async ({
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
  expect(product.category, 'the e2e product has a category').toBeTruthy();

  await signIn('vendor');

  // A hand-picked collection, with a chosen web address.
  await page.goto('/vendor/store/collections');
  await settled(page);
  await page.getByTestId('collections-new').click();
  await page.getByTestId('collections-title').fill('Weekly picks');
  await page.getByTestId('collections-handle').fill('weekly-picks');
  const form = page.getByTestId('collections-form');
  await form.getByPlaceholder('Search your products by name or SKU').fill(product.sku);
  await form.getByRole('button', { name: new RegExp(product.sku) }).click();
  await expect(page.getByTestId('collections-products')).toContainText(product.name);
  await page.getByTestId('collections-save').click();
  await expect(page.getByTestId('collections-item')).toHaveCount(1);

  // A category collection: everything the seller sells in a category.
  await page.getByTestId('collections-new').click();
  await page.getByTestId('collections-title').fill('Whole category');
  await page.getByTestId('collections-kind').selectOption('CATEGORY');
  await page.getByTestId('collections-category').selectOption(product.category);
  await expect(page.getByTestId('collections-products')).toHaveCount(0);
  await page.getByTestId('collections-save').click();
  await expect(page.getByTestId('collections-item')).toHaveCount(2);
  const categoryRow = page.locator('[data-testid="collections-item"][data-kind="CATEGORY"]');
  await expect(categoryRow).toContainText('Everything in');
  await expect(categoryRow).toContainText(`/store/${store.slug}/collections/whole-category`);

  // Menus, reached from Store settings.
  await page.goto('/vendor/store');
  await settled(page);
  await page.getByTestId('store-navigation-link').click();
  await expect(page).toHaveURL(/\/vendor\/store\/navigation$/);
  await settled(page);
  await page.getByTestId('navigation-header-add').click();
  await page.getByTestId('navigation-header-label-0').fill('Weekly picks');
  await page.getByTestId('navigation-header-link-0-kind').selectOption('collection');
  await page.getByTestId('navigation-header-link-0-collection').selectOption({ label: 'Weekly picks' });
  await page.getByTestId('navigation-header-add').click();
  await page.getByTestId('navigation-header-label-1').fill('Our story');
  await page.getByTestId('navigation-header-link-1-kind').selectOption('page');
  await page.getByTestId('navigation-header-link-1-page').selectOption('about');
  await page.getByTestId('navigation-header-add').click();
  await page.getByTestId('navigation-header-label-2').fill('Everything');
  await page.getByTestId('navigation-header-link-2-kind').selectOption('catalog');
  // Moved to the front.
  await page.getByTestId('navigation-header-up-2').click();
  await page.getByTestId('navigation-header-up-1').click();
  await page.getByTestId('navigation-footer-add').click();
  await page.getByTestId('navigation-footer-label-0').fill('Reach us');
  await page.getByTestId('navigation-footer-link-0-kind').selectOption('page');
  await page.getByTestId('navigation-footer-link-0-page').selectOption('contact');
  await page.getByTestId('navigation-save').click();
  await expect(page.getByTestId('navigation-notice')).toContainText('Draft saved');

  // The About page.
  await page.goto('/vendor/store/pages');
  await settled(page);
  await page.getByTestId('pages-about-heading').fill('Our story');
  await page.getByTestId('pages-about-body').fill('**Fresh** stock every morning.\n- Local farms\n- Fair prices');
  await expect(page.getByTestId('pages-about-preview').locator('strong')).toHaveText('Fresh');
  await page.getByTestId('pages-save').click();
  await expect(page.getByTestId('pages-notice')).toContainText('Draft saved');

  // The owner's preview: the draft menus and About page.
  await page.goto('/vendor/store/preview');
  await settled(page);
  expect(await menuLabels(page.getByTestId('store-menu'))).toEqual(['Everything', 'Weekly picks', 'Our story']);
  await expect(page.getByTestId('store-preview-about')).toContainText('Local farms');

  // A shopper, before publishing: the default menus, no About page.
  const shopperContext = await browser.newContext({ baseURL });
  const shopper = await shopperContext.newPage();
  try {
    await shopper.goto(`/store/${store.slug}`);
    await settled(shopper);
    expect(await menuLabels(shopper.getByTestId('store-menu'))).toEqual(['Home', 'All products']);
    await expect(shopper.getByTestId('store-footer-policies')).toBeVisible();
    await expect(shopper.getByTestId('store-policy-returns')).toHaveAttribute('href', '/return-replacement-policy');
    await expect(shopper.getByTestId('store-policy-refunds')).toHaveAttribute('href', '/refund-policy');

    // Publish (from the About page).
    await page.goto('/vendor/store/pages');
    await settled(page);
    await page.getByTestId('pages-publish').click();
    await expect(page.getByTestId('pages-notice')).toContainText('Published');

    await shopper.reload();
    await settled(shopper);
    expect(await menuLabels(shopper.getByTestId('store-menu'))).toEqual(['Everything', 'Weekly picks', 'Our story']);
    await expect(shopper.getByTestId('store-footer').getByTestId('store-footer-link')).toHaveText(['Reach us']);

    // The menu leads to the collection's page.
    await shopper.getByTestId('store-menu').getByRole('link', { name: 'Weekly picks' }).click();
    await expect(shopper).toHaveURL(new RegExp(`/store/${store.slug}/collections/weekly-picks$`));
    await settled(shopper);
    await expect(shopper.getByTestId('store-collection-title')).toHaveText('Weekly picks');
    await expect(shopper.getByTestId('store-collection-products')).toContainText(product.name);
    await expect(
      shopper.getByTestId('store-collection-products').getByRole('link', { name: product.name }).first(),
    ).toHaveAttribute('href', new RegExp(`^/store/${store.slug}/products/`));

    // …and to the About page, drawn as text with its few marks.
    await shopper.getByTestId('store-menu').getByRole('link', { name: 'Our story' }).click();
    await expect(shopper).toHaveURL(new RegExp(`/store/${store.slug}/pages/about$`));
    await expect(shopper.getByTestId('store-page-title')).toHaveText('Our story');
    await expect(shopper.getByTestId('store-page-body').locator('strong')).toHaveText('Fresh');
    await expect(shopper.getByTestId('store-page-body').locator('li')).toHaveText(['Local farms', 'Fair prices']);

    // The footer link: the Contact page.
    await shopper.getByTestId('store-footer').getByRole('link', { name: 'Reach us' }).click();
    await expect(shopper).toHaveURL(new RegExp(`/store/${store.slug}/pages/contact$`));
    await expect(shopper.getByTestId('store-page-contact-details')).toBeVisible();

    // "Everything": the whole catalogue.
    await shopper.getByTestId('store-menu').getByRole('link', { name: 'Everything' }).click();
    await expect(shopper).toHaveURL(new RegExp(`/store/${store.slug}/products$`));
    await expect(shopper.getByTestId('store-public-products')).toBeVisible();
    await expect(shopper.getByTestId('store-sections')).toHaveCount(0);

    // The category collection has its own page too.
    await shopper.goto(`/store/${store.slug}/collections/whole-category`);
    await settled(shopper);
    await expect(shopper.getByTestId('store-collection-products')).toContainText(product.name);

    // Hidden: its page is "not found" and its menu link goes.
    await page.goto('/vendor/store/collections');
    await settled(page);
    await page.locator('[data-testid="collections-item"][data-kind="MANUAL"]').getByTestId('collections-edit').click();
    await page.getByTestId('collections-visible').uncheck();
    await page.getByTestId('collections-save').click();
    await expect(page.locator('[data-testid="collections-item"][data-visible="false"]')).toHaveCount(1);

    await shopper.goto(`/store/${store.slug}/collections/weekly-picks`);
    await expect(shopper.getByTestId('store-collection-not-found')).toBeVisible();
    await shopper.goto(`/store/${store.slug}`);
    await settled(shopper);
    expect(await menuLabels(shopper.getByTestId('store-menu'))).toEqual(['Everything', 'Our story']);
  } finally {
    await shopperContext.close();
  }

  expect(page.consoleErrors).toEqual([]);
  expect(page.networkFailures).toEqual([]);
});

test('a collection page wears the store’s theme; hidden things are one “not found”', async ({ page, request }) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  const { store, vendor } = await freshVendorStore(request);
  const headers = bearer(vendor);
  const product = await sellableProduct(request, vendor);

  const themed = await request.put(`${API}/vendor/store/design/theme`, { headers, data: { preset: 'bold', brand: BRAND } });
  expect(themed.ok(), await themed.text()).toBe(true);
  const published = await request.post(`${API}/vendor/store/design/publish`, { headers, data: {} });
  expect(published.ok(), await published.text()).toBe(true);
  const made = await request.post(`${API}/vendor/store/design/collections`, {
    headers,
    data: { title: 'Brand test', productIds: [product.id] },
  });
  expect(made.ok(), await made.text()).toBe(true);
  const collection = (await made.json()).data.collection;
  expect(collection.handle).toBe('brand-test');

  await page.goto(`/store/${store.slug}/collections/brand-test`);
  await settled(page);
  await expect(page.getByTestId('store-theme')).toHaveAttribute('data-store-theme', 'bold');
  const opener = page.getByTestId('store-collection-products').getByRole('button', { name: /^quick view:/i }).first();
  await opener.focus();
  await page.keyboard.press('Enter');
  const quickView = page.getByTestId('quick-view');
  await expect(quickView).toHaveAttribute('data-store-theme', 'bold');
  const addToCart = quickView.getByRole('button', { name: 'Add to cart' });
  expect(await addToCart.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(BRAND_RGB);
  await expect(quickView.getByRole('link', { name: /view details/i })).toHaveAttribute(
    'href',
    new RegExp(`^/store/${store.slug}/products/`),
  );
  await page.keyboard.press('Escape');

  // The same "not found" for hidden, unknown and another store's collections.
  const hidden = await request.patch(`${API}/vendor/store/design/collections/${collection.id}`, {
    headers,
    data: { visible: false },
  });
  expect(hidden.ok(), await hidden.text()).toBe(true);
  const answers = await Promise.all(
    ['brand-test', collection.id, 'no-such-collection'].map((ref) => request.get(`${API}/stores/${store.slug}/collections/${ref}`)),
  );
  const bodies = await Promise.all(answers.map((response) => response.json()));
  for (const [index, response] of answers.entries()) {
    expect(response.status()).toBe(404);
    expect(bodies[index].code).toBe('COLLECTION_NOT_FOUND');
  }
  expect(new Set(bodies.map((body) => body.message)).size).toBe(1);

  // Builder off: no collection pages, no store pages, no menus.
  await request.patch(`${API}/vendor/store/design/collections/${collection.id}`, { headers, data: { visible: true } });
  await setSwitch(request, 'storeBuilder', false);
  expect((await request.get(`${API}/stores/${store.slug}/collections/brand-test`)).status()).toBe(404);
  expect((await request.get(`${API}/stores/${store.slug}/pages/contact`)).status()).toBe(404);
  const plain = await (await request.get(`${API}/stores/${store.slug}`)).json();
  expect(plain.data.store.navigation).toBeNull();

  page.expectClean();
});
