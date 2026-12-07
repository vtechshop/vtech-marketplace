import { test, expect, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ADMIN CATEGORIES — building the tree sellers file products in
 * ==========================================================================
 *
 * The category endpoints existed with no screen in front of them. This covers
 * the screen, against the real API: list, add, edit, switch off and on — the
 * operations the server has, and no others. There is no delete, because the
 * server has none.
 *
 * Categories made here are named for this run and switched off at the end, so
 * the storefront and the seller's product form are left as they were found.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

/** Every category as the admin endpoint lists it — inactive ones included. */
async function serverCategories(request) {
  const response = await request.get(`${API}/admin/categories`, bearer(await tokenFor(request, 'admin')));
  expect(response.status()).toBe(200);
  return (await response.json()).data.categories;
}

const unique = (label) => `E2E ${label} ${Date.now()}${Math.floor(Math.random() * 1000)}`;

const list = (page) => page.getByRole('list', { name: 'Categories' });
const rowFor = (page, name) => list(page).getByRole('listitem').filter({ hasText: name });
const form = (page) => page.getByRole('form', { name: 'Category' });

async function openCategories(page) {
  const listed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/admin/categories' && r.request().method() === 'GET',
  );
  await page.goto('/admin/categories');
  await listed;
  await expect(page.getByRole('heading', { level: 1, name: 'Categories' })).toBeVisible();
}

test.describe('who may open the category screen', () => {
  test('an administrator finds it in the console, listing every category the server has', async ({
    page,
    signIn,
    request,
  }) => {
    await signIn('admin');
    await page.goto('/admin/dashboard');
    // The console's own link: the storefront header has a "Categories" link too (the shopper's
    // All Categories page), and it comes first on the page.
    await page
      .getByRole('navigation', { name: 'Console sections' })
      .getByRole('link', { name: 'Categories', exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/categories$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Categories' })).toBeVisible();

    const onServer = await serverCategories(request);
    expect(onServer.length).toBeGreaterThan(0);
    await expect(list(page).getByRole('listitem')).toHaveCount(onServer.length);
    for (const category of onServer.slice(0, 5)) {
      await expect(rowFor(page, category.name).first()).toBeVisible();
    }
    // No delete anywhere: the server has none.
    await expect(page.getByRole('button', { name: /delete|remove/i })).toHaveCount(0);
    page.expectClean();
  });

  for (const role of ['customer', 'vendor']) {
    test(`${role} cannot open it, and the server refuses the same`, async ({ page, signIn, request }) => {
      await signIn(role);
      await page.goto('/admin/categories');
      await expect(page).toHaveURL(/\/forbidden$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Categories' })).toHaveCount(0);

      const token = await tokenFor(request, role);
      expect((await request.get(`${API}/admin/categories`, bearer(token))).status()).toBe(403);
      const created = await request.post(`${API}/admin/categories`, { ...bearer(token), data: { name: 'Not allowed' } });
      expect(created.status()).toBe(403);
    });
  }

  test('a failed read says so and can be retried — it is not shown as an empty tree', async ({ page, signIn }) => {
    await signIn('admin');
    await page.route('**/api/v1/admin/categories', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ success: false, message: 'Categories are unavailable.' }),
          })
        : route.continue(),
    );
    await page.goto('/admin/categories');

    await expect(page.getByText('Could not load the categories')).toBeVisible();
    await expect(page.getByText('Categories are unavailable.')).toBeVisible();
    await expect(page.getByText('No categories yet')).toHaveCount(0);

    await page.unroute('**/api/v1/admin/categories');
    await page.getByRole('button', { name: /^try again$/i }).click();
    await expect(page.getByText('Could not load the categories')).toHaveCount(0);
    await expect(list(page).getByRole('listitem').first()).toBeVisible();
  });
});

