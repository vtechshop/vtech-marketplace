import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ONE PRODUCT, TWO VIEWS — CROSSING BETWEEN THEM
 * ==========================================================================
 *
 * A product listed on both channels has a retail page and a wholesale page,
 * and they are the same record at the same id. These tests prove the link
 * between them goes to THAT product — not to a catalogue, not to a home page,
 * and not to a different product — and that it is offered only where the
 * counterpart actually exists.
 *
 *   - retail page of a dual-channel product → its wholesale page, same id
 *   - wholesale page of that product → its retail page, same id
 *   - a retail-only product offers no wholesale link
 *   - a wholesale-only product offers no retail link
 *   - EVERY signed-in account is offered the link, because wholesale browsing
 *     is now a base right — while the actions behind it stay refused
 *   - a signed-out visitor is not offered it, because the target needs a session
 *   - crossing writes nothing: no non-GET request is made
 */

const BOTH = /ProDrill 18V Cordless Drill/i;
const RETAIL_ONLY = /CutMaster 850W Angle Grinder/i;
const B2B_ONLY = /CutMaster 1200W Heavy Grinder/i;

const WHOLESALE_CTA = /view wholesale pricing/i;
const RETAIL_CTA = /view retail pricing/i;

async function open(page, path) {
  await page.goto(path);
  await settled(page);
}

/** Opens a product from a listing and returns its id, so "same product" can be asserted. */
async function openFromListing(page, listing, name, hrefPrefix) {
  await open(page, listing);
  await page.getByRole('link', { name }).first().click();
  await expect(page).toHaveURL(new RegExp(`${hrefPrefix}/[0-9a-f]{24}$`));
  await settled(page);
  // The URL moves before the product page has rendered; wait for its heading so
  // nothing below reads the listing it replaces.
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return page.url().match(/([0-9a-f]{24})$/)[1];
}

/** Records every non-GET API call made from now on. */
function recordWrites(page) {
  const writes = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && request.method() !== 'GET' && !path.endsWith('/auth/refresh')) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  return writes;
}

test.describe('a product listed on both channels', () => {
  test('retail page → the same product’s wholesale page, and back', async ({ page, signIn }) => {
    await signIn('b2bBuyer');

    const id = await openFromListing(page, '/products', BOTH, '/products');
    const writes = recordWrites(page);

    // Retail → wholesale, the same id.
    const toWholesale = page.getByRole('link', { name: WHOLESALE_CTA });
    await expect(toWholesale).toBeVisible();
    await expect(toWholesale).toHaveAttribute('href', `/b2b/products/${id}`);
    await toWholesale.click();
    await expect(page).toHaveURL(new RegExp(`/b2b/products/${id}$`));
    await settled(page);
    await expect(page.getByRole('heading', { level: 1, name: BOTH })).toBeVisible();

    // Wholesale → retail, the same id again.
    const toRetail = page.getByRole('link', { name: RETAIL_CTA });
    await expect(toRetail).toBeVisible();
    await expect(toRetail).toHaveAttribute('href', `/products/${id}`);
    await toRetail.click();
    await expect(page).toHaveURL(new RegExp(`/products/${id}$`));
    await settled(page);
    await expect(page.getByRole('heading', { level: 1, name: BOTH })).toBeVisible();

    // Crossing is navigation: nothing was written, and the buy action is untouched.
    expect(writes, 'crossing modes wrote to the server').toEqual([]);
    await expect(page.getByRole('button', { name: /^add to cart$/i })).toBeVisible();
    page.expectClean();
  });

  test('the link is keyboard reachable and shows focus', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    const id = await openFromListing(page, '/products', BOTH, '/products');
    // Arrive without a pointer: Chromium suppresses :focus-visible when the
    // last interaction was a click, which would hide a ring that a keyboard
    // user does get. Same convention as the mode switch's keyboard test.
    await open(page, `/products/${id}`);

    const link = page.getByRole('link', { name: WHOLESALE_CTA });
    await link.focus();
    await expect(link).toBeFocused();
    const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline, 'the focused cross-mode link shows no focus ring').not.toBe('none');

    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/b2b\/products\/[0-9a-f]{24}$/);
    page.expectClean();
  });

  /**
   * REVERSED DELIBERATELY.
   *
   * This asserted `toHaveCount(0)` while the whole wholesale wing sat behind
   * `b2b:quote:request` — offering a retail shopper a link that would bounce
   * them to /forbidden would have been worse than hiding it. Browsing is now
   * a base right, so the link goes where it says, and the assertion follows
   * the product rather than the other way round.
   */
  test('a retail shopper is offered the link, and it works', async ({ page, signIn }) => {
    await signIn('customer');
    const id = await openFromListing(page, '/products', BOTH, '/products');

    // The card's wording mirrors the wholesale page's "Also available for
    // retail", so the two read as one crossing rather than two features.
    await expect(page.getByText(/also available for wholesale/i)).toBeVisible();
    const link = page.getByRole('link', { name: WHOLESALE_CTA });
    await expect(link).toBeVisible();

    await link.click();
    await settled(page);

    // The SAME product, not a catalogue and not a different listing.
    await expect(page).toHaveURL(new RegExp(`/b2b/products/${id}$`));
    await expect(page).not.toHaveURL(/\/forbidden/);
    page.expectClean();
  });

  test('the page still sells, exactly as before', async ({ page, signIn }) => {
    await signIn('customer');
    await openFromListing(page, '/products', BOTH, '/products');

    await expect(page.getByRole('button', { name: /^add to cart$/i })).toBeVisible();
    page.expectClean();
  });
});

