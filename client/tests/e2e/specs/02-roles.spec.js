import { test, expect, expectRendered, settled, ACCOUNTS, PASSWORD } from '../fixtures.mjs';

/**
 * Every gated route, opened by the role that owns it.
 *
 * WHAT THIS CATCHES THAT THE BACKEND SUITE CANNOT
 * -----------------------------------------------
 * A route whose lazily-imported chunk fails to load renders the router's error
 * boundary and nothing else. The API is perfectly healthy while that happens —
 * this project has already shipped exactly that defect and found it by hand.
 * Sixty-four routes and no automated check was the largest verification gap in
 * the repository.
 *
 * So each route is opened as its real owner and judged on four things: the
 * chunk loaded, something rendered, the console stayed quiet, and no API call
 * behind the page failed. Deeper interaction lives in the journey specs; this
 * is the net that catches a whole page disappearing.
 */

/** Sign in inside a dedicated context, and hand the page to the body. */
async function asRole(browser, role, body) {
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  const networkFailures = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Download the React DevTools|\[vite\] connect|Failed to load resource: the server responded with a status of \d+/i.test(t)) return;
    consoleErrors.push(t);
  });
  page.on('pageerror', (e) => consoleErrors.push(`uncaught: ${e.message}`));
  page.on('response', (r) => {
    if (!r.url().includes('/api/')) return;
    if (r.status() < 400) return;
    if (/\/auth\/refresh$/.test(r.url()) && r.status() === 401) return;
    networkFailures.push(`${r.request().method()} ${r.url()} — HTTP ${r.status()}`);
  });

  try {
    await page.goto('/login');
    await expect(page.getByLabel(/email/i), 'the login form never rendered').toBeVisible({ timeout: 30_000 });
    await page.getByLabel(/email/i).fill(ACCOUNTS[role]);
    await page.locator('input[name="password"]').fill(PASSWORD);
    await page.locator('form').getByRole('button', { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });

    await body(page, { consoleErrors, networkFailures });
  } finally {
    await context.close();
  }
}

