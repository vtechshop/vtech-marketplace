import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE POLISH, AS BEHAVIOUR RATHER THAN AS A SCREENSHOT
 * ==========================================================================
 *
 * A visual pass is easy to undo by accident: the next person to touch a page
 * cannot see that its Save button was deliberately disabled, that one label
 * belongs on the buyer's view and not the seller's, or that a checkbox is a
 * real `<input>` on purpose. None of that survives in a diff as intent.
 *
 * So the parts of the redesign that are DECISIONS rather than decoration are
 * asserted here. Spacing, colour and type are not — those belong to the eye,
 * and a test that pins them only makes the next change noisy.
 */

test('the settings form will not save what has not changed, and says so when it has', async ({
  page,
  signIn,
}) => {
  await signIn('admin');
  await page.goto('/admin/settings');
  await settled(page);

  // Sections explain themselves rather than presenting bare fields.
  await expect(page.getByText(/how the platform introduces itself/i)).toBeVisible();
  await expect(page.getByText(/who may apply to join the platform/i)).toBeVisible();

  const save = page.getByRole('button', { name: /^save$/i }).first();
  await expect(save, 'Save was live before anything was edited').toBeDisabled();

  const field = page.getByLabel(/platform name/i);
  const original = await field.inputValue();
  await field.fill(`${original} polish`);
  await expect(save, 'Save stayed disabled after an edit').toBeEnabled();

  // Back to the stored value: no change again, so no save offered.
  await field.fill(original);
  await expect(save, 'Save stayed live after the edit was undone').toBeDisabled();

  await field.fill(`${original} polish`);
  await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname.startsWith('/api/v1/admin/settings') &&
        ['PATCH', 'PUT', 'POST'].includes(r.request().method()),
    ),
    save.click(),
  ]);

  /**
   * The receipt. Before this pass a failed save shouted in red and a successful
   * one said nothing at all, so "it worked" and "the click missed" looked the
   * same.
   */
  await expect(page.getByText(/settings saved/i), 'a successful save gave no feedback').toBeVisible({
    timeout: 15_000,
  });

  // Put the platform back exactly as it was found.
  const restored = page.getByLabel(/platform name/i);
  await restored.fill(original);
  await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname.startsWith('/api/v1/admin/settings') &&
        ['PATCH', 'PUT', 'POST'].includes(r.request().method()),
    ),
    page.getByRole('button', { name: /^save$/i }).first().click(),
  ]);
  await page.reload();
  await settled(page);
  await expect(page.getByLabel(/platform name/i)).toHaveValue(original);

  page.expectClean();
});

test('the registration switches are real checkboxes, reachable by keyboard', async ({
  page,
  signIn,
}) => {
  await signIn('admin');
  await page.goto('/admin/settings');
  await settled(page);

  const sellerSwitch = page.getByRole('switch', { name: /seller registration open/i });
  await expect(sellerSwitch).toBeVisible();

  /**
   * A NATIVE input, not a div wearing a role. The check is not pedantry: the
   * keyboard behaviour, the form semantics and the screen-reader announcement
   * below come free with the element and would all have to be re-implemented —
   * usually incompletely — by a replacement.
   */
  expect(
    await sellerSwitch.evaluate((node) => node.tagName.toLowerCase()),
    'the switch is no longer a native control',
  ).toBe('input');
  expect(await sellerSwitch.evaluate((node) => node.type)).toBe('checkbox');

  // The label is wired to it, so clicking the words works like clicking the box.
  const labelled = await sellerSwitch.evaluate((node) => {
    const label = node.id ? document.querySelector(`label[for="${node.id}"]`) : null;
    return label?.textContent?.trim() ?? '';
  });
  expect(labelled, 'the switch has no label bound to it').toMatch(/seller registration open/i);

  // Focusable, and visibly so.
  await sellerSwitch.focus();
  await expect(sellerSwitch).toBeFocused();

  page.expectClean();
});

test('wholesale screens say they are wholesale, and the seller view does not', async ({
  page,
  signIn,
}) => {
  await signIn('b2bBuyer');

  for (const path of ['/b2b', '/b2b/products', '/b2b/orders', '/b2b/disputes']) {
    await page.goto(path);
    await settled(page);
    await expect(
      page.locator('#main-content').getByText('Wholesale', { exact: true }).first(),
      `${path} does not identify itself as wholesale`,
    ).toBeVisible();
  }

  page.expectClean();
});

test('the seller looking at the same disputes screen is not told it is wholesale', async ({
  page,
  signIn,
}) => {
  await signIn('vendor');
  await page.goto('/vendor/b2b/disputes');
  await settled(page);

  const heading = page.getByRole('heading', { level: 1, name: /disputes/i });
  await expect(heading).toBeVisible();

  /**
   * One component serves both sides. The buyer's copy describes complaints they
   * raised; the seller's describes complaints raised against them — and the
   * wholesale eyebrow belongs only to the first. Labelling a seller's own queue
   * "Wholesale" would be describing them rather than what they are looking at.
   */
  await expect(page.getByText(/raised by buyers against your orders/i)).toBeVisible();
  await expect(
    page.locator('#main-content').getByText('Wholesale', { exact: true }),
    'the seller view borrowed the buyer view’s wholesale label',
  ).toHaveCount(0);

  page.expectClean();
});

test('a pending payment says when it stops waiting', async ({ page, signIn }) => {
  await signIn('customer');

  await page.goto('/products');
  await settled(page);
  await page.locator('#main-content a[href^="/products/"]').first().click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
  await settled(page);

  await page.getByRole('button', { name: /^add to cart$/i }).click();
  await expect(page.getByText(/added to your cart/i)).toBeVisible();

  await page.goto('/checkout');
  await settled(page);
  const [created] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'POST',
    ),
    page.getByRole('button', { name: /^place order$/i }).click(),
  ]);
  expect(created.status()).toBe(201);

  await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
  // A method is chosen before an attempt is opened.
  await page.getByRole('radio', { name: /upi/i }).check();
  await page.getByRole('button', { name: /^continue$/i }).click();

  // The state is named where it can be seen, not only inferred from a spinner.
  await expect(page.getByText(/waiting for your payment to be confirmed/i)).toBeVisible();
  await expect(
    page.getByText(/this attempt is held until/i),
    'a waiting payment does not say when the waiting ends',
  ).toBeVisible({ timeout: 15_000 });

  // The attempt's own deadline, taken from the server's `expiresAt`.
  await expect(page.locator('#main-content time')).toBeVisible();

  page.expectClean();
});
