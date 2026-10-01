import { test, expect, settled, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A NEW PAGE STARTS AT ITS TOP
 * ==========================================================================
 *
 * The bug: from a listing scrolled down, opening a product showed the product
 * page at the listing's scroll offset — its related products or its footer —
 * because nothing reset the window when the route changed.
 *
 * What is held here, at every width the storefront is checked at:
 *
 *   - listing → product opens at the top, with the product's name in view
 *   - product → related product opens at the top too
 *   - the full-screen image viewer still opens and closes, and moves nothing
 *   - back returns to the previous page, where the reader left it; forward
 *     returns to the next
 */

const API = `${API_URL}/api/v1`;
const scrollY = (page) => page.evaluate(() => Math.round(window.scrollY));

/**
 * A listed product that has related products, and the first of those — taken
 * from the END of the listing, so reaching it means the listing is scrolled.
 */
async function productWithRelated(request) {
  const listed = (await (await request.get(`${API}/catalog/search?limit=24`)).json()).data;
  for (const product of [...listed].reverse()) {
    const related = (await (await request.get(`${API}/catalog/products/${product.id}/related?limit=6`)).json()).data.products;
    if (related?.length > 0) return { product, related: related[0] };
  }
  throw new Error('no seeded product has related products');
}

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [1024, 900],
  [768, 1024],
  [390, 844],
  [360, 800],
  [320, 800],
]) {
  test(`${width}×${height}: a product opens at its top — from the listing, and from another product`, async ({ page, request }) => {
    const { product, related } = await productWithRelated(request);

    await page.setViewportSize({ width, height });
    await page.goto('/products');
    await settled(page);

    // Scroll the listing down to the product, near its end.
    const link = page.locator(`#main-content h3 a[href="/products/${product.id}"]`);
    await link.scrollIntoViewIfNeeded();
    const listingOffset = await scrollY(page);
    expect(listingOffset, 'the listing must be scrolled for this to prove anything').toBeGreaterThan(150);

    // LISTING → PRODUCT
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/products/${product.id}$`));
    const title = page.getByRole('heading', { level: 1, name: product.name });
    await expect(title).toBeVisible();
    await settled(page);
    expect(await scrollY(page)).toBeLessThanOrEqual(1);
    await expect(title).toBeInViewport();

    // PRODUCT → RELATED PRODUCT, from far down the first one.
    const next = page.locator(`#main-content a[href="/products/${related.id}"]`).last();
    await next.scrollIntoViewIfNeeded();
    expect(await scrollY(page)).toBeGreaterThan(150);
    await next.click();
    await expect(page).toHaveURL(new RegExp(`/products/${related.id}$`));
    const nextTitle = page.getByRole('heading', { level: 1, name: related.name });
    await expect(nextTitle).toBeVisible();
    await settled(page);
    expect(await scrollY(page)).toBeLessThanOrEqual(1);
    await expect(nextTitle).toBeInViewport();

    // The full-screen viewer still opens and closes, and the page stays put.
    await page.getByRole('button', { name: 'View image full screen' }).click();
    const viewer = page.getByRole('dialog');
    await expect(viewer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    expect(await scrollY(page)).toBeLessThanOrEqual(1);

    // BACK is the previous product, FORWARD the related one again — at its top.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/products/${product.id}$`));
    await expect(title).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/products/${related.id}$`));
    await expect(nextTitle).toBeVisible();
    await expect(nextTitle).toBeInViewport();

    // BACK twice is the listing — put back where the shopper left it, not at the top.
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL(/\/products$/);
    await expect(link).toBeVisible();
    await expect.poll(() => scrollY(page)).toBeGreaterThan(150);
    await expect(link).toBeInViewport();
    page.expectClean();
  });
}
