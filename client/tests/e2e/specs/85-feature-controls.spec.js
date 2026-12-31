import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  FEATURE CONTROLS (SaaS S2): Admin -> Platform -> Feature controls
 * ==========================================================================
 *
 * Against the real API of the e2e stack:
 *
 *   the screen is in the console navigation under Platform, and lists the
 *     nine switches in their approved starting states
 *   a feature not built yet cannot be switched on from here
 *   a change is confirmed first, saved by the server, survives a reload, and
 *     is put back, so this spec leaves the platform as it found it
 *   a refusal is shown in the server's words, and the state does not move
 *   a customer cannot open the screen
 *
 * What each switch DOES is enforced and tested on the server
 * (`server/tests/integration/featureSwitches.api.test.js`).
 */

const API = '/api/v1';

const EXPECTED = [
  ['stores', 'Seller stores', 'OFF'],
  ['storeDirectory', 'Store directory', 'OFF'],
  ['storeBuilder', 'Store builder', 'OFF'],
  ['subscriptionPurchase', 'Subscription purchase', 'OFF'],
  ['subscriptions.enforced', 'Subscription enforcement', 'OFF'],
  ['storeStaff', 'Store staff', 'OFF'],
  ['multiSellerCheckout', 'Multi-seller checkout', 'OFF'],
  ['sponsorAds', 'Sponsor Ads', 'ON'],
  ['askAi', 'Ask AI', 'ON'],
  ['vendorPlatformFee', 'Annual vendor platform fee', 'OFF'],
];

const stateOf = (page, key) => page.getByTestId(`feature-state-${key}`);
const toggleOf = (page, key) => page.getByTestId(`feature-toggle-${key}`);

async function openFeatureControls(page) {
  await page.goto('/admin/features');
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Feature controls', level: 1 })).toBeVisible();
}

/** Press the switch's button, confirm, and return the server's answer. */
async function flip(page, key) {
  await toggleOf(page, key).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `${API}/admin/features/${encodeURIComponent(key)}` &&
        r.request().method() === 'PATCH',
    ),
    dialog.getByTestId('feature-confirm').click(),
  ]);
  return response;
}

test('Feature controls is under Platform, with every switch in its starting state', async ({
  page,
  signIn,
}) => {
  await signIn('admin');
  await page.goto('/admin/dashboard');
  await settled(page);

  const link = page.getByRole('link', { name: 'Feature controls' }).first();
  await expect(link, 'the console navigation offers Feature controls').toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/admin\/features$/);
  await settled(page);

  for (const [key, label, state] of EXPECTED) {
    await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
    await expect(stateOf(page, key), key).toHaveText(state);
  }

  // Not built yet: the button is there but cannot be used. (`stores`,
  // `storeDirectory` and `storeBuilder` are previewed on this test stack,
  // FEATURE_PREVIEW in stack.mjs, so they can be switched for specs 86-88;
  // production ignores the preview list. `multiSellerCheckout` is built, so it
  // is available everywhere, OFF until an administrator turns it on.)
  await expect(toggleOf(page, 'stores')).toBeEnabled();
  await expect(toggleOf(page, 'multiSellerCheckout')).toBeEnabled();
  await expect(toggleOf(page, 'storeDirectory')).toBeEnabled();
  await expect(toggleOf(page, 'storeBuilder')).toBeEnabled();
  for (const [key] of EXPECTED.slice(3, 6)) {
    await expect(toggleOf(page, key), key).toBeDisabled();
  }
  await expect(toggleOf(page, 'sponsorAds')).toBeEnabled();
  await expect(toggleOf(page, 'askAi')).toBeEnabled();

  page.expectClean();
});

test('an admin turns Ask AI off and back on, confirmed and saved by the server', async ({
  page,
  signIn,
}) => {
  await signIn('admin');
  await openFeatureControls(page);
  await expect(stateOf(page, 'askAi')).toHaveText('ON');

  // Cancelling sends nothing.
  await toggleOf(page, 'askAi').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(stateOf(page, 'askAi')).toHaveText('ON');

  const off = await flip(page, 'askAi');
  expect(off.status()).toBe(200);
  await expect(page.getByTestId('feature-saved')).toContainText('Ask AI is now OFF');
  await expect(stateOf(page, 'askAi')).toHaveText('OFF');

  await page.reload();
  await settled(page);
  await expect(stateOf(page, 'askAi'), 'the change did not persist').toHaveText('OFF');

  // Put it back, so this spec leaves the platform as it found it.
  const on = await flip(page, 'askAi');
  expect(on.status()).toBe(200);
  await expect(page.getByTestId('feature-saved')).toContainText('Ask AI is now ON');
  await expect(stateOf(page, 'askAi')).toHaveText('ON');

  page.expectClean();
});

test('a refused change is shown in the server’s words, and nothing moves', async ({ page, signIn }) => {
  await signIn('admin');
  await page.route(`**${API}/admin/features/sponsorAds`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({
          status: 403,
          json: { success: false, code: 'FORBIDDEN', message: 'You do not have permission to perform this action' },
        })
      : route.fallback(),
  );
  await openFeatureControls(page);

  const refused = await flip(page, 'sponsorAds');
  expect(refused.status()).toBe(403);

  await expect(page.getByTestId('feature-error')).toContainText(
    'You do not have permission to perform this action',
  );
  await expect(page.getByTestId('feature-saved')).toHaveCount(0);
  await expect(stateOf(page, 'sponsorAds')).toHaveText('ON');

  // The 403 above was this test's own; nothing else may have failed.
  expect(page.consoleErrors).toEqual([]);
  expect(page.networkFailures.filter((line) => !line.includes('/admin/features/sponsorAds'))).toEqual([]);
});

test('a customer cannot open Feature controls', async ({ page, signIn }) => {
  await signIn('customer');
  await page.goto('/admin/features');
  await settled(page);

  const text = await page.locator('body').innerText();
  const stillThere = /\/admin\/features/.test(page.url());
  expect(
    !stillThere || /forbidden|not allowed|permission/i.test(text),
    'a customer reached Feature controls',
  ).toBe(true);
  await expect(page.getByTestId('feature-toggle-sponsorAds')).toHaveCount(0);
});
