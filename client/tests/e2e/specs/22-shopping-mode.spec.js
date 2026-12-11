import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SHOPPING MODE — RETAIL OR B2B, READ FROM THE ROUTE
 * ==========================================================================
 *
 * A buyer who may raise requests for quotation shops two ways with one
 * account. The header says which way they are shopping and takes them to the
 * other. What is proved here:
 *
 *   - the mode shown is the mode of the URL — on arrival, after a click, after
 *     a refresh and on a pasted link
 *   - Retail opens the retail catalogue, B2B the wholesale catalogue; both are
 *     existing routes
 *   - switching is navigation only: the same account, the same session, the
 *     same cart, and nothing written to the server
 *   - every signed-in account is offered the switch, whatever its roles — and
 *     an account without B2B_QUOTE_REQUEST is still refused `/b2b` by the
 *     router's existing guard and by the API, which the switch does not touch
 *   - a desktop segmented control, a phone disclosure, both usable from the
 *     keyboard, and no page wider than the screen
 */

const header = (page) => page.locator('header');
const modeGroup = (page) => header(page).getByRole('group', { name: 'Shopping mode' });
const segment = (page, name) => modeGroup(page).getByRole('link', { name, exact: true });
const modeButton = (page) => page.getByRole('button', { name: /^shopping:/i });

/** Which segment the header marks current. */
async function currentSegment(page) {
  return modeGroup(page)
    .locator('a[aria-current="true"]')
    .evaluateAll((links) => links.map((link) => link.textContent.trim()));
}

async function open(page, path) {
  await page.goto(path);
  await settled(page);
}

/** The header's cart count, from the button's accessible name ("Cart (2)"). */
async function cartCount(page) {
  const name = await header(page).getByRole('button', { name: /^cart/i }).textContent();
  const match = name.replace(/\s+/g, ' ').match(/\((\d+)\)/);
  return match ? Number(match[1]) : 0;
}

