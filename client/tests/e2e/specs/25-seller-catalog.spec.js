import { test, expect, ACCOUNTS, PASSWORD, API_URL, expectRendered, settled } from '../fixtures.mjs';

/**
 * The seller managing a catalogue that is already live.
 *
 * Two defects made this impossible, and neither was visible to the API suites:
 *
 *   1. The editor gated every field, both channel forms and the wholesale
 *      Enable button on `status ∈ {DRAFT, REJECTED}`. A seller whose products
 *      were published — which is every seller with a business — got a read-only
 *      page saying the product "cannot be edited right now", while the API
 *      accepted those very edits and returned the product to draft for
 *      re-review.
 *
 *   2. `Inventory.toSellerJSON()` stringified a POPULATED `product` ref, so the
 *      inventory list's `productId` was an inspect dump rather than an id. The
 *      stock modal put it in a URL, got a 404, and then dereferenced the absent
 *      response — taking the whole page down with an error boundary.
 *
 * Both are things only a browser shows you: one is a disabled attribute, the
 * other is a crash on the way to a form. Hence this file.
 *
 * Anything that changes a seeded product is put back before the test ends,
 * through the real endpoints — the suite shares one database, serially.
 */

const VENDOR_PRODUCTS = '/vendor/products';

/** A token for direct API setup and teardown. The UI still signs in normally. */
async function tokenFor(request, email) {
  const response = await request.post(`${API_URL}/api/v1/auth/login`, {
    data: { email, password: PASSWORD },
  });
  expect(response.ok(), `could not sign in ${email} for test setup`).toBe(true);
  return (await response.json()).data.accessToken;
}

const auth = (token) => ({ Authorization: `Bearer ${token}` });

/** The seller's own published listings. `limit` is capped at 60 by the API. */
async function publishedProducts(request, token) {
  const response = await request.get(
    `${API_URL}/api/v1/vendor/products?limit=60&status=PUBLISHED`,
    { headers: auth(token) },
  );
  expect(response.ok(), `vendor product list failed: HTTP ${response.status()}`).toBe(true);
  return (await response.json()).data;
}

/** Put a product the test demoted back into the catalogue, the way a seller would. */
async function republish(request, vendorToken, adminToken, productId) {
  const submitted = await request.post(
    `${API_URL}/api/v1/vendor/products/${productId}/submit`,
    { headers: auth(vendorToken) },
  );
  expect(submitted.ok(), 'could not resubmit the product for review').toBe(true);

  const reviewed = await request.post(`${API_URL}/api/v1/admin/products/${productId}/review`, {
    headers: auth(adminToken),
    data: { decision: 'APPROVED', reviewNote: 'Restored by the e2e suite' },
  });
  expect(reviewed.ok(), 'could not re-approve the product').toBe(true);
}

/* -------------------------------------------------------------------------- *
 * The product editor
 * -------------------------------------------------------------------------- */

