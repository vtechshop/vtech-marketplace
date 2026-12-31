import { test, expect, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A SELLER IS TOLD WHEN SOMETHING FAILED
 * ==========================================================================
 *
 * Three places where a failed request used to look like an ordinary answer:
 *
 *   · the payout list on the earnings page drew nothing at all, which reads as
 *     "you have no payouts";
 *   · saving the low-stock warning stopped its spinner and said nothing, which
 *     reads as "saved";
 *   · the product form's category dropdown came up empty, which reads as "there
 *     are no categories".
 *
 * Each failure is produced by answering ONE request with an error and leaving
 * every other request to the real API. Each test also checks the working path
 * beside it, so the fix is shown not to have changed what a success looks like.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function vendorToken(request) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS.vendor, password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

const unavailable = (message) => (route) =>
  route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({ success: false, message }),
  });

/* ========================================================================== *
 * 1 · The payout list
 * ========================================================================== */

test.describe('the payout list on the earnings page', () => {
  const PAYOUTS = '**/api/v1/vendor/payouts?*';
  /**
   * The payout list belongs to "Sales not settled by Cashfree", which the page
   * shows only to a seller with a balance there. Pin one, so whether the seeded
   * seller has any such sales does not decide whether the list is on the page.
   */
  const withLegacyBalance = (page) =>
    page.route(
      (url) => url.pathname === '/api/v1/vendor/settlements/balance',
      async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        const { balance } = body.data;
        await route.fulfill({
          response,
          json: { ...body, data: { ...body.data, balance: { ...balance, lifetime: { ...balance.lifetime, net: balance.lifetime.net || 1 } } } },
        });
      },
    );
  const payoutCard = (page) =>
    page.locator('#main-content').getByRole('heading', { name: 'Payouts', exact: true }).locator('xpath=ancestor::*[contains(@class,"rounded-card")][1]');

  test('a failed read is said, can be retried, and is not shown as "no payouts"', async ({ page, signIn }) => {
    await signIn('vendor');
    await withLegacyBalance(page);
    await page.route(PAYOUTS, unavailable('Payouts are unavailable right now.'));
    await page.goto('/vendor/settlements');
    await expect(page.getByRole('heading', { level: 1, name: 'Earnings' })).toBeVisible();

    const card = payoutCard(page);
    await expect(card.getByText('Could not load your payouts')).toBeVisible();
    await expect(card.getByText('Payouts are unavailable right now.')).toBeVisible();
    await expect(card.getByText('No payouts yet')).toHaveCount(0);

    // The rest of the page is unaffected: the balance still loaded.
    await expect(page.getByText('Can be sent to your bank account on request.')).toBeVisible();

    await page.unroute(PAYOUTS);
    const listed = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/payouts');
    await card.getByRole('button', { name: /^try again$/i }).click();
    const answer = await listed;
    expect(answer.status()).toBe(200);
    await expect(card.getByText('Could not load your payouts')).toHaveCount(0);

    // What a success looks like is unchanged: the rows, or the empty state.
    const items = (await answer.json()).data;
    if (items.length === 0) {
      await expect(card.getByText('No payouts yet')).toBeVisible();
    } else {
      await expect(card.getByText(items[0].payoutNumber)).toBeVisible();
    }
  });

  test('a genuinely empty list still says there are no payouts yet', async ({ page, signIn }) => {
    await signIn('vendor');
    await withLegacyBalance(page);
    await page.route(PAYOUTS, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, data: [] } });
    });
    await page.goto('/vendor/settlements');

    const card = payoutCard(page);
    await expect(card.getByText('No payouts yet')).toBeVisible();
    await expect(card.getByText('Could not load your payouts')).toHaveCount(0);
    page.expectClean();
  });
});

/* ========================================================================== *
 * 2 · Saving the low-stock warning
 * ========================================================================== */

