import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE STOREFRONT, BROWSED BY TOUCH
 * ==========================================================================
 *
 * A shopper on a phone goes from the home page to a category, from the
 * category to a product, by tapping. Nothing else in the suite takes that
 * walk on a phone: the category tiles are only reached in 23-storefront-modes,
 * which uses the wide layout's header.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS. This file sets no device of its
 * own, so it does not pull a second browser into a desktop run: under a
 * project that is not a phone it is skipped, and under one that is — Pixel 5
 * on Chromium, iPhone 13 on WebKit — it first checks that the page really is
 * running as that project's device: its viewport, its scale factor, its user
 * agent, touch, and the browser engine itself. The values are read from the
 * project, so the check holds for any phone profile, not one named here.
 *
 * Every action a finger would make is a tap, and each page is measured: it
 * must not scroll sideways, and what the shopper has to press must sit inside
 * the screen.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

/** The page really is running as the device this project asks for. */
async function expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch }) {
  expect(hasTouch, 'this project has no touch').toBe(true);
  expect(page.viewportSize()).toEqual(viewport);

  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    scale: window.devicePixelRatio,
    agent: navigator.userAgent,
    vendor: navigator.vendor,
    touchEvents: 'ontouchstart' in window,
    chrome: typeof window.chrome,
  }));

  // A fractional scale can round a visible window's width by a pixel.
  expect(Math.abs(seen.width - viewport.width), `the page is ${seen.width}px wide`).toBeLessThanOrEqual(1);
  expect(seen.scale).toBeCloseTo(deviceScaleFactor, 3);
  expect(seen.agent).toBe(userAgent);
  expect(seen.agent).toMatch(/Mobile/);
  expect(seen.touchEvents, 'the page has no touch events').toBe(true);
  // The engine, from the page's own point of view — not just the project's name.
  if (browserName === 'webkit') {
    expect(seen.vendor).toBe('Apple Computer, Inc.');
    expect(seen.chrome, 'a Chromium page is answering as WebKit').toBe('undefined');
  }
  if (browserName === 'chromium') expect(seen.vendor).toBe('Google Inc.');
}

/** How far the page can be scrolled sideways. A phone page should not be at all. */
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A control the shopper must press is fully inside the screen's width. */
async function expectInsideTheScreen(page, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${what} has no box`).not.toBeNull();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

test.describe('the storefront on a phone', () => {
  test('home → a category → a product, by tapping, with every page inside the screen', async ({
    page,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    // HOME.
    await page.goto('/');
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(main.getByRole('heading', { name: /new arrivals/i })).toBeVisible();
    expect(await sideways(page), 'the home page scrolls sideways').toBeLessThanOrEqual(1);

    // The phone header: the search field of the wide layout is not shown, and
    // the controls a shopper needs are on the screen.
    await expect(page.locator('header #header-search')).toBeHidden();
    await expectInsideTheScreen(page, page.locator('header').getByRole('link', { name: 'Search products', exact: true }), 'the search icon');
    await expectInsideTheScreen(page, page.locator('header').getByRole('button', { name: /^sign in$/i }), 'Sign in');

    // The home page's own product cards fit: none is wider than the screen.
    const homeCards = main.locator('a[href^="/products/"]');
    await expect(homeCards.first()).toBeVisible();
    await expectInsideTheScreen(page, homeCards.first(), 'the first product card');

    // A CATEGORY, from its tile.
    const categories = main.locator('section', { has: page.getByRole('heading', { name: 'Shop by category' }) });
    const tile = categories.locator('a[href^="/products?category="]').first();
    await expect(tile).toBeVisible();
    const categoryName = (await tile.locator('span span').first().innerText()).trim();
    const categoryHref = await tile.getAttribute('href');
    expect(categoryName.length).toBeGreaterThan(0);

    await tile.tap();
    await expect(page).toHaveURL(new RegExp(`${categoryHref.replace(/[?]/g, '\\?')}$`));
    await settled(page);

    // The listing is that category's: products are shown, and they fit.
    const listed = main.locator('a[href^="/products/"]');
    await expect(listed.first()).toBeVisible();
    await expect(main).toContainText(/₹\s?[\d,]+/);
    await expectInsideTheScreen(page, listed.first(), 'the first listed product');
    // The catalogue's own controls are reachable on a phone.
    await expectInsideTheScreen(page, main.locator('#catalog-search'), 'the catalogue search field');
    expect(await sideways(page), 'the category listing scrolls sideways').toBeLessThanOrEqual(1);

    // A PRODUCT, from the listing.
    const product = listed.filter({ hasText: /\S/ }).first();
    const productHref = await product.getAttribute('href');
    await product.tap();
    await expect(page).toHaveURL(new RegExp(`${productHref}$`));
    await settled(page);

    const heading = main.getByRole('heading', { level: 1 }).first();
    await expect(heading).toBeVisible();
    await expect(heading).not.toHaveText(/^all products$/i);
    await expect(main).toContainText(/₹\s?[\d,]+/);

    // What a shopper presses on a product page is on the screen and usable.
    const quantity = main.getByLabel(/^quantity$/i);
    const addToCart = main.getByRole('button', { name: /^add to cart$/i });
    await expect(quantity).toBeVisible();
    await expect(addToCart).toBeVisible();
    await expectInsideTheScreen(page, quantity, 'the quantity box');
    await expectInsideTheScreen(page, addToCart, 'Add to cart');
    expect(await sideways(page), 'the product page scrolls sideways').toBeLessThanOrEqual(1);

    page.expectClean();
  });
});
