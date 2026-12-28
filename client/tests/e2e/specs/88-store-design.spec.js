import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { readyVendorStore } from '../storeReady.mjs';

/**
 * ==========================================================================
 *  STORE DESIGN (SaaS S6a): themes, draft, publish, versions
 * ==========================================================================
 *
 * Against the real API of the e2e stack, where FEATURE_PREVIEW lets the
 * `stores` and `storeBuilder` switches be turned on (stack.mjs; production
 * ignores it):
 *
 *   while `storeBuilder` is off, Store settings offers no design, and the
 *     design page says it is not switched on
 *   once it is on: the seller picks a theme, sees colours that would be hard
 *     to read named (and cannot save them), saves a readable draft, publishes
 *     it; a signed-out shopper's store page is drawn in that theme
 *   a saved draft is not shown to shoppers until published; an older version
 *     copied into the draft and published becomes the live one
 *
 * Every test puts the switches back OFF.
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

/** The vendor's store, open to shoppers (the opening screens are spec 86's). */
async function openVendorStore(request) {
  const vendor = await token(request, 'vendor');
  const store = await readyVendorStore(request, vendor);
  if (store.status !== 'PUBLISHED') {
    const response = await request.post(`${API}/vendor/store/publish`, { headers: bearer(vendor), data: {} });
    expect(response.ok(), await response.text()).toBe(true);
  }
  return store;
}

/** The brand colour a store page is drawn with, as its wrapper sets it. */
const brandOf = (locator) =>
  locator.evaluate((element) => getComputedStyle(element).getPropertyValue('--color-brand-600').trim());

test.afterEach(async ({ request }) => {
  await setSwitch(request, 'storeBuilder', false);
  await setSwitch(request, 'stores', false);
});

test('while the builder is off, there is no design to edit', async ({ page, request, signIn }) => {
  await setSwitch(request, 'stores', true);
  await signIn('vendor');
  await page.goto('/vendor/store');
  await settled(page);
  await expect(page.getByTestId('store-visibility')).toBeVisible();
  await expect(page.getByTestId('store-design-card')).toHaveCount(0);

  await page.goto('/vendor/store/design');
  await settled(page);
  await expect(page.getByTestId('design-disabled')).toBeVisible();
  await expect(page.getByTestId('design-editor')).toHaveCount(0);

  expect(page.consoleErrors).toEqual([]);
  expect(
    page.networkFailures.filter((line) => !/^GET \S+\/api\/v1\/vendor\/store\/design — HTTP 403$/.test(line)),
  ).toEqual([]);
});

test('a seller designs, publishes, and rolls back; shoppers see only what is published', async ({
  page,
  request,
  browser,
  baseURL,
  signIn,
}) => {
  await setSwitch(request, 'stores', true);
  await setSwitch(request, 'storeBuilder', true);
  const store = await openVendorStore(request);

  await signIn('vendor');
  await page.goto('/vendor/store');
  await settled(page);
  await page.getByTestId('store-design-link').click();
  await expect(page).toHaveURL(/\/vendor\/store\/design$/);
  await settled(page);
  await expect(page.getByTestId('design-editor')).toBeVisible();

  // A theme: the preview follows at once (the server's colours, nothing saved).
  await page.getByTestId('design-preset-bold').click();
  await expect(page.getByTestId('design-preset-bold')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('design-preview-theme')).toHaveAttribute('data-store-theme', 'bold');

  // A brand colour too light for white text is named, and cannot be saved.
  await page.getByTestId('design-brand').fill('#9be7e2');
  await expect(page.getByTestId('design-contrast-brandText')).toHaveAttribute('data-ok', 'false');
  await expect(page.getByTestId('design-problems')).toBeVisible();
  await expect(page.getByTestId('design-save')).toBeDisabled();

  // A readable one saves, as a draft.
  await page.getByTestId('design-brand').fill('#4c1d95');
  await expect(page.getByTestId('design-contrast-brandText')).toHaveAttribute('data-ok', 'true');
  await expect(page.getByTestId('design-problems')).toHaveCount(0);
  expect(await brandOf(page.getByTestId('design-preview-theme'))).toBe('#4c1d95');
  await page.getByTestId('design-save').click();
  await expect(page.getByTestId('design-notice')).toContainText('Draft saved');

  // Not published yet: a shopper still sees the marketplace look.
  const shopperContext = await browser.newContext({ baseURL });
  const shopper = await shopperContext.newPage();
  try {
    await shopper.goto(`/store/${store.slug}`);
    await expect(shopper.getByTestId('store-public-name')).toBeVisible();
    await expect(shopper.getByTestId('store-theme')).not.toHaveAttribute('data-store-theme', /.+/);

    // Publish, confirmed first.
    await page.getByTestId('design-publish').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByTestId('design-state')).toHaveText('Published · version 1');
    await expect(page.getByTestId('design-revision')).toHaveCount(1);
    await expect(page.getByTestId('design-revision-live')).toBeVisible();

    await shopper.reload();
    await expect(shopper.getByTestId('store-theme')).toHaveAttribute('data-store-theme', 'bold');
    expect(await brandOf(shopper.getByTestId('store-theme'))).toBe('#4c1d95');

    // A second version: fresh, back to the theme's own colours.
    await page.getByTestId('design-preset-fresh').click();
    await page.getByTestId('design-brand-reset').click();
    await expect(page.getByTestId('design-brand')).toHaveValue('');
    await page.getByTestId('design-save').click();
    await expect(page.getByTestId('design-state')).toHaveText('Unpublished changes');
    await page.getByTestId('design-publish').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByTestId('design-state')).toHaveText('Published · version 2');
    await shopper.reload();
    await expect(shopper.getByTestId('store-theme')).toHaveAttribute('data-store-theme', 'fresh');

    // Roll back: version 1 into the draft. Shoppers keep version 2 until it is published.
    await page.getByTestId('design-revision-restore-1').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Copy to draft' }).click();
    await expect(page.getByTestId('design-state')).toHaveText('Unpublished changes');
    await expect(page.getByTestId('design-preset-bold')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('design-brand')).toHaveValue('#4c1d95');
    await shopper.reload();
    await expect(shopper.getByTestId('store-theme')).toHaveAttribute('data-store-theme', 'fresh');

    await page.getByTestId('design-publish').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByTestId('design-state')).toHaveText('Published · version 3');
    await expect(page.getByTestId('design-revision').first()).toContainText('copy of version 1');
    await shopper.reload();
    await expect(shopper.getByTestId('store-theme')).toHaveAttribute('data-store-theme', 'bold');

    // Builder off: shoppers get the marketplace look again; nothing is lost.
    await setSwitch(request, 'storeBuilder', false);
    await shopper.reload();
    await expect(shopper.getByTestId('store-public-name')).toBeVisible();
    await expect(shopper.getByTestId('store-theme')).not.toHaveAttribute('data-store-theme', /.+/);
  } finally {
    await shopperContext.close();
  }

  page.expectClean();
});
