import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE B2B AREA OPENS FOR EVERY SIGNED-IN ACCOUNT
 * ==========================================================================
 *
 * The header offers [Retail] [B2B] to everyone with a session. Following the
 * B2B half used to land a retail customer, a seller or an affiliate on
 * /forbidden — the whole wing sat behind `b2b:quote:request`, which only a
 * business buyer and an administrator hold. The wholesale marketplace was
 * therefore invisible to exactly the people who might have wanted to join it.
 *
 * Browsing and transacting are now separate rights, and BOTH HALVES ARE
 * TESTED HERE, because either one alone is a wrong implementation:
 *
 *   - removing the route guard alone leaves the page loading and its API
 *     calls returning 403, so it fails on `expectClean` below
 *   - widening `b2b:quote:request` to everyone opens the page and hands a
 *     retail shopper the power to raise RFQs, which the refusal tests catch
 *
 * The API assertions are made with a real token and no browser in the way, so
 * "the button is hidden" can never be mistaken for "the action is refused".
 */

const header = (page) => page.locator('header');
const modeGroup = (page) => header(page).getByRole('group', { name: 'Shopping mode' });
const segment = (page, name) => modeGroup(page).getByRole('link', { name, exact: true });

async function open(page, path) {
  await page.goto(path);
  await settled(page);
}

/** Every audience that can hold a session. */
const AUDIENCES = ['admin', 'customer', 'b2bBuyer', 'vendor', 'affiliate'];

/** The accounts that may browse wholesale but must not transact in it. */
const BROWSE_ONLY = ['customer', 'vendor', 'affiliate'];

async function tokenFor(request, email) {
  const login = await request.post(`${API_URL}/api/v1/auth/login`, {
    data: { email, password: PASSWORD },
  });
  return (await login.json()).data.accessToken;
}

/* ========================================================================== *
 * 1-5 · Every role reaches /b2b
 * ========================================================================== */

test.describe('the B2B area opens', () => {
  for (const role of AUDIENCES) {
    test(`${role} can open /b2b from the mode switch`, async ({ page, signIn }) => {
      await signIn(role);
      await page.setViewportSize({ width: 1366, height: 900 });

      await open(page, '/products');
      await segment(page, 'Wholesale').click();
      await settled(page);

      await expect(page, `${role} was bounced away from /b2b`).toHaveURL(/\/b2b$/);
      await expect(page).not.toHaveURL(/\/forbidden/);

      /**
       * The page actually rendered, rather than an empty shell: the B2B home's
       * own heading, inside the page rather than the shell around it.
       */
      await expect(
        page.locator('#main-content').getByRole('heading', { level: 1, name: 'Wholesale home' }),
      ).toBeAttached();
      await expect(page.locator('#main-content').getByRole('heading', { name: 'Wholesale listings' })).toBeVisible();
      page.expectClean();
    });

    test(`${role} can open /b2b directly by URL`, async ({ page, signIn }) => {
      await signIn(role);

      await open(page, '/b2b');

      /**
       * Item 14 of the matrix: typing the address must behave exactly like
       * clicking the switch. A guard that only the switch avoided would be a
       * guard that returns the moment somebody bookmarks the page.
       */
      await expect(page).toHaveURL(/\/b2b$/);
      await expect(page).not.toHaveURL(/\/forbidden/);
      page.expectClean();
    });

    test(`${role} can browse the wholesale catalogue`, async ({ page, signIn }) => {
      await signIn(role);

      await open(page, '/b2b/products');

      await expect(page).toHaveURL(/\/b2b\/products$/);
      await expect(page).not.toHaveURL(/\/forbidden/);
      page.expectClean();
    });
  }
});

/* ========================================================================== *
 * 6-8 · The switch, and the URL as the source of truth
 * ========================================================================== */