test.describe('a product on one channel only', () => {
  test('a retail-only product offers no wholesale link', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await openFromListing(page, '/products', RETAIL_ONLY, '/products');

    await expect(page.getByRole('heading', { level: 1, name: RETAIL_ONLY })).toBeVisible();
    await expect(page.getByRole('link', { name: WHOLESALE_CTA })).toHaveCount(0);
    page.expectClean();
  });

  test('a retail-only product offers a customer no wholesale card either', async ({ page, signIn }) => {
    await signIn('customer');
    await openFromListing(page, '/products', RETAIL_ONLY, '/products');

    await expect(page.getByRole('heading', { level: 1, name: RETAIL_ONLY })).toBeVisible();
    await expect(page.getByText(/also available for wholesale/i)).toHaveCount(0);
    await expect(page.getByRole('link', { name: WHOLESALE_CTA })).toHaveCount(0);
    page.expectClean();
  });

  test('a wholesale-only product offers no retail link', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await openFromListing(page, '/b2b/products', B2B_ONLY, '/b2b/products');

    await expect(page.getByRole('heading', { level: 1, name: B2B_ONLY })).toBeVisible();
    await expect(page.getByRole('link', { name: RETAIL_CTA })).toHaveCount(0);
    // Its own action is unchanged.
    await expect(page.getByRole('link', { name: /request a quote/i })).toBeVisible();
    page.expectClean();
  });
});

test('the cross-mode links fit every screen and never cover the page’s own action', async ({ page, signIn }) => {
  await signIn('b2bBuyer');
  const id = await openFromListing(page, '/products', BOTH, '/products');

  const boxes = (a, b) =>
    Promise.all([a.boundingBox(), b.boundingBox()]).then(([one, two]) => ({ one, two }));
  const overlaps = (a, b) =>
    !(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1);

  for (const [path, cta, primary] of [
    [`/products/${id}`, WHOLESALE_CTA, page.getByRole('button', { name: /^add to cart$/i })],
    [`/b2b/products/${id}`, RETAIL_CTA, page.getByRole('link', { name: /request a quote/i })],
  ]) {
    for (const width of [320, 390, 414, 768, 1024, 1366, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, path);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} at ${width}px scrolls sideways`).toBeLessThanOrEqual(1);

      const link = page.getByRole('link', { name: cta });
      await expect(link).toBeVisible();
      const { one, two } = await boxes(link, primary);
      expect(overlaps(one, two), `${path} at ${width}px: the cross-mode link covers the page's own action`).toBe(false);
      // The label wraps inside the page rather than running off it.
      expect(one.x + one.width, `${path} at ${width}px: the link runs past the screen`).toBeLessThanOrEqual(width + 1);
    }
  }
  page.expectClean();
});

/* ========================================================================== *
 * EVERY AUDIENCE CROSSES THE SAME WAY
 *
 * The link is browse navigation, so it belongs to every signed-in account.
 * Parameterised over all five roles rather than spot-checked on one, because
 * the defect this replaces was precisely a per-role difference that nobody
 * noticed until a customer reported it.
 * ========================================================================== */

const AUDIENCES = ['admin', 'customer', 'b2bBuyer', 'vendor', 'affiliate'];

