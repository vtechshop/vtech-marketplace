import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  NO PERSON 1 PAGE SCROLLS SIDEWAYS, AT ANY WIDTH FROM 320px TO 1920px
 * ==========================================================================
 *
 * `08-header-layout` proves this for the HEADER, on one page, for seven kinds
 * of account. This proves it for the PAGES: the storefront, the cart and
 * checkout, the account screens, the wholesale wing and the admin console.
 *
 * The measurement is the one that matters to a reader on a phone:
 *
 *     document.documentElement.scrollWidth <= window.innerWidth
 *
 * and when it fails the test names the elements that are wider than the
 * screen, so the next person does not have to go looking.
 *
 * WHAT IS DELIBERATELY NOT ALLOWED AS A FIX: `overflow-x: hidden` on <html> or
 * <body>. It hides the symptom and takes the evidence with it — content that
 * runs off a phone is then simply unreachable rather than visibly wrong. The
 * first assertion in every test here is that neither element clips its own
 * horizontal overflow.
 */

const WIDTHS = [320, 375, 414, 768, 1024, 1280, 1440, 1920];

/** Measure the page at the current viewport. */
async function measure(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const overflow = root.scrollWidth - window.innerWidth;

    /** An element clipped by an ancestor that scrolls within the screen is fine. */
    const contained = (node) => {
      for (let el = node.parentElement; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflowX !== 'visible' && el.getBoundingClientRect().right <= window.innerWidth + 1) {
          return true;
        }
      }
      return false;
    };

    return {
      width: window.innerWidth,
      overflow,
      htmlOverflowX: getComputedStyle(root).overflowX,
      bodyOverflowX: getComputedStyle(document.body).overflowX,
      culprits:
        overflow > 1
          ? [...document.querySelectorAll('body *')]
              .filter(
                (el) => el.getBoundingClientRect().right > window.innerWidth + 1 && !contained(el),
              )
              .slice(0, 6)
              .map((el) => ({
                tag: el.tagName.toLowerCase(),
                className: String(el.className).slice(0, 80),
                text: el.textContent.trim().slice(0, 40),
                right: Math.round(el.getBoundingClientRect().right),
              }))
          : [],
    };
  });
}

/** Walk one path across every width, asserting the page fits. */
async function checkPath(page, path) {
  await page.setViewportSize({ width: WIDTHS.at(-1), height: 900 });
  await page.goto(path);
  await settled(page);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    // Let the layout — and the navbar's own measurement — settle.
    await page.waitForTimeout(150);

    const m = await measure(page);
    const at = `${path} at ${width}px`;

    expect
      .soft(m.htmlOverflowX, `${at}: <html> hides horizontal overflow instead of fitting`)
      .not.toMatch(/hidden|clip/);
    expect
      .soft(m.bodyOverflowX, `${at}: <body> hides horizontal overflow instead of fitting`)
      .not.toMatch(/hidden|clip/);
    expect
      .soft(
        m.overflow,
        `${at}: the page scrolls sideways by ${m.overflow}px — ${JSON.stringify(m.culprits)}`,
      )
      .toBeLessThanOrEqual(1);
  }
}

test('the storefront fits every screen, signed out', async ({ page }) => {
  for (const path of ['/', '/products', '/login', '/register']) {
    await checkPath(page, path);
  }

  // A product page, reached the way a visitor reaches it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/products');
  await settled(page);
  await page.locator('#main-content a[href^="/products/"]').first().click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
  await checkPath(page, new URL(page.url()).pathname);
});

test('the customer screens fit every screen', async ({ page, signIn }) => {
  await signIn('customer');

  for (const path of [
    '/dashboard',
    '/cart',
    '/checkout',
    '/orders',
    '/wishlist',
    '/account/profile',
    '/account/addresses',
    '/account/notifications',
  ]) {
    await checkPath(page, path);
  }
});

test('the wholesale screens fit every screen', async ({ page, signIn }) => {
  await signIn('b2bBuyer');

  for (const path of ['/b2b', '/b2b/products', '/b2b/rfqs', '/b2b/orders', '/b2b/disputes']) {
    await checkPath(page, path);
  }
});

test('the admin console fits every screen', async ({ page, signIn }) => {
  await signIn('admin');

  for (const path of [
    '/admin/dashboard',
    '/admin/users',
    '/admin/sellers',
    '/admin/products',
    '/admin/orders',
    '/admin/disputes',
    '/admin/settings',
    '/admin/notification-delivery',
  ]) {
    await checkPath(page, path);
  }
});
