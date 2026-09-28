import { test, expect, settled } from '../fixtures.mjs';

/**
 * The seller's product picker, in the form that asked for it.
 *
 * ProductPicker (features/vendor/ProductPicker.jsx) was built to replace pasted
 * 24-character product ids, and GET /vendor/pickers/products has served it since
 * Phase M — but no page rendered it, and the sponsored-campaign form went on
 * asking for a raw "Product id". This proves the picker is reachable from that
 * real seller workflow, and that the id the campaign is created with is the one
 * belonging to the product the seller actually chose.
 */
test.describe('seller product picker', () => {
  test('a seller picks a campaign product by searching, not by pasting an id', async ({ page, signIn }) => {
    await signIn('vendor');

    await page.goto('/vendor/ads');
    await settled(page);
    await page.getByRole('button', { name: /new campaign/i }).first().click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(/^product id/i), 'the raw id field is back').toHaveCount(0);

    await dialog.getByLabel('Campaign name').fill('Drill week');

    const searched = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return url.pathname === '/api/v1/vendor/pickers/products' && url.searchParams.get('q') === 'ProDrill 18V';
      },
      { timeout: 20_000 },
    );
    await dialog.getByLabel(/^product$/i).fill('ProDrill 18V');
    const response = await searched;
    expect(response.status()).toBe(200);

    const { data } = await response.json();
    const chosen = data.products.find((product) => product.name === 'ProDrill 18V Cordless Drill');
    expect(chosen, 'the picker did not offer the product that was searched for').toBeTruthy();

    await dialog.getByRole('button', { name: /ProDrill 18V Cordless Drill/ }).click();
    await expect(dialog.getByText('ProDrill 18V Cordless Drill', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^change$/i })).toBeVisible();

    await dialog.getByLabel('Total budget').fill('1000.00');
    await dialog.getByLabel('Cost per click').fill('10.00');
    const inDays = (days) => {
      const date = new Date();
      date.setDate(date.getDate() + days);
      return date.toISOString().slice(0, 10);
    };
    await dialog.getByLabel('Starts').fill(inDays(1));
    await dialog.getByLabel('Ends').fill(inDays(15));

    const [created] = await Promise.all([
      page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/api/v1/vendor/ads/campaigns' && res.request().method() === 'POST',
        { timeout: 20_000 },
      ),
      dialog.getByRole('button', { name: /save as draft/i }).click(),
    ]);

    expect(created.status(), 'the campaign was not created').toBe(201);
    expect(created.request().postDataJSON().productId, 'the campaign names a different product').toBe(chosen.id);
    await expect(dialog).toBeHidden();

    page.expectClean();
  });
});