test.describe('crossing retail → wholesale', () => {
  for (const role of AUDIENCES) {
    test(`${role} is offered the link and lands on the same product`, async ({ page, signIn }) => {
      await signIn(role);
      const id = await openFromListing(page, '/products', BOTH, '/products');

      const link = page.getByRole('link', { name: WHOLESALE_CTA });
      await expect(link, `${role} was not offered the wholesale link`).toBeVisible();

      await link.click();
      await settled(page);

      await expect(page).toHaveURL(new RegExp(`/b2b/products/${id}$`));
      await expect(page).not.toHaveURL(/\/forbidden/);
      await expect(page.getByRole('heading', { level: 1, name: BOTH })).toBeVisible();
      page.expectClean();
    });
  }
});

test.describe('crossing wholesale → retail', () => {
  for (const role of AUDIENCES) {
    test(`${role} crosses back to the same product`, async ({ page, signIn }) => {
      await signIn(role);
      const id = await openFromListing(page, '/b2b/products', BOTH, '/b2b/products');

      const link = page.getByRole('link', { name: RETAIL_CTA });
      await expect(link, `${role} was not offered the retail link`).toBeVisible();

      await link.click();
      await settled(page);

      await expect(page).toHaveURL(new RegExp(`/products/${id}$`));
      page.expectClean();
    });
  }
});

test.describe('the link grants nothing', () => {
  /**
   * The point of the whole change: navigation widened, authority did not.
   *
   * Asked of the API directly with a real token, because "the button is
   * hidden" and "the action is refused" are different claims and only the
   * second one is security.
   */
  for (const role of ['customer', 'vendor', 'affiliate']) {
    test(`${role} still cannot transact after crossing`, async ({ request, signIn, page }) => {
      await signIn(role);

      const login = await request.post(`${API_URL}/api/v1/auth/login`, {
        data: { email: ACCOUNTS[role], password: PASSWORD },
      });
      const token = (await login.json()).data.accessToken;
      const headers = { Authorization: `Bearer ${token}` };

      for (const path of ['/api/v1/customer/b2b/rfqs', '/api/v1/customer/b2b/quotations']) {
        const refused = await request.get(`${API_URL}${path}`, { headers });
        expect(refused.status(), `${path} should stay refused for ${role}`).toBe(403);
      }

      const created = await request.post(`${API_URL}/api/v1/customer/b2b/rfqs`, {
        headers,
        data: { lines: [], requirements: 'must never be accepted' },
      });
      expect(created.status(), `${role} was allowed to create an RFQ`).toBe(403);

      // ...while the browse read the link depends on is genuinely open.
      const browsed = await request.get(`${API_URL}/api/v1/customer/b2b/products`, { headers });
      expect(browsed.status()).toBe(200);

      await page.close();
    });
  }

  test('a retail shopper is not offered the RFQ action on the wholesale page', async ({
    page,
    signIn,
  }) => {
    await signIn('customer');
    await openFromListing(page, '/b2b/products', BOTH, '/b2b/products');

    // The page opens and reads; its privileged action is not on offer.
    await expect(page.getByRole('heading', { level: 1, name: BOTH })).toBeVisible();
    await expect(page.getByRole('link', { name: /request a quote/i })).toHaveCount(0);
    page.expectClean();
  });

  test('a business buyer still gets the RFQ action', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await openFromListing(page, '/b2b/products', BOTH, '/b2b/products');

    await expect(page.getByRole('link', { name: /request a quote/i })).toBeVisible();
    page.expectClean();
  });
});

test.describe('a signed-out visitor', () => {
  test('is not offered a link to a page that would bounce them', async ({ page }) => {
    /**
     * The retail product page is public; `/b2b/products/:id` is not. Offering
     * the link here would promise a page that redirects to sign-in, so the
     * condition is a session — not a permission, and not nothing.
     */
    await open(page, '/products');
    await page.getByRole('link', { name: BOTH }).first().click();
    await settled(page);

    await expect(page.getByRole('heading', { level: 1, name: BOTH })).toBeVisible();
    await expect(page.getByRole('link', { name: WHOLESALE_CTA })).toHaveCount(0);
    page.expectClean();
  });

  test('typing the wholesale URL is still refused', async ({ page }) => {
    await open(page, '/b2b/products');
    await expect(page).toHaveURL(/\/login$/);
  });
});
