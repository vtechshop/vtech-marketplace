import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  PICTURES AT THE SIZE THEY ARE SHOWN
 * ==========================================================================
 *
 * A Cloudinary product picture is asked for at the size its card draws it
 * (`src/lib/imageSize.js`): a `srcset` of resized copies for the browser to
 * choose from, never the seller's original upload. A picture that is not a
 * Cloudinary upload is left exactly as it was. If the resized copy cannot be
 * loaded, the original is shown instead, not a broken image.
 *
 * This stack has no media storage, so the seeded pictures are local files. One
 * product's picture is pointed at a Cloudinary-style URL in the Home answer,
 * and every request to that host is answered HERE, by the test: nothing
 * reaches Cloudinary.
 */

const ORIGINAL = 'https://res.cloudinary.com/e2e-demo/image/upload/v1/marketplace/products/e2e-drill.png';
const SIZED = /^https:\/\/res\.cloudinary\.com\/e2e-demo\/image\/upload\/c_limit,w_\d+,f_auto,q_auto\/v1\/marketplace\/products\/e2e-drill\.png$/;

// A 1 x 1 transparent PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/**
 * Home, with the first new arrival's picture on Cloudinary. Returns that
 * product, the untouched second one (if any), and every Cloudinary URL the page
 * asked for. `refuseSized` answers the resized copies with 404.
 */
async function openHome(page, { refuseSized = false } = {}) {
  const requested = [];
  let changed = null;
  let untouched = null;

  await page.route('**/api/v1/catalog/home**', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const arrivals = body?.data?.newArrivals ?? [];
    if (arrivals[0]) {
      arrivals[0].media = [
        { url: ORIGINAL, publicId: null, kind: 'IMAGE', alt: null, position: 0, visibility: 'PUBLIC' },
      ];
      changed = arrivals[0];
    }
    untouched = arrivals.find((product, index) => index > 0 && product.media?.[0]?.url) ?? null;
    await route.fulfill({ response, json: body });
  });

  await page.route('https://res.cloudinary.com/**', async (route) => {
    const url = route.request().url();
    requested.push(url);
    if (refuseSized && SIZED.test(url)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
  });

  await page.goto('/');
  await settled(page);
  expect(changed, 'the seeded Home has at least one new arrival').not.toBeNull();
  return { changed, untouched, requested };
}

/** The `<img>` drawing a picture whose URL (or srcset) mentions `needle`. */
const pictureOf = (page, needle) => page.locator(`img[src*="${needle}"], img[srcset*="${needle}"]`).first();

test('a Cloudinary picture on a card is asked for at the card\'s size, never as uploaded', async ({ page }) => {
  const { requested } = await openHome(page);

  const picture = pictureOf(page, 'e2e-drill.png');
  await expect(picture).toBeVisible();

  const srcset = await picture.getAttribute('srcset');
  expect(srcset).toContain('/c_limit,w_128,f_auto,q_auto/v1/marketplace/products/e2e-drill.png 128w');
  expect(srcset).toContain('/c_limit,w_1600,f_auto,q_auto/v1/marketplace/products/e2e-drill.png 1600w');
  expect(await picture.getAttribute('sizes')).toBeTruthy();
  expect(await picture.getAttribute('src')).toMatch(SIZED);

  // What the browser actually fetched: a resized copy, and not the original.
  await expect.poll(() => requested.filter((url) => SIZED.test(url)).length).toBeGreaterThan(0);
  expect(requested).not.toContain(ORIGINAL);

  page.expectClean();
});

test('a picture that is not a Cloudinary upload is drawn from its own URL, unchanged', async ({ page }) => {
  const { untouched } = await openHome(page);
  test.skip(!untouched, 'the seeded Home has only one new arrival with a picture');

  const url = untouched.media[0].url;
  const picture = page.locator(`img[src="${url}"]`).first();
  await expect(picture).toBeVisible();
  expect(await picture.getAttribute('srcset')).toBeNull();

  page.expectClean();
});

test('when the resized copy cannot be loaded, the original is shown instead', async ({ page }) => {
  const { requested } = await openHome(page, { refuseSized: true });

  const picture = page.locator(`img[src="${ORIGINAL}"]`).first();
  await expect(picture).toBeVisible();
  expect(await picture.getAttribute('srcset')).toBeNull();
  // It loaded: a real picture, not the "No image" tile.
  await expect.poll(() => picture.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);

  // The resized copy was tried first, then the original once.
  expect(requested.some((url) => SIZED.test(url))).toBe(true);
  expect(requested.filter((url) => url === ORIGINAL).length).toBeGreaterThanOrEqual(1);

  page.expectClean();
});