/** Open a route as a role and judge it on the four browser-only questions. */
function routeSuite(role, routes) {
  for (const [name, path] of routes) {
    test(`${role}: ${name} (${path})`, async ({ browser }) => {
      await asRole(browser, role, async (page, recorders) => {
        await page.goto(path);
        await settled(page);

        await expect(page, `${path} redirected away — the role lacks access`).toHaveURL(
          new RegExp(path.split('?')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        );
        await expectRendered(page);

        expect(recorders.consoleErrors, `console errors on ${path}:\n${recorders.consoleErrors.join('\n')}`).toEqual([]);
        expect(recorders.networkFailures, `failed API calls on ${path}:\n${recorders.networkFailures.join('\n')}`).toEqual([]);
      });
    });
  }
}

test.describe('customer routes', () => {
  routeSuite('customer', [
    ['dashboard', '/dashboard'],
    ['cart', '/cart'],
    ['orders', '/orders'],
    ['wishlist', '/wishlist'],
    ['profile', '/account/profile'],
    ['addresses', '/account/addresses'],
    ['notifications', '/account/notifications'],
  ]);
});

test.describe('vendor routes', () => {
  routeSuite('vendor', [
    ['seller account', '/vendor'],
    ['dashboard', '/vendor/dashboard'],
    ['products', '/vendor/products'],
    ['new product', '/vendor/products/new'],
    ['inventory', '/vendor/inventory'],
    ['B2B orders', '/vendor/b2b/orders'],
    ['B2B RFQs', '/vendor/b2b/rfqs'],
    ['B2B disputes', '/vendor/b2b/disputes'],
    ['settlements', '/vendor/settlements'],
    // The pay-per-click screens were retired; these are what replaced them.
    ['placement auctions', '/vendor/ad-auctions'],
    ['won placements', '/vendor/ad-bookings'],
  ]);
});

test.describe('B2B buyer routes', () => {
  routeSuite('b2bBuyer', [
    ['procurement', '/b2b'],
    ['RFQs', '/b2b/rfqs'],
    ['new RFQ', '/b2b/rfqs/new'],
    ['orders', '/b2b/orders'],
    ['disputes', '/b2b/disputes'],
  ]);
});

test.describe('affiliate routes', () => {
  routeSuite('affiliate', [
    ['dashboard', '/affiliate'],
    ['commissions', '/affiliate/commissions'],
    ['payouts', '/affiliate/payouts'],
  ]);
});

test.describe('admin routes', () => {
  routeSuite('admin', [
    ['console', '/admin'],
    ['dashboard', '/admin/dashboard'],
    ['users', '/admin/users'],
    ['sellers', '/admin/sellers'],
    ['products', '/admin/products'],
    ['orders', '/admin/orders'],
    ['inventory', '/admin/inventory'],
    ['disputes', '/admin/disputes'],
    ['B2B oversight', '/admin/b2b'],
    ['settlements', '/admin/settlements'],
    ['payouts', '/admin/payouts'],
    ['reconciliation', '/admin/reconciliation'],
    ['ads', '/admin/ads'],
    ['audit log', '/admin/audit'],
    ['notification templates', '/admin/notification-templates'],
    ['notification delivery', '/admin/notification-delivery'],
    ['settings', '/admin/settings'],
  ]);
});

test.describe('routes that redirect on purpose', () => {
  /**
   * `/vendor/payouts` is a declared `<Navigate>` to the settlements screen —
   * a seller's earnings and their payouts are one page. Asserted so that
   * removing the redirect is a visible decision rather than a silent 404.
   */
  test('vendor: /vendor/payouts redirects to settlements', async ({ browser }) => {
    await asRole(browser, 'vendor', async (page) => {
      await page.goto('/vendor/payouts');
      await settled(page);
      await expect(page).toHaveURL(/\/vendor\/settlements/);
      await expectRendered(page);
    });
  });
});

test.describe('checkout, with something in the cart', () => {
  /**
   * Visiting /checkout with an empty cart is a legitimate 400 — the API says
   * "Your cart is empty" and the page shows an empty state. To test the screen
   * that matters, put something in the cart first, the way a person would.
   */
  test('customer: adds a product and reaches checkout', async ({ browser }) => {
    await asRole(browser, 'customer', async (page, recorders) => {
      await page.goto('/products');
      await settled(page);

      await page.locator('a[href^="/products/"]').first().click();
      await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}/);
      await settled(page);

      /**
       * The page must show the product it is about before it can sell it.
       * E2E-3 was a detail page with a working Add to cart button and no
       * product behind it; asserting the name here means the id the button
       * sends came from somewhere real.
       */
      await expect(
        page.getByRole('heading', { level: 1 }),
        'the product page has no title — its data never arrived',
      ).not.toHaveText('');

      const addToCart = page.getByRole('button', { name: /add to cart|add to basket/i }).first();
      await expect(addToCart, 'the product page offers no way to buy').toBeVisible();
      await addToCart.click();

      // The app confirms in place; wait for that rather than for a fixed delay.
      await expect(page.getByText(/added to your cart/i), 'adding to the cart was refused').toBeVisible({
        timeout: 15_000,
      });

      await page.goto('/cart');
      await settled(page);
      await expect(page.locator('body'), 'the cart is still empty after adding').not.toContainText(
        /your cart is empty/i,
      );

      await page.goto('/checkout');
      await settled(page);
      const checkout = await expectRendered(page);
      // Checkout reached with a real cart behind it, not the empty-cart state.
      expect(checkout, 'checkout showed the empty-cart state').not.toMatch(/your cart is empty/i);

      expect(recorders.consoleErrors, recorders.consoleErrors.join(' | ')).toEqual([]);
      expect(recorders.networkFailures, recorders.networkFailures.join(' | ')).toEqual([]);
    });
  });
});

test.describe('the signed-in shell fits a phone', () => {
  /**
   * The harder half of E2E-2. Signed out the navbar carries two links; signed
   * in it carries ten, plus a name, role badges, a bell, a cart and a sign-out
   * button. If the row is going to force the page sideways, it does it here.
   *
   * Checked on a page with its own wide content — the vendor catalogue is a
   * table — so this covers the shell and what it wraps, not just the shell.
   */
  for (const [role, path] of [
    ['customer', '/orders'],
    ['vendor', '/vendor/products'],
    ['admin', '/admin/dashboard'],
  ]) {
    test(`${role}: ${path} does not scroll sideways at 390px`, async ({ browser }) => {
      await asRole(browser, role, async (page) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(path);
        await settled(page);

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${path} overflows a 390px viewport by ${overflow}px`).toBeLessThanOrEqual(1);
      });
    });
  }
});

test.describe('role boundaries hold in the browser', () => {
  test('a customer cannot open the admin console', async ({ browser }) => {
    await asRole(browser, 'customer', async (page) => {
      await page.goto('/admin/users');
      await settled(page);

      // Either bounced to the forbidden page or away from /admin — never the
      // admin screen itself.
      const text = await page.locator('body').innerText();
      const stillOnAdmin = /\/admin\/users/.test(page.url());
      expect(
        !stillOnAdmin || /forbidden|not allowed|permission/i.test(text),
        'a customer reached the admin user list',
      ).toBe(true);
    });
  });

  test('a customer cannot open the vendor console', async ({ browser }) => {
    await asRole(browser, 'customer', async (page) => {
      await page.goto('/vendor/products');
      await settled(page);

      const text = await page.locator('body').innerText();
      const stillThere = /\/vendor\/products/.test(page.url());
      expect(
        !stillThere || /forbidden|not allowed|permission|not registered/i.test(text),
        'a customer reached the vendor catalogue',
      ).toBe(true);
    });
  });
});
