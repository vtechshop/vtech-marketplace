import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { readyVendorStore } from '../storeReady.mjs';

/**
 * ==========================================================================
 *  ADMINISTRATORS AND STORES (SaaS S5)
 * ==========================================================================
 *
 * Against the real API of the e2e stack (FEATURE_PREVIEW lets `stores` be
 * switched on here; production ignores it):
 *
 *   the console offers "Stores" only while the switch is on
 *   an administrator suspends a live store with a reason: shoppers get "not
 *     found", the seller sees the reason and cannot reopen it; lifting the
 *     suspension brings it back paused, and the seller reopens it
 *   a seller asks for a new address; the administrator sees the request
 *     waiting and approves it; the old address leads to the new one
 *
 * Every test puts the switch back OFF and the store back as it found it
 * (paused, so the next run starts from a known state).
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

/** The vendor's store, open to shoppers (by the API: the screens are spec 86's). */
async function openVendorStore(request) {
  const vendor = await token(request, 'vendor');
  const store = (await (await request.get(`${API}/vendor/store`, { headers: bearer(vendor) })).json()).data.store;
  if (store.status !== 'PUBLISHED') {
    // S6a. A store opens only when ready (logo, contact email, a product on sale).
    await readyVendorStore(request, vendor);
    const response = await request.post(`${API}/vendor/store/publish`, { headers: bearer(vendor), data: {} });
    expect(response.ok(), await response.text()).toBe(true);
  }
  return { vendor, store };
}