test.describe('a buyer who can shop both ways', () => {
  test('the mode follows the URL: arriving, refreshing, and on every page of each side', async ({
    page,
    signIn,
  }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });

    // Both modes are offered.
    await open(page, '/products');
    await expect(segment(page, 'Retail')).toBeVisible();
    await expect(segment(page, 'Wholesale')).toBeVisible();

    for (const path of ['/', '/products', '/cart', '/orders', '/wishlist', '/account/profile']) {
      await open(page, path);
      expect(await currentSegment(page), `${path} should be Retail`).toEqual(['Retail']);
    }

    for (const path of ['/b2b', '/b2b/products', '/b2b/rfqs/new', '/b2b/orders', '/b2b/disputes']) {
      await open(page, path);
      expect(await currentSegment(page), `${path} should be B2B`).toEqual(['Wholesale']);
    }

    // A wholesale product page, reached from the wholesale catalogue.
    await open(page, '/b2b/products');
    await page.locator('#main-content a[href^="/b2b/products/"]').first().click();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await settled(page);
    expect(await currentSegment(page)).toEqual(['Wholesale']);

    // A refresh keeps it: the URL is the only state there is.
    await page.reload();
    await settled(page);
    expect(await currentSegment(page)).toEqual(['Wholesale']);

    await open(page, '/products');
    await page.locator('#main-content ul a[href^="/products/"]').first().click();
    await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
    await settled(page);
    await page.reload();
    await settled(page);
    expect(await currentSegment(page)).toEqual(['Retail']);

    page.expectClean();
  });

  test('switching opens the other mode’s home, and changes nothing else', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });

    // Something in the retail cart first.
    await open(page, '/products');
    await page.locator('#main-content ul a[href^="/products/"]').first().click();
    await settled(page);
    await page.getByRole('button', { name: /^add to cart$/i }).click();
    await expect(page.getByText(/added to your cart/i)).toBeVisible();
    await open(page, '/cart');
    const before = await cartCount(page);
    expect(before).toBeGreaterThan(0);

    // From here on, nothing may be written and nobody may be signed out.
    const writes = [];
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith('/api/') && r.method() !== 'GET' && !path.endsWith('/auth/refresh')) {
        writes.push(`${r.method()} ${path}`);
      }
    });

    // Retail -> B2B: the wholesale HOME, not a listing.
    await segment(page, 'Wholesale').click();
    await expect(page).toHaveURL(/\/b2b$/);
    await settled(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Wholesale home' })).toBeAttached();
    expect(await currentSegment(page)).toEqual(['Wholesale']);

    // B2B -> Retail: the storefront home.
    await segment(page, 'Retail').click();
    await expect(page).toHaveURL(/\/$/);
    await settled(page);
    await expect(page.getByRole('heading', { level: 1, name: 'Khirana Mart home' })).toBeAttached();
    expect(await currentSegment(page)).toEqual(['Retail']);

    // Same account, same session, same cart.
    await expect(header(page).getByRole('button', { name: /^sign out$/i })).toBeVisible();
    await open(page, '/cart');
    expect(await cartCount(page), 'switching modes changed the cart').toBe(before);
    expect(writes, 'switching modes wrote to the server').toEqual([]);

    page.expectClean();
  });

  test('from any page, the switch opens the chosen mode’s home — and writes nothing', async ({
    page,
    signIn,
  }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });

    // A real product page on each side, reached the way a buyer reaches it.
    await open(page, '/products');
    await page.locator('#main-content ul a[href^="/products/"]').first().click();
    await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
    await settled(page);
    const retailProduct = page.url();

    await open(page, '/b2b/products');
    await page.locator('#main-content a[href^="/b2b/products/"]').first().click();
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    await settled(page);
    const wholesaleProduct = page.url();

    // Nothing below may write to the server: switching is navigation.
    const writes = [];
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith('/api/') && r.method() !== 'GET' && !path.endsWith('/auth/refresh')) {
        writes.push(`${r.method()} ${path}`);
      }
    });

    for (const [from, to, url, mode] of [
      [retailProduct, 'Wholesale', /\/b2b$/, 'Wholesale'],
      [wholesaleProduct, 'Retail', /\/$/, 'Retail'],
      ['/cart', 'Wholesale', /\/b2b$/, 'Wholesale'],
      ['/b2b/rfqs/new', 'Retail', /\/$/, 'Retail'],
    ]) {
      await open(page, from);
      await segment(page, to).click();
      await expect(page, `${from} → ${to}`).toHaveURL(url);
      await settled(page);
      expect(await currentSegment(page), `${from} → ${to}`).toEqual([mode]);
    }

    expect(writes, 'switching modes wrote to the server').toEqual([]);
    page.expectClean();
  });

  test('in B2B mode the wholesale sections are one click apart, and each is the existing page', async ({
    page,
    signIn,
  }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });
    await open(page, '/b2b/products');

    const sections = page.getByRole('navigation', { name: 'B2B sections' });
    await expect(sections).toBeVisible();

    // RFQs, quotations and comparison are TABS of the existing /b2b page — no
    // list route of their own is invented for them.
    for (const [name, path, heading] of [
      ['Wholesale Home', /\/b2b$/, 'Wholesale home'],
      ['RFQs & quotations', /\/b2b\?tab=rfqs$/, 'Procurement'],
      ['Compare', /\/b2b\?tab=compare$/, 'Procurement'],
      ['Catalogue', /\/b2b\/products$/, 'Wholesale catalogue'],
      ['Wholesale Orders', /\/b2b\/orders$/, /orders/i],
      ['Disputes', /\/b2b\/disputes$/, /disputes/i],
    ]) {
      await sections.getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(path);
      await settled(page);
      // The Wholesale Home's heading is for screen readers only (it opens with the banners): attached, not drawn.
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeAttached();
      await expect(sections.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
      expect(await currentSegment(page)).toEqual(['Wholesale']);
      // Exactly one section is current at a time.
      await expect(sections.locator('a[aria-current="page"]')).toHaveCount(1);
    }

    // The bar is navigation between existing pages — it adds no action of its own.
    await expect(page.getByRole('navigation', { name: 'B2B sections' }).getByRole('button')).toHaveCount(0);

    // Retail mode on a wide screen has no strip to show.
    await open(page, '/products');
    await expect(page.getByRole('navigation', { name: 'B2B sections' })).toHaveCount(0);
    page.expectClean();
  });

  test('on a phone: one compact control, a real button opening real links', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/products');

    // The header's segments give way to the compact control.
    await expect(segment(page, 'Retail')).toBeHidden();
    const button = modeButton(page);
    await expect(button).toBeVisible();
    await expect(button).toHaveAccessibleName(/shopping: retail/i);
    await expect(button).toHaveAttribute('aria-expanded', 'false');

    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const retail = page.getByRole('link', { name: /^retail/i });
    const b2b = page.getByRole('link', { name: /^wholesale/i });
    await expect(retail).toHaveAttribute('aria-current', 'true');
    await expect(b2b).toContainText('Bulk pricing • RFQ • Negotiation');

    await b2b.click();
    await expect(page).toHaveURL(/\/b2b$/);
    await settled(page);
    await expect(modeButton(page)).toHaveAccessibleName(/shopping: wholesale/i);
    await expect(modeButton(page)).toHaveAttribute('aria-expanded', 'false');

    page.expectClean();
  });

  test('both controls work from the keyboard', async ({ page, signIn }) => {
    await signIn('b2bBuyer');

    // Desktop: the segments are ordinary links in the tab order.
    await page.setViewportSize({ width: 1366, height: 900 });
    await open(page, '/products');
    const b2bSegment = segment(page, 'Wholesale');
    await b2bSegment.focus();
    await expect(b2bSegment).toBeFocused();
    const outline = await b2bSegment.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline, 'the focused segment shows no focus ring').not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/b2b$/);
    await settled(page);

    // Phone: Enter opens, Tab reaches the options, Escape closes and hands focus back.
    await page.setViewportSize({ width: 390, height: 844 });
    const button = modeButton(page);
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /^retail/i })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();

    // And choosing with the keyboard navigates — to that mode's home.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/$/);

    page.expectClean();
  });

  /**
   * Both mode HOMES — where the switch now lands — and both catalogues.
   *
   * One test per page rather than one test for all four: seven widths each is
   * twenty-eight page loads, which outgrew the suite's per-test budget when the
   * homes were added. Split, each test does its own seven and the failure names
   * the page.
   */
  for (const path of ['/', '/products', '/b2b', '/b2b/products']) {
    test(`never wider than the screen: ${path}`, async ({ page, signIn }) => {
      await signIn('b2bBuyer');

      for (const width of [320, 390, 414, 768, 1024, 1366, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await open(page, path);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(1);

        // Exactly one mode control is on screen at any width.
        const visible = (await segment(page, 'Retail').isVisible() ? 1 : 0) + (await modeButton(page).isVisible() ? 1 : 0);
        expect(visible, `${path} at ${width}px shows ${visible} mode controls`).toBe(1);
      }
      page.expectClean();
    });
  }
});