test.describe('curating the tree', () => {
  test('add, edit, switch off and switch on — each as the server records it, and the seller sees the result', async ({
    page,
    signIn,
    browser,
    request,
  }) => {
    test.setTimeout(150_000);
    const name = unique('Fasteners');
    const renamed = `${name} and fixings`;
    const childName = unique('Anchor bolts');

    await signIn('admin');
    await openCategories(page);

    /* --- a slip is caught here; a refusal is the server's ------------------ */
    await expect(form(page).getByRole('button', { name: 'Add category' })).toBeDisabled();
    await form(page).getByLabel('Name').fill(name);
    await form(page).getByLabel(/default tax rate/i).fill('140');
    await form(page).getByRole('button', { name: 'Add category' }).click();
    await expect(form(page).getByText('Tax rate must be between 0 and 100')).toBeVisible();
    expect((await serverCategories(request)).some((category) => category.name === name)).toBe(false);

    /* --- add ---------------------------------------------------------------- */
    await form(page).getByLabel(/default tax rate/i).fill('18');
    await form(page).getByLabel('Description').fill('Nuts, bolts and screws');
    const [created] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/categories' && r.request().method() === 'POST'),
      form(page).getByRole('button', { name: 'Add category' }).click(),
    ]);
    expect(created.status()).toBe(201);
    // 18% typed, 1800 basis points sent.
    expect(created.request().postDataJSON()).toMatchObject({ name, defaultTaxRateBasisPoints: 1800 });
    const categoryId = (await created.json()).data.category.id;

    await expect(page.getByText(`“${name}” was added.`)).toBeVisible();
    await expect(rowFor(page, name)).toContainText('Active');
    await expect(rowFor(page, name)).toContainText('Tax 18%');
    await expect(rowFor(page, name)).toContainText('Nuts, bolts and screws');
    await expect(form(page).getByLabel('Name')).toHaveValue('');

    let onServer = (await serverCategories(request)).find((category) => category.id === categoryId);
    expect(onServer).toMatchObject({ name, isActive: true, defaultTaxRateBasisPoints: 1800, parentId: null });

    /* --- a child, under the one just made ----------------------------------- */
    await form(page).getByLabel('Name').fill(childName);
    await form(page).getByLabel('Parent category').selectOption(categoryId);
    const [child] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/categories' && r.request().method() === 'POST'),
      form(page).getByRole('button', { name: 'Add category' }).click(),
    ]);
    expect(child.status()).toBe(201);
    const childId = (await child.json()).data.category.id;
    expect((await child.json()).data.category).toMatchObject({ parentId: categoryId, depth: 1 });
    await expect(rowFor(page, childName)).toBeVisible();

    /* --- edit ---------------------------------------------------------------- */
    await rowFor(page, name).first().getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('heading', { level: 2, name: `Edit “${name}”` })).toBeVisible();
    await expect(form(page).getByLabel('Name')).toHaveValue(name);
    await expect(form(page).getByLabel(/default tax rate/i)).toHaveValue('18');
    // A category is not offered as its own parent, nor is anything inside it.
    const parentOptions = await form(page).getByLabel('Parent category').locator('option').evaluateAll((options) =>
      options.map((option) => option.value),
    );
    expect(parentOptions).not.toContain(categoryId);
    expect(parentOptions).not.toContain(childId);

    await form(page).getByLabel('Name').fill(renamed);
    await form(page).getByLabel(/default tax rate/i).fill('12');
    const [updated] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/categories/${categoryId}` && r.request().method() === 'PATCH'),
      form(page).getByRole('button', { name: 'Save changes' }).click(),
    ]);
    expect(updated.status()).toBe(200);
    await expect(page.getByText(`“${renamed}” was updated.`)).toBeVisible();
    await expect(rowFor(page, renamed).first()).toContainText('Tax 12%');
    onServer = (await serverCategories(request)).find((category) => category.id === categoryId);
    expect(onServer).toMatchObject({ name: renamed, defaultTaxRateBasisPoints: 1200, isActive: true });

    /* --- the seller's product form offers it -------------------------------- */
    const sellerContext = await browser.newContext();
    const sellerPage = await sellerContext.newPage();
    try {
      await sellerPage.goto('/login');
      await sellerPage.getByLabel(/email/i).fill(ACCOUNTS.vendor);
      await sellerPage.locator('input[name="password"]').fill(PASSWORD);
      await sellerPage.locator('form').getByRole('button', { name: /sign in/i }).click();
      await expect(sellerPage).not.toHaveURL(/\/login/, { timeout: 20_000 });

      const offered = async () => {
        const loaded = sellerPage.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/catalog/categories');
        await sellerPage.goto('/vendor/products/new');
        await loaded;
        const select = sellerPage.getByLabel('Category');
        await expect(select).toBeVisible();
        return select.locator('option').evaluateAll((options) => options.map((option) => option.value));
      };
      expect(await offered()).toContain(categoryId);

      /* --- switch off: gone from the seller's form, kept in the admin list --- */
      const [off] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/categories/${categoryId}` && r.request().method() === 'PATCH'),
        rowFor(page, renamed).first().getByRole('button', { name: 'Switch off' }).click(),
      ]);
      expect(off.status()).toBe(200);
      expect(off.request().postDataJSON()).toEqual({ isActive: false });
      await expect(rowFor(page, renamed).first()).toContainText('Switched off');
      expect((await serverCategories(request)).find((category) => category.id === categoryId).isActive).toBe(false);
      expect(await offered()).not.toContain(categoryId);

      /* --- and back on ----------------------------------------------------- */
      await rowFor(page, renamed).first().getByRole('button', { name: 'Switch on' }).click();
      await expect(rowFor(page, renamed).first()).toContainText('Active');
      expect((await serverCategories(request)).find((category) => category.id === categoryId).isActive).toBe(true);
      expect(await offered()).toContain(categoryId);
    } finally {
      await sellerContext.close();
    }

    /* --- a refused write is shown, and changes nothing ---------------------- */
    await rowFor(page, renamed).first().getByRole('button', { name: 'Edit' }).click();
    await form(page).getByLabel('Name').fill('x'.repeat(130));
    const [refused] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/categories/${categoryId}` && r.request().method() === 'PATCH'),
      form(page).getByRole('button', { name: 'Save changes' }).click(),
    ]);
    expect(refused.status()).toBeGreaterThanOrEqual(400);
    await expect(form(page).getByRole('alert').first()).toBeVisible();
    await expect(page.getByText(/was updated\./)).toHaveCount(0);
    expect((await serverCategories(request)).find((category) => category.id === categoryId).name).toBe(renamed);
    await form(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Add a category' })).toBeVisible();

    // Left switched off, so the storefront and the seller's form are as they were.
    const admin = bearer(await tokenFor(request, 'admin'));
    for (const id of [childId, categoryId]) {
      const tidied = await request.patch(`${API}/admin/categories/${id}`, { ...admin, data: { isActive: false } });
      expect(tidied.status()).toBe(200);
    }
  });
});

/* ========================================================================== *
 * A seller's new category waits for an administrator
 * ========================================================================== */

test.describe('a seller asks for a category; an administrator approves or rejects it', () => {
  test('the request is offered nowhere until approved; a name the tree has is refused; a rejection needs a reason', async ({
    page,
    signIn,
    browser,
    request,
  }) => {
    test.setTimeout(150_000);
    const wanted = unique('Drip Kits');
    const unwanted = unique('Misc Odds');
    const admin = bearer(await tokenFor(request, 'admin'));
    const vendor = bearer(await tokenFor(request, 'vendor'));

    /* --- the seller asks, from the product form ---------------------------- */
    const sellerContext = await browser.newContext();
    const sellerPage = await sellerContext.newPage();
    let wantedId;
    try {
      await sellerPage.goto('/login');
      await sellerPage.getByLabel(/email/i).fill(ACCOUNTS.vendor);
      await sellerPage.locator('input[name="password"]').fill(PASSWORD);
      await sellerPage.locator('form').getByRole('button', { name: /sign in/i }).click();
      await expect(sellerPage).not.toHaveURL(/\/login/, { timeout: 20_000 });

      await sellerPage.goto('/vendor/products/new');
      await sellerPage.getByLabel('Category').selectOption('__add_new_category__');
      const dialog = sellerPage.getByRole('dialog', { name: 'Request a New Category' });
      await dialog.getByLabel('Category Name').fill(wanted);
      const [sent] = await Promise.all([
        sellerPage.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/categories' && r.request().method() === 'POST'),
        dialog.getByRole('button', { name: 'Send for Approval' }).click(),
      ]);
      expect(sent.status()).toBe(201);
      wantedId = (await sent.json()).data.category.id;
      await expect(dialog.getByTestId('add-category-sent')).toContainText(`“${wanted}” will appear in the category list once an administrator approves it`);
      await dialog.getByRole('button', { name: 'Done' }).click();

      // Not in the form's list, and nothing was chosen for the seller.
      const options = await sellerPage.getByLabel('Category').locator('option').evaluateAll((all) => all.map((o) => o.value));
      expect(options).not.toContain(wantedId);
      await expect(sellerPage.getByLabel('Category')).toHaveValue('');

      // The same name again, spelt differently, is refused in the server's words.
      await sellerPage.getByLabel('Category').selectOption('__add_new_category__');
      await dialog.getByLabel('Category Name').fill(wanted.toLowerCase().replace('Kits', 'kit'));
      await dialog.getByRole('button', { name: 'Send for Approval' }).click();
      await expect(dialog.getByText(/has already been requested and is waiting for approval/)).toBeVisible();
      await expect(dialog.getByTestId('add-category-waiting')).toContainText(wanted);
    } finally {
      await sellerContext.close();
    }

    const second = await request.post(`${API}/vendor/categories`, { ...vendor, data: { name: unwanted } });
    expect(second.status()).toBe(201);
    const unwantedId = (await second.json()).data.category.id;

    // Nowhere on the storefront.
    const storefront = await (await request.get(`${API}/catalog/categories`)).json();
    expect(storefront.data.categories.map((c) => c.id)).not.toContain(wantedId);

    /* --- the administrator answers ---------------------------------------- */
    await signIn('admin');
    await openCategories(page);
    const requests = page.getByTestId('category-requests');
    await expect(requests).toContainText(wanted);
    await expect(requests).toContainText(unwanted);
    await expect(rowFor(page, wanted)).toContainText('Waiting for approval');
    await expect(rowFor(page, wanted).getByRole('button', { name: 'Switch on' })).toHaveCount(0);

    // Reject: a reason is needed, and is what the seller is told.
    const unwantedRow = requests.getByRole('listitem').filter({ hasText: unwanted });
    await unwantedRow.getByRole('button', { name: 'Reject' }).click();
    await expect(unwantedRow.getByRole('button', { name: 'Reject request' })).toBeDisabled();
    await unwantedRow.getByLabel('Reason (sent to the seller)').fill('Please use General Goods instead.');
    const [rejected] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/categories/${unwantedId}/reject`),
      unwantedRow.getByRole('button', { name: 'Reject request' }).click(),
    ]);
    expect(rejected.status()).toBe(200);
    await expect(page.getByText(`“${unwanted}” was rejected. The seller has been told why.`)).toBeVisible();

    // Approve.
    const wantedRow = requests.getByRole('listitem').filter({ hasText: wanted });
    const [approved] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/categories/${wantedId}/approve`),
      wantedRow.getByRole('button', { name: 'Approve' }).click(),
    ]);
    expect(approved.status()).toBe(200);
    await expect(page.getByText(`“${wanted}” was approved. The seller has been told.`)).toBeVisible();
    await expect(rowFor(page, wanted)).toContainText('Active');

    const after = await serverCategories(request);
    expect(after.find((c) => c.id === wantedId)).toMatchObject({ isActive: true, approvalStatus: 'APPROVED' });
    expect(after.find((c) => c.id === unwantedId)).toBeUndefined();

    // The seller was told both answers.
    const inbox = await (await request.get(`${API}/vendor/notifications?limit=50`, vendor)).json();
    const bodies = JSON.stringify(inbox.data);
    expect(bodies).toContain(`${wanted} is now a category`);
    expect(bodies).toContain('Please use General Goods instead.');

    // Left switched off, so the storefront and the seller's form are as they were.
    const tidied = await request.patch(`${API}/admin/categories/${wantedId}`, { ...admin, data: { isActive: false } });
    expect(tidied.status()).toBe(200);
    page.expectClean();
  });
});
