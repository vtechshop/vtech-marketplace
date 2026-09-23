import { test, expect, expectRendered, settled } from '../fixtures.mjs';

/**
 * The seller changing a stock figure, end to end.
 *
 * This is the one thing the API suites could not prove. `Inventory.toSellerJSON`
 * stringified a POPULATED `product` ref, so the inventory list answered with an
 * inspect dump under `productId`. The table handed that value to the stock
 * dialog, the dialog put it in a URL, the request 404'd, and the panel then
 * dereferenced the absent response — the seller saw the router's error boundary
 * where the quantity form should have been.
 *
 * Every step below is a real click: open the inventory, open the dialog, read
 * the current figure, change it, save, and reload to confirm it stuck.
 */

const INVENTORY = '/vendor/inventory';

/** The on-hand cell of a row. Column order: product, on hand, reserved, available. */
const onHandCell = (row) => row.locator('td').nth(1);

async function openInventory(page) {
  await page.goto(INVENTORY);
  await settled(page);
}

test.describe('a seller updating stock', () => {
  test('opens the stock dialog instead of an error page', async ({ page, signIn }) => {
    await signIn('vendor');
    await openInventory(page);
    await expectRendered(page);

    await page.getByRole('button', { name: 'Adjust' }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // THE REGRESSION: none of this rendered — the page had already crashed.
    await expect(dialog.getByText('On hand', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Available', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Change by')).toBeVisible();

    page.expectClean();
  });

  test('changes the quantity, and it survives a reload', async ({ page, signIn }) => {
    await signIn('vendor');
    await openInventory(page);

    const firstRow = page.locator('tbody tr').first();
    // The product cell stacks the name over the SKU, so `innerText` carries a
    // newline — take the first line, or `hasText` below matches nothing.
    const [productName] = (await firstRow.locator('td').first().innerText()).split(/\r?\n/);
    const before = Number((await onHandCell(firstRow).innerText()).trim());
    expect(Number.isFinite(before)).toBe(true);

    await firstRow.getByRole('button', { name: 'Adjust' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // The dialog shows the CURRENT figure before anything is typed.
    await expect(dialog.getByText(String(before), { exact: true }).first()).toBeVisible();

    await dialog.getByLabel('Change by').fill('5');
    await dialog.getByLabel('Reason').fill('e2e stock count');
    await dialog.getByRole('button', { name: 'Save stock' }).click();

    // Success closes the dialog and the table carries the new number.
    await expect(dialog).toBeHidden();
    await expect(onHandCell(page.locator('tbody tr').first())).toHaveText(String(before + 5));

    // …and it is still there after a full reload, so it really persisted.
    await page.reload();
    await settled(page);
    const reloaded = page.locator('tbody tr').filter({ hasText: productName }).first();
    await expect(onHandCell(reloaded)).toHaveText(String(before + 5));

    // Put the seeded figure back so the shared database is left as found.
    await reloaded.getByRole('button', { name: 'Adjust' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByLabel('Change by').fill('-5');
    await page.getByRole('dialog').getByRole('button', { name: 'Save stock' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    page.expectClean();
  });

  test('explains a failed stock read rather than taking the page down', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await openInventory(page);

    // Whatever the reason a stock record fails to load, the seller gets a
    // sentence and a way out — never the router's error boundary.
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

    // Apostrophe-agnostic: the copy may be typed with either character, and
    // which one it is has nothing to do with what this test is checking.
    await expect(dialog.getByText(/could not load this product.s stock/i)).toBeVisible();

    // The seller is told what happened, and can get out of the dialog. The
    // modal chrome carries its own Close, so take the panel's — the last one.
    const closeButton = dialog.getByRole('button', { name: 'Close' }).last();
    await expect(closeButton).toBeVisible();

    // The page is still standing — no router error boundary, nothing thrown.
    await expectRendered(page);
    expect(page.consoleErrors.filter((line) => /uncaught:/.test(line))).toEqual([]);

    await closeButton.click();
    await expect(dialog).toBeHidden();
    await expectRendered(page);
  });
});