/** Sign in a second window (a fresh context), as the `signIn` fixture does. */
async function signInWindow(windowPage, role) {
  await windowPage.goto('/login');
  const emailField = windowPage.getByLabel(/email/i);
  await expect(emailField).toBeVisible({ timeout: 30_000 });
  await emailField.fill(ACCOUNTS[role]);
  await windowPage.locator('input[name="password"]').fill(PASSWORD);
  await windowPage.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(windowPage).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.afterEach(async ({ request }) => {
  const vendor = await token(request, 'vendor');
  const mine = await request.get(`${API}/vendor/store`, { headers: bearer(vendor) });
  if (mine.ok()) {
    const store = (await mine.json()).data.store;
    if (store.status === 'SUSPENDED') {
      const admin = await token(request, 'admin');
      await request.post(`${API}/admin/stores/${store.id}/unsuspend`, {
        headers: bearer(admin),
        data: { reason: 'End of the e2e test' },
      });
    }
    if (store.slugRequest) await request.delete(`${API}/vendor/store/slug-request`, { headers: bearer(vendor) });
  }
  await setStores(request, false);
});

test('the console offers Stores only while the stores switch is on', async ({ page, request, signIn }) => {
  await signIn('admin');
  await page.goto('/admin/dashboard');
  await settled(page);
  await expect(page.getByRole('link', { name: 'Stores', exact: true })).toHaveCount(0);

  await setStores(request, true);
  await page.reload();
  await settled(page);
  await page.getByRole('link', { name: 'Stores', exact: true }).first().click();
  await expect(page).toHaveURL(/\/admin\/stores$/);
  await expect(page.getByTestId('admin-stores-list')).toBeVisible();
  page.expectClean();
});

test('an administrator suspends a store and lifts it; the seller reopens it', async ({
  page,
  request,
  browser,
  baseURL,
  signIn,
}) => {
  await setStores(request, true);
  const { store } = await openVendorStore(request);

  await signIn('admin');
  await page.goto('/admin/stores');
  await settled(page);
  await page.getByTestId('admin-stores-search').fill(store.slug);
  await page.getByTestId('admin-stores-search').press('Enter');
  await page.getByTestId('admin-stores-row').filter({ hasText: store.name }).first().click();
  await expect(page).toHaveURL(new RegExp(`/admin/stores/${store.id}$`));
  await expect(page.getByTestId('admin-store-status')).toHaveText('Open');

  // A reason is required before the button works.
  await page.getByTestId('admin-store-suspend').click();
  await expect(page.getByTestId('admin-store-confirm')).toBeDisabled();
  await page.getByTestId('admin-store-reason').fill('Checking the seller’s documents');
  await page.getByTestId('admin-store-confirm').click();
  await expect(page.getByTestId('admin-store-saved')).toBeVisible();
  await expect(page.getByTestId('admin-store-status')).toHaveText('Suspended');
  await expect(page.getByTestId('admin-store-suspension')).toContainText('Checking the seller’s documents');

  const shopperContext = await browser.newContext({ baseURL });
  const shopper = await shopperContext.newPage();
  try {
    await shopper.goto(store.path);
    await expect(shopper.getByTestId('store-not-found')).toBeVisible();
  } finally {
    await shopperContext.close();
  }

  // The seller sees why, and cannot reopen it.
  const sellerContext = await browser.newContext({ baseURL });
  const seller = await sellerContext.newPage();
  try {
    await signInWindow(seller, 'vendor');
    await seller.goto('/vendor/store');
    await expect(seller.getByTestId('store-visibility-status')).toHaveText('Suspended');
    await expect(seller.getByTestId('store-suspension')).toContainText('Checking the seller’s documents');
    await expect(seller.getByTestId('store-publish')).toHaveCount(0);

    // Lifted: back paused; the seller reopens it.
    await page.getByTestId('admin-store-unsuspend').click();
    await page.getByTestId('admin-store-reason').fill('Documents checked');
    await page.getByTestId('admin-store-confirm').click();
    await expect(page.getByTestId('admin-store-status')).toHaveText('Paused');

    await seller.reload();
    await expect(seller.getByTestId('store-visibility-status')).toHaveText('Paused');
    await expect(seller.getByTestId('store-suspension')).toHaveCount(0);
    await expect(seller.getByTestId('store-publish')).toHaveText('Reopen store');
  } finally {
    await sellerContext.close();
  }

  page.expectClean();
});

test('a seller asks for a new address; the administrator approves; the old address still works', async ({
  page,
  request,
  browser,
  baseURL,
  signIn,
}) => {
  await setStores(request, true);
  const { vendor, store } = await openVendorStore(request);
  const wanted = `${store.slug.slice(0, 28).replace(/-+$/, '')}-e2e${Date.now().toString(36).slice(-4)}`;

  // The seller asks (on the settings screen).
  await signIn('vendor');
  await page.goto('/vendor/store');
  await settled(page);
  await page.getByTestId('store-slug-request-input').fill(wanted);
  await expect(page.getByTestId('store-slug-request-check')).toHaveText('Available');
  await page.getByTestId('store-slug-request-note').fill('Shorter name');
  await page.getByTestId('store-slug-request-submit').click();
  await expect(page.getByTestId('store-slug-request-slug')).toHaveText(`/store/${wanted}`);

  // The administrator decides, in another window.
  const adminContext = await browser.newContext({ baseURL });
  const admin = await adminContext.newPage();
  try {
    await signInWindow(admin, 'admin');
    await admin.goto('/admin/stores?view=requests');
    await expect(admin.getByTestId('admin-stores-pending')).toHaveText('1');
    await admin.getByTestId('admin-stores-row').first().click();
    await expect(admin.getByTestId('admin-store-request-slug')).toHaveText(`/store/${wanted}`);
    await admin.getByTestId('admin-store-approve').click();
    await admin.getByTestId('admin-store-confirm').click();
    await expect(admin.getByTestId('admin-store-saved')).toContainText(`/store/${wanted}`);
    await expect(admin.getByTestId('admin-store-history')).toContainText(store.path);
  } finally {
    await adminContext.close();
  }

  await page.reload();
  await expect(page.getByTestId('store-path')).toHaveText(`/store/${wanted}`);
  await expect(page.getByTestId('store-slug-request')).toHaveCount(0);

  // The old address leads to the new one.
  await page.goto(store.path);
  await expect(page).toHaveURL(new RegExp(`/store/${wanted}$`));
  await expect(page.getByTestId('store-public-name')).toHaveText(store.name);

  // Put the address back, so the next run starts from the same place.
  const back = await request.post(`${API}/vendor/store/slug-request`, {
    headers: bearer(vendor),
    data: { slug: store.slug },
  });
  expect(back.ok(), await back.text()).toBe(true);
  const adminToken = await token(request, 'admin');
  const restored = await request.post(`${API}/admin/stores/${store.id}/slug-request/decision`, {
    headers: bearer(adminToken),
    data: { decision: 'APPROVED' },
  });
  expect(restored.ok(), await restored.text()).toBe(true);

  page.expectClean();
});
