import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  RETAIL IS A STOREFRONT, B2B IS A PROCUREMENT PORTAL
 * ==========================================================================
 *
 * One marketplace, one account, two ways of buying — and the two must look and
 * behave like different experiences. What is proved here, through the real
 * pages against the real API:
 *
 *   RETAIL
 *   - the header leads with shopping (Home, Products, Orders, Saved, Account);
 *     workspaces sit behind one "Workspaces" button that is a real disclosure
 *   - the home page reads as a storefront, and its search reaches the catalogue
 *
 *   B2B
 *   - /b2b is a sourcing home: search, Request a quote, categories, listings
 *   - the wholesale card and page show the listing's own terms: wholesale
 *     price, MOQ, lead time — nothing invented
 *   - the quantity chosen on a product page is carried into the existing RFQ
 *     form, and a quantity below MOQ is flagged, not blocked
 *   - the procurement tabs are links on the existing /b2b route
 *
 *   BOTH
 *   - neither page scrolls sideways at any of eight widths
 */

const WHOLESALE_PRODUCT = /CutMaster 1200W Heavy Grinder/i;

async function open(page, path) {
  await page.goto(path);
  await settled(page);
}

const header = (page) => page.locator('header');

test.describe('retail: a customer storefront', () => {
  test('the header leads with shopping; workspaces are one disclosure away', async ({ page, signIn }) => {
    await signIn('customer');
    await page.setViewportSize({ width: 1366, height: 900 });
    await open(page, '/');

    const main = header(page).locator('nav').first();
    for (const name of ['Home', 'Products', 'Orders', 'Saved', 'Account']) {
      await expect(main.getByRole('link', { name, exact: true })).toBeVisible();
    }
    // Workspace links are not in the shopping row.
    for (const name of ['Dashboard', 'Sell', 'Affiliate', 'Console']) {
      await expect(header(page).getByRole('link', { name, exact: true })).toHaveCount(0);
    }

    const button = header(page).getByRole('button', { name: /^workspaces/i });
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const menu = page.getByRole('navigation', { name: 'Workspaces' });
    await expect(menu.getByRole('link', { name: /^dashboard/i })).toBeVisible();
    await expect(menu.getByRole('link', { name: /^sell/i })).toBeVisible();
    // A retail customer cannot raise RFQs, so Procurement is not offered.
    await expect(menu.getByRole('link', { name: /^procurement/i })).toHaveCount(0);

    // Escape closes it and gives focus back to the button.
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();

    // And a customer is shown no B2B bar and no mode switch.
    await expect(page.getByRole('navigation', { name: 'B2B sections' })).toHaveCount(0);
    page.expectClean();
  });

  test('the home page is a storefront: search, categories, products', async ({ page }) => {
    await open(page, '/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/add it to your cart/i);
    await expect(page.getByRole('heading', { name: 'Shop by category' })).toBeVisible();
    await expect(page.locator('#main-content a[href^="/products/"]').first()).toBeVisible();

    // The hero carries no search of its own: the header's is the one search.
    await expect(page.locator('#main-content').getByRole('search')).toHaveCount(0);
    await page.locator('header #header-search').fill('Drill');
    await page.locator('header').getByRole('button', { name: 'Search products', exact: true }).click();
    await expect(page).toHaveURL(/\/products\?q=Drill$/);
    page.expectClean();
  });
});

test.describe('B2B: a wholesale procurement portal', () => {
  test('/b2b is a sourcing home, and the header search goes to the wholesale catalogue', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });
    await open(page, '/b2b');

    await expect(page.getByRole('heading', { level: 1, name: /source in bulk/i })).toBeVisible();
    await expect(page.locator('#main-content').getByRole('link', { name: 'Request a quote', exact: true })).toHaveAttribute(
      'href',
      '/b2b/rfqs/new',
    );
    await expect(page.getByRole('heading', { name: 'Wholesale listings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Wholesale categories' })).toBeVisible();

    // The hero carries no search of its own; in B2B mode the header's searches wholesale.
    await expect(page.locator('#main-content').getByRole('search')).toHaveCount(0);
    await page.locator('header #header-search').fill('Heavy Grinder');
    await page.locator('header').getByRole('button', { name: 'Search products', exact: true }).click();
    await expect(page).toHaveURL(/\/b2b\/products\?q=Heavy(\+|%20)Grinder$/);
    await settled(page);
    await expect(page.getByRole('link', { name: WHOLESALE_PRODUCT })).toBeVisible();
    page.expectClean();
  });

  test('a wholesale card shows the listing’s own terms and leads into an RFQ', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b/products?q=Heavy%20Grinder');

    // The card is ONE link to the listing and carries no action of its own.
    const card = page.getByRole('link', { name: WHOLESALE_PRODUCT });
    await expect(card).toHaveAttribute('href', /^\/b2b\/products\/[0-9a-f]{24}$/);
    await expect(card).toContainText('₹5,899.00');
    await expect(card).toContainText(/MOQ\s*5\b/i);
    await expect(card).toContainText(/Lead time\s*10 days/i);
    await expect(card).toContainText(/made to order/i);
    await expect(card.getByRole('link')).toHaveCount(0);
    await expect(card.getByRole('button')).toHaveCount(0);

    // Requesting a quote lives on the listing itself, as it always has.
    await card.click();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await settled(page);
    await expect(page.getByRole('link', { name: /request a quote/i })).toBeVisible();
    page.expectClean();
  });

  test('the quantity chosen on the product page is carried into the RFQ form', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b/products?q=Heavy%20Grinder');
    await page.getByRole('link', { name: WHOLESALE_PRODUCT }).click();
    await settled(page);

    const quantity = page.getByLabel('Quantity', { exact: true });
    await expect(quantity).toHaveValue('5');

    // Below the MOQ: said plainly, and still allowed to ask.
    await quantity.fill('3');
    await expect(page.getByText(/below the supplier’s 5-/i)).toBeVisible();

    await quantity.fill('12');
    const quote = page.getByRole('link', { name: /request a quote/i });
    await expect(quote).toHaveAttribute('href', /productId=[0-9a-f]{24}&quantity=12$/);
    await quote.click();
    await expect(page).toHaveURL(/\/b2b\/rfqs\/new\?productId=[0-9a-f]{24}&quantity=12$/);
    await expect(page.getByLabel(/^quantity/i)).toHaveValue('12');
    page.expectClean();
  });

  test('the procurement tabs are links on the existing /b2b route', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b?tab=rfqs');
    const tabs = page.getByRole('navigation', { name: 'Procurement sections' });

    for (const [name, key] of [
      ['My requests', 'rfqs'],
      ['Quotations', 'quotations'],
      ['Counter-offers', 'counter'],
      ['Accepted', 'accepted'],
      ['Compare', 'compare'],
    ]) {
      await tabs.getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/b2b\\?tab=${key}$`));
      await settled(page);
      await expect(tabs.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { level: 1, name: 'Procurement' })).toBeVisible();
    }
    page.expectClean();
  });
});

test('both modes fit every screen, and the B2B sections stay reachable', async ({ page, signIn }) => {
  await signIn('b2bBuyer');

  for (const path of ['/', '/products', '/b2b', '/b2b/products', '/b2b?tab=rfqs', '/b2b/orders']) {
    for (const width of [320, 390, 414, 768, 1024, 1280, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, path);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(1);

      if (path.startsWith('/b2b')) {
        const sections = page.getByRole('navigation', { name: 'B2B sections' });
        await expect(sections, `${path} at ${width}px hides the B2B sections`).toBeVisible();
      }
    }
  }
  page.expectClean();
});
