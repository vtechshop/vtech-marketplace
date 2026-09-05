import { test, expect, expectRendered, settled } from '../fixtures.mjs';

/**
 * The storefront a visitor sees before signing in.
 *
 * This is the half of the app that is reachable without a session, and the half
 * where a broken lazy chunk reaches the public. Every route here is checked for
 * the three failure modes a browser can see and an API test cannot: the chunk
 * never loaded, the page rendered nothing, or the page showed a raw error.
 */

test.describe('public storefront', () => {
  test('the home page shows the storefront and its connectivity', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    const text = await expectRendered(page);
    expect(text).toMatch(/marketplace/i);
    page.expectClean();
  });

  test('the product list renders seeded products', async ({ page }) => {
    await page.goto('/products');
    await settled(page);

    await expectRendered(page);

    // Something priced is on the page — the listing is wired to real data, not
    // an empty state that happens to render.
    await expect(page.locator('body')).toContainText(/₹|\bRs\b|\d/);
    page.expectClean();
  });

  test('search returns results and an empty state, without breaking either way', async ({ page }) => {
    await page.goto('/products?q=drill');
    await settled(page);
    await expectRendered(page);

    await page.goto('/products?q=zzzznothingmatchesthis');
    await settled(page);
    // An empty result is a legitimate page: it must render an empty state, not
    // a blank screen and not an error.
    const empty = await expectRendered(page);
    expect(empty, 'an empty search rendered nothing at all').toMatch(/\w/);

    page.expectClean();
  });

  test('a product detail page opens from the listing', async ({ page }) => {
    await page.goto('/products');
    await settled(page);

    // Click the first product link rather than constructing a URL — that also
    // tests that the listing produces working links.
    const firstProduct = page.locator('a[href^="/products/"]').first();
    await expect(firstProduct).toBeVisible();
    await firstProduct.click();

    await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}/);
    await settled(page);

    const detail = await expectRendered(page);
    expect(detail.length).toBeGreaterThan(120);

    /**
     * The product's OWN fields, not just "something rendered".
     *
     * E2E-3 shipped a detail page whose every product field was `undefined`:
     * no name, no price, no image, no id for the buy button. It rendered, the
     * console was clean, the API returned 200 — and the page was empty, because
     * the related-products strip beside it filled the screen with real data.
     * A length check passes that. Reading the fields the page exists to show
     * does not.
     */
    const id = page.url().match(/\/products\/([0-9a-f]{24})/)[1];
    const { data } = await (await page.request.get(`/api/v1/catalog/products/${id}`)).json();

    await expect(page.getByRole('heading', { name: data.product.name }), 'the product name is missing from its own page').toBeVisible();
    await expect(page.locator('body'), 'the product price is missing from its own page').toContainText(/₹\s?[\d,]+/);

    page.expectClean();
  });

  test('an unknown route shows the app\'s not-found page, not a crash', async ({ page }) => {
    await page.goto('/this-route-does-not-exist');
    await settled(page);

    const text = await expectRendered(page);
    expect(text).toMatch(/not found|404|does not exist/i);
    page.expectClean();
  });

  test('a signed-out visitor is sent to login for a gated route', async ({ page }) => {
    await page.goto('/orders');
    await settled(page);

    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel(/email/i)).toBeVisible();
    page.expectClean();
  });

  test('the storefront is usable on a phone-sized viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/products');
    await settled(page);

    await expectRendered(page);

    // The page must not scroll sideways — the single most common mobile defect.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, 'the page scrolls horizontally on a 390px viewport').toBeLessThanOrEqual(1);
    page.expectClean();
  });
});