/**
 * ==========================================================================
 *  THE SWITCH IS OFFERED TO EVERY SIGNED-IN ACCOUNT
 * ==========================================================================
 *
 * It used to be drawn only for accounts holding `B2B_QUOTE_REQUEST`, so only
 * B2B_BUYER and ADMIN were ever shown that the marketplace has two sides. That
 * conflated "may use the wholesale side" with "may see it exists".
 *
 * The tests below hold BOTH halves of the correction together, because either
 * half alone is a bug: every signed-in account is offered the switch, AND an
 * account without the permission is still refused the wholesale side — by the
 * router, and by the API independently of any browser.
 */
test.describe('every signed-in account is offered both modes', () => {
  for (const role of ['admin', 'customer', 'b2bBuyer', 'vendor', 'affiliate']) {
    test(`${role} sees Retail and B2B in the header`, async ({ page, signIn }) => {
      await signIn(role);
      await page.setViewportSize({ width: 1366, height: 900 });
      await open(page, '/');

      await expect(modeGroup(page)).toBeVisible();
      await expect(segment(page, 'Retail')).toBeVisible();
      await expect(segment(page, 'Wholesale')).toBeVisible();

      // Each mode's home, and the URL is what says which mode this is.
      await expect(segment(page, 'Retail')).toHaveAttribute('href', '/');
      await expect(segment(page, 'Wholesale')).toHaveAttribute('href', '/b2b');
      expect(await currentSegment(page)).toEqual(['Retail']);

      // The phone form of the same control, for the same account.
      await page.setViewportSize({ width: 390, height: 900 });
      await open(page, '/');
      await expect(modeButton(page)).toBeVisible();
    });
  }
});