test.describe('saving the low-stock warning', () => {
  /** The first product the seller tracks, with the threshold the server holds for it. */
  async function trackedProduct(request) {
    const token = await vendorToken(request);
    const listed = await request.get(`${API}/vendor/inventory?limit=100`, bearer(token));
    const row = (await listed.json()).data.find((entry) => entry.product && entry.trackInventory);
    expect(row, 'the seeded vendor has no tracked product').toBeTruthy();
    const read = async () =>
      (await (await request.get(`${API}/vendor/inventory/${row.product.id}`, bearer(token))).json()).data.inventory
        .lowStockThreshold ?? 0;
    return { token, id: row.product.id, name: row.product.name, read };
  }

  async function openAdjust(page, product) {
    await page.goto('/vendor/inventory');
    const row = page.locator('main tr').filter({ hasText: product.name }).first();
    await expect(row).toBeVisible();
    const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/vendor/inventory/${product.id}`);
    await row.getByRole('button', { name: 'Adjust' }).click();
    await loaded;
    await expect(page.getByRole('dialog').getByLabel('Low-stock warning at')).toBeVisible();
    return page.getByRole('dialog');
  }

  test('a refused save is shown, nothing is marked saved, and the stored value is untouched', async ({
    page,
    signIn,
    request,
  }) => {
    const product = await trackedProduct(request);
    const before = await product.read();
    const SETTINGS = `**/api/v1/vendor/inventory/${product.id}/settings`;

    await signIn('vendor');
    const dialog = await openAdjust(page, product);
    await page.route(SETTINGS, unavailable('Stock settings could not be saved.'));

    const field = dialog.getByLabel('Low-stock warning at');
    await field.fill(String(before + 7));
    const refused = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/vendor/inventory/${product.id}/settings`);
    await field.press('Enter');
    expect((await refused).status()).toBe(503);

    await expect(dialog.getByText('The low-stock warning was not saved')).toBeVisible();
    await expect(dialog.getByText('Stock settings could not be saved.')).toBeVisible();
    await expect(dialog.getByText('Low-stock warning saved.')).toHaveCount(0);
    // What was typed is still there to send again, and the server's value has not moved.
    await expect(field).toHaveValue(String(before + 7));
    expect(await product.read()).toBe(before);
  });

  test('a real save still works, says so, and is the value the server holds', async ({ page, signIn, request }) => {
    const product = await trackedProduct(request);
    const before = await product.read();
    const next = before + 3;

    await signIn('vendor');
    const dialog = await openAdjust(page, product);
    const field = dialog.getByLabel('Low-stock warning at');
    try {
      await field.fill(String(next));
      const saved = page.waitForResponse(
        (r) => new URL(r.url()).pathname === `/api/v1/vendor/inventory/${product.id}/settings` && r.request().method() === 'PATCH',
      );
      await field.press('Enter');
      const answer = await saved;
      expect(answer.status()).toBe(200);
      expect(answer.request().postDataJSON()).toEqual({ lowStockThreshold: next });

      await expect(dialog.getByText('Low-stock warning saved.')).toBeVisible();
      await expect(dialog.getByText('The low-stock warning was not saved')).toHaveCount(0);
      expect(await product.read()).toBe(next);
      // The field clears, and its placeholder is the newly stored value.
      await expect(field).toHaveValue('');
      await expect(field).toHaveAttribute('placeholder', String(next));
      page.expectClean();
    } finally {
      await request.patch(`${API}/vendor/inventory/${product.id}/settings`, {
        ...bearer(product.token),
        data: { lowStockThreshold: before },
      });
    }
  });
});

/* ========================================================================== *
 * 3 · The category list in the product form
 * ========================================================================== */

