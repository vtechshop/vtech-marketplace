import { test, expect, settled } from '../fixtures.mjs';

/**
 * B2B buyer product discovery, end to end in the browser.
 *
 * Against the seeded catalogue (scripts/seed-demo.js), which carries exactly the
 * mix that matters: a B2B-only listing (CutMaster 1200W Heavy Grinder), listings
 * on both channels (ProDrill 18V), a retail-only one (CutMaster 850W Angle
 * Grinder) and an unpublished wholesale one (Unreleased Bulk Visor Pack).
 */

const B2B_ONLY = /CutMaster 1200W Heavy Grinder/i;
const BOTH = /ProDrill 18V Cordless Drill/i;
const RETAIL_ONLY = /CutMaster 850W Angle Grinder/i;
const UNPUBLISHED = /Unreleased Bulk Visor Pack/i;

test.describe('B2B buyer product discovery', () => {
  test('a B2B buyer discovers a wholesale product and requests a quote for it', async ({
    page,
    signIn,
  }) => {
    await signIn('b2bBuyer');

    await page.goto('/b2b');
    await settled(page);
    // The Wholesale Home opens with the banners; the listings section leads into the catalogue.
    await page.locator('#main-content').getByRole('link', { name: /view all listings/i }).click();
    await expect(page.getByRole('heading', { name: /wholesale catalogue/i })).toBeVisible({
      timeout: 20_000,
    });
    await settled(page);

    // DISCOVER: wholesale listings are offered; retail-only and unpublished are not.
    await expect(page.getByRole('link', { name: B2B_ONLY })).toBeVisible();
    await expect(page.getByRole('link', { name: BOTH })).toBeVisible();
    await expect(page.getByText(RETAIL_ONLY)).toHaveCount(0);
    await expect(page.getByText(UNPUBLISHED)).toHaveCount(0);

    // The retail listing's search box: results follow typing, no button.
    await page.getByLabel(/search wholesale products/i).fill('Heavy Grinder');
    await expect(page).toHaveURL(/[?&]q=Heavy(\+|%20)Grinder/);
    await settled(page);
    await expect(page.getByRole('link', { name: BOTH })).toHaveCount(0);

    // SELECT and VIEW
    await page.getByRole('link', { name: B2B_ONLY }).click();
    await expect(page.getByRole('heading', { name: B2B_ONLY })).toBeVisible({ timeout: 20_000 });
    const productId = new URL(page.url()).pathname.split('/').pop();
    expect(productId).toMatch(/^[0-9a-f]{24}$/);
    await expect(page.getByText(/^minimum order$/i)).toBeVisible();

    // RFQ, with the product carried across rather than typed
    await page.getByRole('link', { name: /request a quote/i }).click();
    await expect(page).toHaveURL(new RegExp(`/b2b/rfqs/new\\?productId=${productId}$`));
    await expect(page.getByText(/selected product/i)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(B2B_ONLY)).toBeVisible();

    await page.getByLabel(/^quantity/i).fill('25');
    // Delivery city, state (from the list) and PIN code are required.
    await page.getByLabel(/^delivery city/i).fill('Chennai');
    await page.getByLabel(/^state/i).selectOption('Tamil Nadu');
    await page.getByLabel(/^pin code/i).fill('600001');
    const [created] = await Promise.all([
      page.waitForResponse(
        (r) =>
          /\/api\/v1\/customer\/b2b\/rfqs$/.test(new URL(r.url()).pathname) &&
          r.request().method() === 'POST',
        { timeout: 30_000 },
      ),
      page.getByRole('button', { name: /send request/i }).click(),
    ]);
    expect(created.status()).toBe(201);
    expect(created.request().postDataJSON().lines[0].productId).toBe(productId);

    await expect(page).toHaveURL(/\/b2b\/rfqs\/[0-9a-f]{24}$/, { timeout: 20_000 });
    page.expectClean();
  });

  test('the RFQ form offers a product picker, not a raw id field', async ({ page, signIn }) => {
    await signIn('b2bBuyer');

    await page.goto('/b2b/rfqs/new');
    await settled(page);

    await expect(page.getByLabel(/^product id/i)).toHaveCount(0);
    const find = page.getByLabel(/find a product/i);
    await expect(find).toBeVisible({ timeout: 20_000 });

    await find.fill('Heavy Grinder');
    await page.getByRole('button', { name: /^search$/i }).click();
    await page.getByRole('button', { name: /select cutmaster 1200w heavy grinder/i }).click();

    await expect(page.getByText(/selected product/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /change product/i })).toBeVisible();
    page.expectClean();
  });

  /**
   * REVERSED DELIBERATELY. The wholesale catalogue answers to
   * `b2b:catalog:read`, which every authenticated account holds; it used to
   * demand `b2b:quote:request` and bounced a retail shopper to /forbidden.
   * What a customer still cannot do is transact — see
   * `26-b2b-browse-access.spec.js` for the full matrix.
   */
  test('a retail customer can open the wholesale catalogue', async ({ page, signIn }) => {
    await signIn('customer');

    await page.goto('/b2b/products');
    await settled(page);

    await expect(page).toHaveURL(/\/b2b\/products/);
    await expect(page).not.toHaveURL(/\/forbidden/);
    page.expectClean();
  });
});