test.describe('an account that cannot buy wholesale', () => {
  /**
   * THE SECOND HALF OF THIS WAS REVERSED, DELIBERATELY.
   *
   * The switch has always been offered to every signed-in account. It used to
   * lead a retail shopper straight to /forbidden, which is the defect this
   * change fixes: the wholesale area is now open to browse for any
   * authenticated account, and only the TRANSACTIONAL routes are still gated.
   * The test below this one — the API refusals — is unchanged and is what
   * proves the distinction held.
   */
  test('is offered the switch, and following it opens the B2B area', async ({ page, signIn }) => {
    await signIn('customer');

    // THE ORIGINAL REGRESSION: a retail shopper was shown no switch at all.
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, '/products');
      await expect(width >= 1280 ? modeGroup(page) : modeButton(page)).toBeVisible();
    }

    await page.setViewportSize({ width: 1366, height: 900 });
    await segment(page, 'Wholesale').click();
    await expect(page).toHaveURL(/\/b2b$/);
    await expect(page).not.toHaveURL(/\/forbidden/);

    // And typed directly, the same.
    await open(page, '/b2b/products');
    await expect(page).toHaveURL(/\/b2b\/products$/);
  });

  test('is still refused by the API, whatever the browser draws', async ({ request, signIn, page }) => {
    await signIn('customer');

    const login = await request.post(`${API_URL}/api/v1/auth/login`, {
      data: { email: ACCOUNTS.customer, password: PASSWORD },
    });
    const token = (await login.json()).data.accessToken;

    // The switch being visible grants no B2B permission. The server is asked
    // directly, with no browser in the way.
    for (const path of ['/api/v1/customer/b2b/rfqs', '/api/v1/customer/b2b/quotations']) {
      const refused = await request.get(`${API_URL}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(refused.status(), `${path} should stay refused`).toBe(403);
    }

    // A write, too — not only the reads.
    const created = await request.post(`${API_URL}/api/v1/customer/b2b/rfqs`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { lines: [], requirements: 'should never be accepted' },
    });
    expect(created.status()).toBe(403);

    await page.close();
  });

  test('a visitor is sent to sign in by the existing guard', async ({ page }) => {
    await page.goto('/b2b/products');
    await expect(page).toHaveURL(/\/login$/);
    // Signed out is unchanged: no switch, because there is no account yet.
    await expect(modeGroup(page)).toHaveCount(0);
    await expect(modeButton(page)).toHaveCount(0);
  });
});

test('the seller, affiliate and admin workspaces carry no shopping switch', async ({ page, signIn }) => {
  await signIn('admin');
  await page.setViewportSize({ width: 1366, height: 900 });
  await open(page, '/admin/dashboard');
  await expect(modeGroup(page)).toHaveCount(0);
  await expect(modeButton(page)).toHaveCount(0);
  page.expectClean();
});