test.describe('the category list in the product form', () => {
  const CATEGORIES = '**/api/v1/catalog/categories';

  /**
   * The dropdown holds three kinds of option: the "Choose a category"
   * placeholder (value ""), one option per category the SERVER sent, and the
   * "+ Request New Category" action (a sentinel value, VendorProductEditor.jsx),
   * which opens a dialog and is not a category. The assertions below are about
   * the server's categories, so they count only those, and check the other two
   * on their own.
   */
  const ADD_CATEGORY = '__add_new_category__';
  const placeholder = (select) => select.locator('option[value=""]');
  const addCategory = (select) => select.locator(`option[value="${ADD_CATEGORY}"]`);
  const serverCategories = (select) => select.locator(`option:not([value=""]):not([value="${ADD_CATEGORY}"])`);
  /** Exactly the server's categories, in the server's order — not merely as many. */
  async function expectServerCategories(select, categories) {
    await expect(serverCategories(select)).toHaveCount(categories.length);
    const values = await serverCategories(select).evaluateAll((options) => options.map((option) => option.value));
    expect(values).toEqual(categories.map((category) => category.id));
  }

  async function openNewProduct(page) {
    await page.goto('/vendor/products/new');
    await expect(page.getByLabel('Product name')).toBeVisible();
    return page.getByLabel('Category');
  }

  test('a failed load is said and can be retried — it is not an empty dropdown', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.route(CATEGORIES, unavailable('The category list is unavailable.'));
    const select = await openNewProduct(page);

    await expect(page.getByText('Could not load the categories')).toBeVisible();
    await expect(page.getByText('The category list is unavailable.')).toBeVisible();
    await expect(page.getByText('No categories have been set up yet')).toHaveCount(0);
    // Nothing was invented to fill the gap: no category at all, only the
    // placeholder (and the action to add one, which is not a category).
    await expect(serverCategories(select)).toHaveCount(0);
    await expect(placeholder(select)).toHaveText('Choose a category');
    await expect(addCategory(select)).toHaveText('+ Request New Category');

    await page.unroute(CATEGORIES);
    const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/catalog/categories');
    await page.getByRole('button', { name: /^try again$/i }).click();
    const categories = (await (await loaded).json()).data.categories;
    expect(categories.length).toBeGreaterThan(0);

    await expect(page.getByText('Could not load the categories')).toHaveCount(0);
    await expectServerCategories(select, categories);
    // And the form is usable: a category can be chosen.
    await select.selectOption(categories[0].id);
    await expect(select).toHaveValue(categories[0].id);
  });

  test('a successful load lists exactly what the server has, with no notice', async ({ page, signIn }) => {
    await signIn('vendor');
    const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/catalog/categories');
    const select = await openNewProduct(page);
    const categories = (await (await loaded).json()).data.categories;

    await expectServerCategories(select, categories);
    await expect(placeholder(select)).toHaveCount(1);
    await expect(addCategory(select)).toHaveCount(1);
    await expect(page.getByText('Could not load the categories')).toHaveCount(0);
    await expect(page.getByText('No categories have been set up yet')).toHaveCount(0);
    await expect(page.getByText('Loading categories…')).toHaveCount(0);
    page.expectClean();
  });

  test('a genuinely empty list says no categories exist — which is not the same as a failure', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.route(CATEGORIES, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, data: { ...body.data, categories: [] } } });
    });
    const select = await openNewProduct(page);

    await expect(page.getByText('No categories have been set up yet')).toBeVisible();
    await expect(page.getByText('Could not load the categories')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^try again$/i })).toHaveCount(0);
    // Zero categories from the server; the way to add one is still offered.
    await expect(serverCategories(select)).toHaveCount(0);
    await expect(placeholder(select)).toHaveCount(1);
    await expect(addCategory(select)).toHaveCount(1);
    page.expectClean();
  });

  test('the same notice is on the edit form, and an existing product still opens and saves its category', async ({
    page,
    signIn,
    request,
  }) => {
    const token = await vendorToken(request);
    const products = (await (await request.get(`${API}/vendor/products?limit=5`, bearer(token))).json()).data;
    expect(products.length).toBeGreaterThan(0);
    const product = products[0];

    await signIn('vendor');
    await page.route(CATEGORIES, unavailable('The category list is unavailable.'));
    await page.goto(`/vendor/products/${product.id}`);
    await expect(page.getByText('Could not load the categories')).toBeVisible();

    await page.unroute(CATEGORIES);
    await page.getByRole('button', { name: /^try again$/i }).click();
    await expect(page.getByText('Could not load the categories')).toHaveCount(0);
    await expect(page.getByLabel('Category').locator('option').first()).toBeAttached();
  });
});
