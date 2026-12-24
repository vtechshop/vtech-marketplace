import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A SPONSORED SPACE WITHOUT ARTWORK SHOWS ITS PRODUCT'S PICTURE
 * ==========================================================================
 *
 * A booked space on Home carries the seller's approved artwork (`imageUrl`)
 * and the product it advertises. Without artwork, the product's own first
 * picture is drawn — what the mobile app does (`SponsoredSpaceArea.tsx`).
 * The website used to hand the product to `ProductImage`, which reads only a
 * URL, so every such space showed a "No image" tile. With neither, no picture
 * is drawn at all.
 *
 * The Home spaces answer is written HERE, so the test does not depend on a
 * space having been auctioned and booked in the seeded stack. Pictures are
 * answered by the test too: nothing leaves the machine.
 */

const PRODUCT_PICTURE = 'https://res.cloudinary.com/e2e-demo/image/upload/v1/marketplace/products/e2e-space-product.png';
const ARTWORK = 'https://res.cloudinary.com/e2e-demo/image/upload/v1/marketplace/spaces/e2e-space-artwork.png';

// A 1 x 1 transparent PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const product = (id, media) => ({
  id,
  name: `Sponsored product ${id}`,
  media,
  b2c: { retailPrice: 125000 },
});

const entry = (id, sponsored) => ({
  space: { id, key: `e2e-${id}`, name: `Space ${id}`, placement: 'HOME', categoryId: null },
  sponsored: { headline: `Headline ${id}`, subtext: null, ctaUrl: null, isSponsored: true, ...sponsored },
});

async function openHome(page, spaces) {
  await page.route('**/api/v1/spaces/home**', (route) =>
    route.fulfill({
      json: { success: true, message: 'Sponsored placements fetched', data: { spaces, disclosure: 'Sponsored' } },
    }),
  );
  await page.route('https://res.cloudinary.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL }),
  );
  await page.goto('/');
  await settled(page);
  return page.getByRole('region', { name: 'Sponsored' }).filter({ hasText: 'Headline' }).first();
}

test('a space without artwork draws its product\'s first picture, not a "No image" tile', async ({ page }) => {
  const area = await openHome(page, [
    entry('s1', {
      imageUrl: null,
      product: product('p1', [
        { url: 'https://example.invalid/e2e-video.mp4', kind: 'VIDEO', position: 0 },
        { url: PRODUCT_PICTURE, kind: 'IMAGE', position: 1 },
      ]),
    }),
  ]);

  await expect(area.getByText('Headline s1')).toBeVisible();
  const picture = area.locator('img[srcset*="e2e-space-product.png"]');
  await expect(picture).toBeVisible();
  await expect(area.getByText('No image')).toHaveCount(0);

  page.expectClean();
});

test('approved artwork still wins over the product picture', async ({ page }) => {
  const area = await openHome(page, [
    entry('s2', {
      imageUrl: ARTWORK,
      product: product('p2', [{ url: PRODUCT_PICTURE, kind: 'IMAGE', position: 0 }]),
    }),
  ]);

  await expect(area.locator('img[srcset*="e2e-space-artwork.png"]')).toBeVisible();
  await expect(area.locator('img[srcset*="e2e-space-product.png"]')).toHaveCount(0);

  page.expectClean();
});

test('with neither artwork nor a product picture, no picture is drawn', async ({ page }) => {
  const area = await openHome(page, [entry('s3', { imageUrl: null, product: product('p3', []) })]);

  await expect(area.getByText('Headline s3')).toBeVisible();
  await expect(area.locator('img')).toHaveCount(0);
  await expect(area.getByText('No image')).toHaveCount(0);
  // The rest of the advertisement is still there.
  await expect(area.getByRole('link', { name: 'View product' })).toBeVisible();

  page.expectClean();
});
