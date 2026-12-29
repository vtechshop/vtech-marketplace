import { test, expect } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  "BANK DETAILS" ON THE ORDERS PAGE: A SHORTCUT TO THE ONE PAYOUT DESTINATION
 * ==========================================================================
 *
 * There is ONE payout destination per seller, for retail and wholesale alike,
 * kept on Earnings (/vendor/settlements) with its masking, verification and
 * cooling-off. The Orders page only links to it:
 *   - "Bank Details" sits with the page actions, on the Wholesale and Retail tab;
 *   - it opens Earnings at the "Get paid" card, scrolled into view and focused;
 *   - Earnings opened any other way behaves as before: from the top, nothing
 *     focused, and the same bank-details form behind "Add bank details"/"Change".
 *
 * Nothing here saves bank details.
 */

// Short enough that "Get paid" starts below the fold, so the scroll is real.
test.use({ viewport: { width: 1280, height: 640 } });

test('Bank Details is on the Orders page, for both channels, beside the delivery partner', async ({ page, signIn }) => {
  await signIn('vendor');
  await page.goto('/vendor/b2b/orders');

  const shortcut = page.getByTestId('bank-details-shortcut');
  const header = page.locator('header', { has: page.getByRole('heading', { level: 1 }) });

  await expect(page.getByRole('heading', { level: 1, name: 'Wholesale orders' })).toBeVisible();
  await expect(header.getByTestId('bank-details-shortcut')).toBeVisible();
  await expect(shortcut).toHaveText('Bank Details');
  await expect(shortcut).toHaveAttribute('href', '/vendor/settlements#get-paid');

  // The delivery-partner action is still there, still last (top right).
  const partner = page.getByTestId('add-delivery-partner').or(page.getByTestId('delivery-partner-summary'));
  await expect(partner).toBeVisible();
  const [shortcutBox, partnerBox] = [await shortcut.boundingBox(), await partner.boundingBox()];
  expect(shortcutBox.x).toBeLessThan(partnerBox.x);

  await page.getByRole('tab', { name: 'Retail' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Retail orders' })).toBeVisible();
  await expect(header.getByTestId('bank-details-shortcut')).toBeVisible();
  await expect(shortcut).toHaveAttribute('href', '/vendor/settlements#get-paid');
});

for (const channel of ['Wholesale', 'Retail']) {
  test(`from ${channel} orders it lands on "Get paid" on Earnings`, async ({ page, signIn }) => {
    await signIn('vendor');
    await page.goto(channel === 'Retail' ? '/vendor/b2b/orders?channel=B2C' : '/vendor/b2b/orders');
    await expect(page.getByRole('heading', { level: 1, name: `${channel} orders` })).toBeVisible();

    await page.getByTestId('bank-details-shortcut').click();

    await expect(page).toHaveURL(/\/vendor\/settlements#get-paid$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Earnings' })).toBeAttached();

    const getPaid = page.getByTestId('get-paid');
    await expect(getPaid).toBeInViewport();
    await expect(getPaid).toBeFocused();
    // It was scrolled to, not merely already on screen.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(getPaid.getByRole('heading', { name: 'Get paid' })).toBeVisible();
    // Either the masked account on file or the prompt to add one — the existing card, untouched.
    await expect(
      getPaid.getByRole('button', { name: 'Add bank details' }).or(getPaid.getByRole('button', { name: 'Change' })),
    ).toBeVisible();
    await expect(getPaid).not.toContainText(/\b\d{9,18}\b/);
  });
}

test('Earnings opened directly is unchanged: top of the page, nothing focused, same form', async ({ page, signIn }) => {
  await signIn('vendor');
  await page.goto('/vendor/settlements');

  await expect(page.getByRole('heading', { level: 1, name: 'Earnings' })).toBeInViewport();
  const getPaid = page.getByTestId('get-paid');
  await expect(getPaid).toBeVisible();
  await expect(getPaid).not.toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // The existing bank-details form opens from the card as before; nothing is saved.
  await getPaid.getByRole('button', { name: /^(Add bank details|Change)$/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(/account number/i).first()).toBeVisible();
  await expect(dialog.getByLabel(/ifsc/i)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