test.describe('the mode switch', () => {
  test('a retail customer moves between both modes and the URL decides', async ({
    page,
    signIn,
  }) => {
    await signIn('customer');
    await page.setViewportSize({ width: 1366, height: 900 });

    await open(page, '/b2b');
    await expect(modeGroup(page).locator('a[aria-current="true"]')).toHaveText('Wholesale');

    await segment(page, 'Retail').click();
    await settled(page);
    await expect(page).toHaveURL(/\/$/);

    await segment(page, 'Wholesale').click();
    await settled(page);
    await expect(page).toHaveURL(/\/b2b$/);

    page.expectClean();
  });
});

/* ========================================================================== *
 * 9-12 · Browsing grants nothing
 * ========================================================================== */

test.describe('browsing grants no power to transact', () => {
  for (const role of BROWSE_ONLY) {
    test(`${role} is refused every privileged B2B endpoint`, async ({ request, signIn, page }) => {
      await signIn(role);
      const token = await tokenFor(request, ACCOUNTS[role]);
      const headers = { Authorization: `Bearer ${token}` };

      // Reads that belong to a business buyer.
      for (const path of ['/api/v1/customer/b2b/rfqs', '/api/v1/customer/b2b/quotations']) {
        const refused = await request.get(`${API_URL}${path}`, { headers });
        expect(refused.status(), `${path} should stay refused for ${role}`).toBe(403);
      }

      // And a write.
      const created = await request.post(`${API_URL}/api/v1/customer/b2b/rfqs`, {
        headers,
        data: { lines: [], requirements: 'should never be accepted' },
      });
      expect(created.status(), `${role} was allowed to create an RFQ`).toBe(403);

      // While the browse read is genuinely open — the same token, same call
      // shape, different answer. This is the whole distinction in two lines.
      const browsed = await request.get(`${API_URL}/api/v1/customer/b2b/products`, { headers });
      expect(browsed.status(), `${role} could not browse wholesale`).toBe(200);

      await page.close();
    });
  }

  test('a retail customer is not offered the request-a-quote action', async ({ page, signIn }) => {
    await signIn('customer');
    await open(page, '/b2b');

    await expect(page.getByRole('link', { name: /request a quote/i })).toHaveCount(0);
    // ...and is told why, rather than simply finding things missing.
    await expect(page.getByText(/business buyer account/i)).toBeVisible();

    page.expectClean();
  });

  test('a business buyer keeps the request-a-quote action', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await open(page, '/b2b');

    // The Wholesale Home opens with the banners now; its way into a new request is "Start an RFQ".
    const start = page.locator('#main-content').getByRole('link', { name: 'Start an RFQ' });
    await expect(start).toBeVisible();
    await expect(start).toHaveAttribute('href', '/b2b/rfqs/new');
    page.expectClean();
  });

  test('a procurement tab asked for by URL explains itself instead of failing', async ({
    page,
    signIn,
  }) => {
    await signIn('customer');

    await open(page, '/b2b?tab=rfqs');

    /**
     * The tabs read endpoints a browse-only account cannot touch. Reaching one
     * by URL must neither 403 nor silently pretend it is somewhere else — so
     * the address is kept and the page says what is missing.
     */
    await expect(page).toHaveURL(/\/b2b\?tab=rfqs$/);
    await expect(page.getByText(/business buyer account/i)).toBeVisible();
    page.expectClean();
  });

  test('a business buyer still gets the real procurement workspace', async ({ page, signIn }) => {
    await signIn('b2bBuyer');

    await open(page, '/b2b?tab=rfqs');

    await expect(page.getByRole('link', { name: /new request/i })).toBeVisible();
    await expect(page.getByText(/business buyer account/i)).toHaveCount(0);
    page.expectClean();
  });
});

/* ========================================================================== *
 * The wholesale bar offers only what the account may open
 *
 * "Wholesale Orders" and "Disputes" sit behind `b2b:quote:request`. Every
 * signed-in account may BROWSE wholesale, so the bar used to hand a retail
 * shopper two links that led straight to /forbidden. The links now follow the
 * permission; the route guard behind them is exactly what it was.
 * ========================================================================== */