test.describe('a seller editing a product that is already published', () => {
  test('gets a form they can actually type in', async ({ page, request, signIn }) => {
    const token = await tokenFor(request, ACCOUNTS.vendor);
    const live = (await publishedProducts(request, token))[0];
    expect(live, 'the seed should leave this vendor at least one published product').toBeTruthy();

    await signIn('vendor');
    await page.goto(`${VENDOR_PRODUCTS}/${live.id}`);
    await settled(page);
    await expectRendered(page);

    // THE REGRESSION: every one of these was disabled.
    await expect(page.getByLabel('Name', { exact: true })).toBeEnabled();
    await expect(page.getByLabel(/short description/i)).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Save details' })).toBeVisible();

    // And the page no longer tells the seller a falsehood about why.
    await expect(page.getByText(/cannot be edited right now/i)).toHaveCount(0);

    // What it says instead is true, and is the thing they need to know.
    await expect(page.getByText(/returns it to draft for re-review/i)).toBeVisible();

    page.expectClean();
  });

  test('offers the wholesale Enable control for a seller approved for both channels', async ({
    page,
    request,
    signIn,
  }) => {
    const token = await tokenFor(request, ACCOUNTS.vendor);
    const retailOnly = (await publishedProducts(request, token)).find(
      (p) => !p.channels.includes('B2B'),
    );
    expect(retailOnly, 'expected a published retail-only product in the seed').toBeTruthy();

    await signIn('vendor');
    await page.goto(`${VENDOR_PRODUCTS}/${retailOnly.id}`);
    await settled(page);

    // Retail is configured and wholesale is not, so each badge appears once:
    // the "Not enabled" on the page is this product's wholesale panel.
    await expect(page.getByText('Wholesale (B2B)')).toBeVisible();
    await expect(page.getByText('Not enabled')).toBeVisible();

    // THE REGRESSION: the badge said "Not enabled" and nothing could change it.
    // The retail panel is already open, so "Enable" is the wholesale one.
    const enable = page.getByRole('button', { name: 'Enable', exact: true });
    await expect(enable).toBeVisible();

    await enable.click();
    await expect(page.getByLabel(/wholesale price/i)).toBeEnabled();
    await expect(page.getByLabel('MOQ', { exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: /Save B2B/ })).toBeVisible();

    page.expectClean();
  });

  test('saves an edit, and the product goes back for re-review', async ({
    page,
    request,
    signIn,
  }) => {
    const vendorToken = await tokenFor(request, ACCOUNTS.vendor);
    const adminToken = await tokenFor(request, ACCOUNTS.admin);
    const live = (await publishedProducts(request, vendorToken))[0];

    await signIn('vendor');
    await page.goto(`${VENDOR_PRODUCTS}/${live.id}`);
    await settled(page);

    const edited = `Edited by the e2e suite ${Date.now()}`;
    await page.getByLabel(/short description/i).fill(edited);
    await page.getByRole('button', { name: 'Save details' }).click();

    await expect(page.getByText('Saved.')).toBeVisible();

    // The demotion is the designed outcome, and the seller is shown it.
    await expect(page.getByText('DRAFT', { exact: true })).toBeVisible();

    // It really persisted, not just in the form state.
    await page.reload();
    await settled(page);
    await expect(page.getByLabel(/short description/i)).toHaveValue(edited);

    await republish(request, vendorToken, adminToken, live.id);
    page.expectClean();
  });
});

/* -------------------------------------------------------------------------- *
 * The stock modal
 * -------------------------------------------------------------------------- */

test.describe('a seller updating stock', () => {
  test('opens the adjust panel instead of crashing the page', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.goto('/vendor/inventory');
    await settled(page);
    await expectRendered(page);

    await page.getByRole('button', { name: 'Adjust' }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // THE REGRESSION: the request went to a URL built from an inspect dump, the
    // 404 left `data` undefined, and `data.inventory` threw before any of this
    // rendered.
    // `exact` matters: a loose match also finds "not available to new buyers"
    // in the live-holds notice, which is there only when an order is holding
    // stock — so a loose locator passes or fails depending on what ran before.
    await expect(dialog.getByText('On hand', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Change by')).toBeVisible();

    page.expectClean();
  });

  test('completes a quantity change and shows the new figure', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.goto('/vendor/inventory');
    await settled(page);

    const firstRow = page.locator('tbody tr').first();
    const onHandBefore = Number((await firstRow.locator('td').nth(1).innerText()).trim());
    expect(Number.isFinite(onHandBefore)).toBe(true);

    await firstRow.getByRole('button', { name: 'Adjust' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByLabel('Change by').fill('5');
    await dialog.getByLabel('Reason').fill('e2e stock count');
    await dialog.getByRole('button', { name: 'Save stock' }).click();

    // The panel closes on success and the table carries the new number.
    await expect(dialog).toBeHidden();
    await expect(page.locator('tbody tr').first().locator('td').nth(1)).toHaveText(
      String(onHandBefore + 5),
    );

    // Put the seeded quantity back.
    await page.locator('tbody tr').first().getByRole('button', { name: 'Adjust' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByLabel('Change by').fill('-5');
    await page.getByRole('dialog').getByRole('button', { name: 'Save stock' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.locator('tbody tr').first().locator('td').nth(1)).toHaveText(
      String(onHandBefore),
    );

    page.expectClean();
  });

  test('explains a failed stock read rather than taking the page down', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await page.goto('/vendor/inventory');
    await settled(page);

    // Whatever the reason a stock record fails to load, the seller gets a
    // sentence and a retry — never the router's error boundary.
    await page.route('**/api/v1/vendor/inventory/*', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, message: 'Inventory is unavailable' }),
          })
        : route.continue(),
    );

    await page.getByRole('button', { name: 'Adjust' }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/could not load this product’s stock/i)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible();

    // The page itself is still standing.
    await expectRendered(page);
    expect(page.consoleErrors.filter((line) => /uncaught:/.test(line))).toEqual([]);
  });
});
