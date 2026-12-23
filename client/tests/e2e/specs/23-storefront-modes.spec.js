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
    for (const name of ['Home', 'Products', 'Categories', 'Orders', 'Saved', 'Account']) {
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
    // Shopping only: a Customer is invited neither to sell nor to the affiliate programme.
    await expect(menu.getByRole('link', { name: /^sell/i })).toHaveCount(0);
    await expect(menu.getByRole('link', { name: /^affiliate/i })).toHaveCount(0);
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
    await expect(page.getByRole('heading', { level: 1, name: 'Khirana Mart home' })).toBeAttached();
    await expect(page.getByRole('heading', { name: 'Shop by category' })).toBeVisible();
    await expect(page.locator('#main-content a[href^="/products/"]').first()).toBeVisible();

    // Home carries no search of its own: the header's is the one search.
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

    // The old hero is gone: the page opens with the Home banners, under a heading only screen readers announce.
    await expect(page.getByRole('heading', { level: 1, name: 'Wholesale home' })).toHaveCount(1);
    await expect(page.getByText(/source in bulk/i)).toHaveCount(0);
    // A business buyer still starts a request from the Home.
    await expect(page.locator('#main-content').getByRole('link', { name: 'Start an RFQ' })).toHaveAttribute(
      'href',
      '/b2b/rfqs/new',
    );
    await expect(page.getByRole('heading', { name: 'Wholesale listings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Wholesale categories' })).toBeVisible();

    // The Home carries no search of its own; in B2B mode the header's searches wholesale.
    await expect(page.locator('#main-content').getByRole('search')).toHaveCount(0);
    await page.locator('header #header-search').fill('Heavy Grinder');
    await page.locator('header').getByRole('button', { name: 'Search products', exact: true }).click();
    await expect(page).toHaveURL(/\/b2b\/products\?q=Heavy(\+|%20)Grinder$/);
    await settled(page);
    // The URL moves before the catalogue has rendered; wait for the page itself,
    // not the one it replaces (which can list the same product too).
    await expect(page.getByRole('heading', { level: 1, name: 'Wholesale catalogue' })).toBeVisible();
    await expect(page.getByRole('link', { name: WHOLESALE_PRODUCT })).toBeVisible();
    page.expectClean();
  });

  test('a wholesale card shows the listing’s own terms and leads into an RFQ', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b/products?q=Heavy%20Grinder');

    // The retail listing's commerce card, carrying the listing's own terms: the
    // name links to the listing, Quick view is its one button, and "Request a
    // quote" — where retail has Add to cart — leads into the RFQ form.
    const name = page.getByRole('link', { name: WHOLESALE_PRODUCT });
    const card = page.locator('#main-content article', { has: name });
    await expect(name).toHaveAttribute('href', /^\/b2b\/products\/[0-9a-f]{24}$/);
    await expect(card).toContainText('₹5,899.00');
    await expect(card).toContainText(/MOQ\s*5\b/i);
    await expect(card).toContainText(/Lead time\s*10 days/i);
    await expect(card).toContainText(/made to order/i);
    await expect(card.getByRole('button')).toHaveCount(1);
    await expect(card.getByRole('button', { name: /^quick view: cutmaster 1200w heavy grinder/i })).toHaveCount(1);
    await expect(card.getByRole('link', { name: /^request a quote$/i })).toHaveAttribute(
      'href',
      /^\/b2b\/rfqs\/new\?productId=[0-9a-f]{24}$/,
    );

    // The listing itself still offers it, as it always has.
    await name.click();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await settled(page);
    await expect(page.getByRole('link', { name: /request a quote/i })).toBeVisible();
    page.expectClean();
  });

  test('a wholesale quick view shows the listing’s terms and closes back to its button', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b/products?q=Heavy%20Grinder');

    const opener = page.getByRole('button', { name: /^quick view: cutmaster 1200w heavy grinder/i });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: WHOLESALE_PRODUCT });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('₹5,899.00');
    await expect(dialog).toContainText(/Minimum order\s*5\b/i);
    await expect(dialog).toContainText(/Lead time\s*10 days/i);
    await expect(dialog.getByRole('link', { name: /^request a quote$/i })).toHaveAttribute(
      'href',
      /^\/b2b\/rfqs\/new\?productId=[0-9a-f]{24}$/,
    );
    await expect(dialog.getByRole('link', { name: /view details/i })).toHaveAttribute(
      'href',
      /^\/b2b\/products\/[0-9a-f]{24}$/,
    );

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    page.expectClean();
  });

  test('wholesale filters open in the drawer, apply on "Apply filters" only, and show as chips', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b/products');

    // No permanent sidebar: the filters live behind the toolbar's button.
    await expect(page.getByRole('radiogroup', { name: 'Category' })).toHaveCount(0);
    const filters = page.getByRole('button', { name: /^filters/i });
    // Opened from the keyboard, because what is checked below is the keyboard's
    // contract: the drawer hands focus back to where it was taken from. A
    // pointer press does not put focus on a button in every browser — WebKit
    // leaves it on the page — so a click here would test the browser, not this.
    await filters.focus();
    await expect(filters).toBeFocused();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Filters' });
    await expect(drawer).toBeVisible();

    // A draft: closing without applying changes nothing.
    await drawer.getByText('Ready stock only').click();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(page).not.toHaveURL(/ready=/);
    await expect(filters).toBeFocused();

    await filters.click();
    await drawer.getByText('Ready stock only').click();
    await drawer.getByRole('button', { name: 'Apply filters' }).click();
    await expect(page).toHaveURL(/[?&]ready=true/);
    await settled(page);
    await expect(page.getByRole('button', { name: 'Filters, 1 active' })).toBeVisible();
    await page.getByRole('button', { name: 'Remove filter Ready stock' }).click();
    await expect(page).not.toHaveURL(/ready=/);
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

    // A request and its quotation are one conversation, so they are one list,
    // filtered by where each stands; comparison keeps its own tab.
    for (const [name, key] of [
      ['Requests', 'rfqs'],
      ['Compare', 'compare'],
    ]) {
      await tabs.getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/b2b\\?tab=${key}$`));
      await settled(page);
      await expect(tabs.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { level: 1, name: 'Procurement' })).toBeVisible();
    }

    // The tabs that became filters still resolve, to the filter that answers the same question.
    for (const [key, target] of [
      ['counter', /\/b2b\?tab=rfqs&view=negotiating$/],
      ['accepted', /\/b2b\?tab=rfqs&view=accepted$/],
      ['quotations', /\/b2b\?tab=rfqs$/],
    ]) {
      await open(page, `/b2b?tab=${key}`);
      await expect(page).toHaveURL(target);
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