test.describe('the wholesale bar offers only what the account may open', () => {
  const sections = (page) => page.getByRole('navigation', { name: 'B2B sections' });

  /** The entries every signed-in account has always had, and still has. */
  const BROWSE_SECTIONS = ['Wholesale Home', 'Catalogue', 'RFQs & quotations', 'Compare'];
  const BUYER_SECTIONS = [...BROWSE_SECTIONS, 'Wholesale Orders', 'Disputes'];

  test('a business buyer sees Wholesale Orders and Disputes, and both open', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });
    await open(page, '/b2b');

    // Every entry, in the order it has always had. The count badge is not part of a name.
    await expect(sections(page).getByRole('link')).toHaveCount(BUYER_SECTIONS.length);
    for (const [index, name] of BUYER_SECTIONS.entries()) {
      await expect(sections(page).getByRole('link').nth(index)).toHaveAccessibleName(name);
    }

    for (const [name, path, heading] of [
      ['Wholesale Orders', /\/b2b\/orders$/, /orders/i],
      ['Disputes', /\/b2b\/disputes$/, /disputes/i],
    ]) {
      await sections(page).getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(path);
      await settled(page);
      await expect(page).not.toHaveURL(/\/forbidden/);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(sections(page).getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    page.expectClean();
  });

  for (const role of BROWSE_ONLY) {
    test(`${role} is not shown Wholesale Orders or Disputes, and nothing in the bar leads to /forbidden`, async ({
      page,
      signIn,
    }) => {
      await signIn(role);
      await page.setViewportSize({ width: 1366, height: 900 });
      // Waits on the bar itself rather than on the page settling.
      await page.goto('/b2b');

      await expect(sections(page)).toBeVisible();
      await expect(sections(page).getByRole('link', { name: 'Wholesale Orders', exact: true })).toHaveCount(0);
      await expect(sections(page).getByRole('link', { name: 'Disputes', exact: true })).toHaveCount(0);

      // The rest of the bar is exactly what it was.
      await expect(sections(page).getByRole('link')).toHaveText(BROWSE_SECTIONS);

      // And every link that IS offered opens the page it names — never /forbidden.
      for (const [name, destination] of [
        ['Catalogue', /\/b2b\/products$/],
        ['RFQs & quotations', /\/b2b\?tab=rfqs$/],
        ['Compare', /\/b2b\?tab=compare$/],
        ['Wholesale Home', /\/b2b$/],
      ]) {
        await sections(page).getByRole('link', { name, exact: true }).click();
        await expect(page, `${name} did not open for ${role}`).toHaveURL(destination);
        await expect(sections(page).getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
        // The same bar, from the same rule, on every wholesale page.
        await expect(sections(page).getByRole('link')).toHaveText(BROWSE_SECTIONS);
      }
      page.expectClean();
    });

    test(`${role} typing the orders or disputes URL is still refused by the route guard`, async ({
      page,
      signIn,
    }) => {
      await signIn(role);
      await page.setViewportSize({ width: 1366, height: 900 });

      // Hiding a link is not what protects the page. The guard is, and it is unchanged.
      for (const path of ['/b2b/orders', '/b2b/disputes']) {
        await page.goto(path);
        await expect(page, `${path} opened for ${role}`).toHaveURL(/\/forbidden/);
      }
    });
  }
});

/* ========================================================================== *
 * 13 · Signed out is unchanged
 * ========================================================================== */

test.describe('a signed-out visitor', () => {
  test('is still sent to sign in, and the catalogue is not public', async ({ page, request }) => {
    await page.goto('/b2b');
    await expect(page).toHaveURL(/\/login$/);

    await page.goto('/b2b/products');
    await expect(page).toHaveURL(/\/login$/);

    /**
     * Unchanged on purpose. The requirement opened wholesale browsing to every
     * AUTHENTICATED account; nothing made it public, and wholesale pricing is
     * not for an anonymous scraper.
     */
    const anonymous = await request.get(`${API_URL}/api/v1/customer/b2b/products`);
    expect(anonymous.status()).toBe(401);
  });
});
