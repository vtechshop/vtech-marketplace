import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled, stockedRetailProduct } from '../fixtures.mjs';
import { SERVER_DIR, STATE_FILE } from '../stack.mjs';

/**
 * ==========================================================================
 *  HOME BANNERS — the administrator's artwork at the top of the retail Home
 * ==========================================================================
 *
 * The old opening ("Find it, add it to your cart, and it's on its way" and
 * "Browse all N products") is gone; the banners take its place, under a
 * heading only screen readers announce.
 *
 * Against the real API. This stack has no media storage, so a banner — which
 * IS its uploaded image — cannot be created through the admin endpoint here
 * (it stops at 503, checked below). The server's own `storefront-banners.mjs`
 * puts the records in place as a successful upload would; the public list, its
 * order, schedule and product rules, the admin list and every other write are
 * the real thing. Banners are removed again at the end.
 */

const API = `${API_URL}/api/v1`;
const { mongoUri } = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

/** Run the server's banner fixture against this run's database. */
function banners(command) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('node', ['scripts/e2e/storefront-banners.mjs', mongoUri, JSON.stringify(command)], {
      cwd: SERVER_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const output = [];
    child.stdout.on('data', (d) => output.push(String(d)));
    child.stderr.on('data', (d) => output.push(String(d)));
    child.on('close', (code) => {
      const match = /DONE (.+)/.exec(output.join(''));
      if (code === 0 && match) resolvePromise(JSON.parse(match[1]));
      else rejectPromise(new Error(`storefront-banners exited ${code}\n${output.join('')}`));
    });
  });
}

const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

/**
 * Three a shopper sees, in this order, and three the server must hold back:
 * one linking a product that is not on the storefront, one switched off, one
 * not started yet.
 */
async function placeBanners(product, { channel = 'B2C' } = {}) {
  const { banners: saved } = await banners({
    action: 'replace',
    banners: [
      { name: 'E2E Monsoon', altText: 'Monsoon sale on power tools', width: 1500, height: 500, productId: product.id },
      { name: 'E2E Delivery', altText: 'Free delivery this week', width: 1200, height: 600 },
      { name: 'E2E Motors', altText: 'New motors are in', width: 1500, height: 500 },
      { name: 'E2E Draft', altText: 'An unreleased wrench', width: 1500, height: 500, productSku: 'AUD-A-DRAFT-01' },
      { name: 'E2E Off', altText: 'Switched off', width: 1500, height: 500, isActive: false },
      { name: 'E2E Later', altText: 'Not yet', width: 1500, height: 500, startAt: tomorrow() },
    ].map((banner) => ({ ...banner, channel })),
  });
  return Object.fromEntries(saved.map((banner) => [banner.name.replace('E2E ', '').toLowerCase(), banner]));
}

/** A seeded retail product on the storefront, for a banner to lead to. */
const linkableProduct = (request) => stockedRetailProduct(request, { quantity: 1 });

/** A seeded product in the wholesale catalogue, for a wholesale banner to lead to. */
async function wholesaleProduct(request) {
  const token = await tokenFor(request, 'b2bBuyer');
  const response = await request.get(`${API}/customer/b2b/products?limit=1`, { headers: { Authorization: `Bearer ${token}` } });
  expect(response.ok()).toBe(true);
  const [product] = (await response.json()).data;
  expect(product, 'the seed should list at least one wholesale product').toBeTruthy();
  return product;
}

/** The Wholesale Home's banners: the same set, in the wholesale list. */
const placeWholesaleBanners = async (request) => placeBanners(await wholesaleProduct(request), { channel: 'B2B' });

const section = (page) => page.getByTestId('home-banners');
const slides = (page) => section(page).getByTestId('home-banner');
const dot = (page, at, of) => section(page).getByRole('button', { name: `Show banner ${at} of ${of}` });
const current = (page) => section(page).locator('[aria-current="true"]');

/**
 * The carousel moves on by itself every 5 seconds. A test that measures it or
 * steps through it by hand installs the page's clock before the page loads
 * (`page.clock.install()`), and here pauses it — so the timer cannot move the
 * carousel mid-measurement — and starts from banner 1, whatever the timer did
 * while the page loaded. Scrolling, layout and transitions still run in real time.
 */
async function holdAtFirst(page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 50));
  await section(page).getByRole('button', { name: /^Show banner 1 of / }).click();
  await expect(current(page)).toHaveAccessibleName(/^Show banner 1 of /);
  await expect
    .poll(() => section(page).getByTestId('home-banners-track').evaluate((el) => el.scrollLeft))
    .toBeLessThan(1);
}

test.afterAll(async () => {
  await banners({ action: 'clear' });
});

test.describe('the retail Home opens with the banners', () => {
  test('the old opening is gone; with no banners the page goes straight to its products', async ({ page, request }) => {
    await banners({ action: 'clear' });
    const listed = (await (await request.get(`${API}/catalog/banners`)).json()).data.banners;
    expect(listed).toEqual([]);

    await page.goto('/');
    await settled(page);
    const main = page.locator('#main-content');
    await expect(main.getByRole('heading', { level: 1, name: 'Khirana Mart home' })).toBeAttached();
    await expect(main).not.toContainText(/add it to your cart, and it.s on its way/i);
    await expect(main.getByRole('link', { name: /^browse all \d+ products/i })).toHaveCount(0);
    await expect(main.getByRole('button', { name: /^browse all \d+ products/i })).toHaveCount(0);
    await expect(section(page)).toHaveCount(0);
    await expect(main.locator('a[href^="/products/"]').first()).toBeVisible();
    page.expectClean();
  });

  test('shows exactly what the server lists, in its order — and only what may be shown', async ({ page, request }) => {
    const product = await linkableProduct(request);
    const placed = await placeBanners(product);

    // The server: live, in their dates, product on the storefront — in order. Web and app ask the same.
    const web = await (await request.get(`${API}/catalog/banners`, { headers: { 'X-Client': 'web' } })).json();
    const app = await (await request.get(`${API}/catalog/banners`, { headers: { 'X-Client': 'mobile' } })).json();
    expect(web.data.banners.map((banner) => banner.id)).toEqual([placed.monsoon.id, placed.delivery.id, placed.motors.id]);
    expect(app.data.banners).toEqual(web.data.banners);
    expect(web.data.banners[0]).toMatchObject({ productId: product.id, width: 1500, height: 500, altText: 'Monsoon sale on power tools' });

    await page.goto('/');
    await settled(page);
    await expect(section(page)).toHaveAttribute('aria-roledescription', 'carousel');
    await expect(section(page)).toHaveAccessibleName('Featured on the storefront');
    await expect(slides(page)).toHaveCount(3);
    expect(await slides(page).locator('img').evaluateAll((images) => images.map((image) => image.alt))).toEqual([
      'Monsoon sale on power tools',
      'Free delivery this week',
      'New motors are in',
    ]);
    await expect(page.getByAltText('An unreleased wrench')).toHaveCount(0);
    await expect(page.getByAltText('Switched off')).toHaveCount(0);
    await expect(page.getByAltText('Not yet')).toHaveCount(0);
    await expect(slides(page).nth(0)).toHaveAttribute('aria-label', '1 of 3');
    page.expectClean();
  });

  test('each image is drawn whole: its frame has the artwork’s own shape, and nothing is cropped', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await page.goto('/');
    await settled(page);
    await expect(slides(page)).toHaveCount(3);

    const first = slides(page).nth(0).locator('img');
    await expect(first).toHaveCSS('object-fit', 'contain');
    await expect.poll(() => first.evaluate((image) => image.complete && image.naturalWidth)).toBe(1500);
    const measured = await first.evaluate((image) => {
      const box = image.getBoundingClientRect();
      return { ratio: box.width / box.height, natural: image.naturalWidth / image.naturalHeight };
    });
    expect(measured.natural).toBeCloseTo(3, 2);
    expect(measured.ratio).toBeCloseTo(3, 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  });

  test('previous, next, the arrow keys and the dots move between them', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await page.goto('/');
    await settled(page);
    await expect(slides(page)).toHaveCount(3);

    const previous = section(page).getByRole('button', { name: 'Previous banner' });
    const next = section(page).getByRole('button', { name: 'Next banner' });
    await expect(previous).toBeDisabled();
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');

    const track = section(page).getByTestId('home-banners-track');
    await next.click();
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await expect(previous).toBeEnabled();

    await track.focus();
    await page.keyboard.press('ArrowRight');
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await expect(next).toBeDisabled();
    await expect(slides(page).nth(2)).toBeInViewport({ ratio: 0.9 });

    await page.keyboard.press('ArrowLeft');
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');

    await dot(page, 1, 3).click();
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    // Edge to edge, the 2:1 banner is 640px tall at this width, so reaching its dots scrolled the
    // page down. Back to the top of the page (the page only, never the carousel) to see banner 1.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(slides(page).nth(0)).toBeInViewport({ ratio: 0.9 });
    page.expectClean();
  });

  test('a banner with a product opens it; one without is just the picture', async ({ page, request }) => {
    const product = await linkableProduct(request);
    await placeBanners(product);
    await page.goto('/');
    await settled(page);

    await expect(slides(page).nth(1).getByRole('link')).toHaveCount(0);
    const link = slides(page).nth(0).getByRole('link', { name: 'Monsoon sale on power tools' });
    await expect(link).toHaveAttribute('href', `/products/${product.id}`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/products/${product.id}$`));
    page.expectClean();
  });

  test('when the banners cannot be loaded, Home goes on without them', async ({ page }) => {
    await page.route('**/api/v1/catalog/banners', (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'Busy.' }) }),
    );
    await page.goto('/');
    await settled(page);
    await expect(section(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Khirana Mart home' })).toBeAttached();
    await expect(page.locator('#main-content a[href^="/products/"]').first()).toBeVisible();
    // The only failure is the one stubbed here.
    expect(page.networkFailures.filter((line) => !/\/catalog\/banners — HTTP 503$/.test(line))).toEqual([]);
    expect(page.consoleErrors.filter((line) => !/503/.test(line))).toEqual([]);
  });

});

/**
 * The Wholesale Home opens with the SAME banners, in place of its old hero:
 * one banner list for the storefront, the same component, frame and behaviour
 * as the retail Home.
 */
test.describe('the Wholesale Home opens with its own (B2B) banners', () => {
  const main = (page) => page.locator('#main-content');
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const box = (locator) => locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  });

  test('in place of the old hero: the banners, in the server’s order, first in the page', async ({ page, request, signIn }) => {
    await placeWholesaleBanners(request);
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.goto('/b2b');
    await settled(page);

    // The old hero and every word of it are gone.
    await expect(main(page).getByRole('heading', { level: 1, name: 'Wholesale home' })).toBeAttached();
    for (const gone of [/source in bulk/i, /B2B wholesale · procurement/i, /your procurement/i, /browse the wholesale catalogue/i, /compare suppliers.+published wholesale terms/i]) {
      await expect(main(page).getByText(gone)).toHaveCount(0);
    }

    // The same carousel and the same three banners as the retail Home, in order.
    await expect(section(page)).toHaveAttribute('aria-roledescription', 'carousel');
    await expect(slides(page)).toHaveCount(3);
    expect(await slides(page).locator('img').evaluateAll((images) => images.map((image) => image.alt))).toEqual([
      'Monsoon sale on power tools',
      'Free delivery this week',
      'New motors are in',
    ]);

    // First in the page: above "how wholesale buying works" and everything after it.
    const banners = await box(section(page));
    const flow = await box(main(page).locator('[aria-labelledby="b2b-flow"]'));
    expect(banners.bottom).toBeLessThanOrEqual(flow.top);
    // Edge to edge: the whole window's width, while the sections below keep the page's column.
    const windowWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(Math.abs(banners.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(banners.width - windowWidth)).toBeLessThanOrEqual(1);
    const listings = await box(main(page).locator('[aria-labelledby="b2b-listings"]'));
    expect(listings.left).toBeGreaterThan(banners.left + 8);
    expect(listings.width).toBeLessThan(banners.width);
    // No extra gap under the B2B bar: no more than the retail Home leaves under its header.
    const bar = await box(page.getByRole('navigation', { name: 'B2B sections' }));
    const gapHere = banners.top - bar.bottom;
    expect(gapHere).toBeGreaterThanOrEqual(0);
    expect(gapHere).toBeLessThanOrEqual(40);

    // A business buyer is not shown the browse-only prompt, and still starts a request from here.
    await expect(page.getByTestId('b2b-business-buyer-prompt')).toHaveCount(0);
    await expect(main(page).getByRole('link', { name: 'Start an RFQ' })).toHaveAttribute('href', '/b2b/rfqs/new');
    page.expectClean();
  });

  for (const [name, width, height] of [
    ['desktop', 1366, 900],
    ['tablet', 820, 1180],
    ['phone', 390, 844],
  ]) {
    test(`${name} (${width}px): drawn whole at its own shape, arrows inside the image, nothing sideways`, async ({ page, request, signIn }) => {
      await placeWholesaleBanners(request);
      await signIn('b2bBuyer');
      await page.setViewportSize({ width, height });
      await page.goto('/b2b');
      await settled(page);
      await expect(slides(page)).toHaveCount(3);

      const first = slides(page).nth(0).locator('img');
      await expect(first).toHaveCSS('object-fit', 'contain');
      await expect.poll(() => first.evaluate((image) => image.complete && image.naturalWidth)).toBe(1500);
      const image = await box(first);
      expect(image.width / image.height).toBeCloseTo(3, 1);
      expect(image.left).toBeGreaterThanOrEqual(0);
      expect(image.right).toBeLessThanOrEqual(width);

      const frame = await box(slides(page).nth(0));
      for (const label of ['Previous banner', 'Next banner']) {
        const arrow = section(page).getByRole('button', { name: label });
        const at = await box(arrow);
        const middle = at.top + at.height / 2;
        expect(middle, `${label} sits inside the image`).toBeGreaterThan(frame.top);
        expect(middle, `${label} sits inside the image`).toBeLessThan(frame.bottom);
      }
      await expect(section(page).getByTestId('home-banners-dots')).toBeVisible();
      expect(await sideways(page), 'the Wholesale Home scrolls sideways').toBeLessThanOrEqual(1);
    });
  }

  test('the carousel works as on the retail Home, and a banner’s product opens its wholesale page', async ({ page, request, signIn }) => {
    const product = await wholesaleProduct(request);
    await placeBanners(product, { channel: 'B2B' });
    await signIn('b2bBuyer');
    await page.goto('/b2b');
    await settled(page);

    await section(page).getByRole('button', { name: 'Next banner' }).click();
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await dot(page, 1, 3).click();
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');

    await expect(slides(page).nth(1).getByRole('link')).toHaveCount(0);
    const link = slides(page).nth(0).getByRole('link', { name: 'Monsoon sale on power tools' });
    await expect(link).toHaveAttribute('href', `/b2b/products/${product.id}`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/b2b/products/${product.id}$`));
    page.expectClean();
  });

  test('a browse-only account sees the banners, is told why there is no quote request, and is offered the way to get one', async ({ page, request, signIn }) => {
    await placeWholesaleBanners(request);
    await signIn('customer');
    await page.goto('/b2b');
    await settled(page);

    await expect(slides(page)).toHaveCount(3);
    const prompt = page.getByTestId('b2b-business-buyer-prompt');
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText(/requesting a quote needs a business buyer account/i);
    await expect(prompt.getByRole('button', { name: 'Become a business buyer', exact: true })).toBeVisible();
    await expect(main(page).getByRole('link', { name: /request a quote/i })).toHaveCount(0);
    // Under the banners, not in place of them.
    expect((await box(prompt)).top).toBeGreaterThanOrEqual((await box(section(page))).bottom);
    page.expectClean();
  });

  test('each Home shows only its own list: retail banners never on the Wholesale Home, nor the other way round', async ({ page, request, signIn }) => {
    const retailProduct = await linkableProduct(request);
    await banners({
      action: 'replace',
      banners: [
        { name: 'E2E Retail one', altText: 'Retail one', width: 1500, height: 500, channel: 'B2C', productId: retailProduct.id },
        { name: 'E2E Retail two', altText: 'Retail two', width: 1500, height: 500, channel: 'B2C' },
        { name: 'E2E Wholesale one', altText: 'Wholesale one', width: 1500, height: 500, channel: 'B2B' },
      ],
    });

    // The retail list (public) and the wholesale list (signed in), from the server.
    expect((await (await request.get(`${API}/catalog/banners`)).json()).data.banners.map((b) => b.altText)).toEqual(['Retail one', 'Retail two']);
    expect((await request.get(`${API}/customer/b2b/banners`)).status()).toBe(401);
    const token = await tokenFor(request, 'b2bBuyer');
    const wholesale = await request.get(`${API}/customer/b2b/banners`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await wholesale.json()).data.banners.map((b) => b.altText)).toEqual(['Wholesale one']);

    // And on the pages.
    await page.goto('/');
    await settled(page);
    expect(await slides(page).locator('img').evaluateAll((images) => images.map((image) => image.alt))).toEqual(['Retail one', 'Retail two']);
    await signIn('b2bBuyer');
    await page.goto('/b2b');
    await settled(page);
    expect(await slides(page).locator('img').evaluateAll((images) => images.map((image) => image.alt))).toEqual(['Wholesale one']);
    // One banner: no arrows or dots.
    await expect(section(page).getByRole('button', { name: 'Next banner' })).toHaveCount(0);
    page.expectClean();
  });

  test('with no banners the Wholesale Home goes straight to its content', async ({ page, signIn }) => {
    await banners({ action: 'clear' });
    await signIn('b2bBuyer');
    await page.goto('/b2b');
    await settled(page);
    await expect(section(page)).toHaveCount(0);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Wholesale home' })).toBeAttached();
    await expect(main(page).getByRole('heading', { name: 'Wholesale listings' })).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    page.expectClean();
  });
});

/**
 * Banners of different shapes (the fixture's 3:1, 2:1, 3:1): the carousel is
 * as tall as the banner on screen — never the tallest one — so nothing empty
 * sits under a shorter banner, the dots follow the image, and the arrows stay
 * centred on it. The same component on both Homes.
 */
/**
 * EDGE TO EDGE on both Homes: the banner spans the whole window — no page
 * margin beside it — drawn whole at its own shape (no side bars, no crop, no
 * stretch), with nothing scrolling sideways; the content below keeps the page's
 * column. Checked on each Home on its own: their layouts differ.
 */
test.describe('edge to edge on the retail and the Wholesale Home', () => {
  const box = (locator) =>
    locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width, height: r.height };
    });

  for (const [where, path, role] of [
    ['retail Home', '/', null],
    ['Wholesale Home', '/b2b', 'b2bBuyer'],
  ]) {
    for (const [name, width, height] of [
      ['desktop', 1440, 900],
      ['tablet', 820, 1180],
      ['phone', 390, 844],
    ]) {
      test(`${where}, ${name} ${width}px: the full window width, whole, no side margin, nothing sideways`, async ({ page, request, signIn }) => {
        if (role) await placeWholesaleBanners(request);
        else await placeBanners(await linkableProduct(request));
        if (role) await signIn(role);
        await page.setViewportSize({ width, height });
        await page.clock.install();
        await page.goto(path);
        await settled(page);
        await expect(slides(page)).toHaveCount(3);
        await holdAtFirst(page);

        const windowWidth = await page.evaluate(() => document.documentElement.clientWidth);
        const frame = await box(slides(page).nth(0).getByTestId('home-banner-frame'));
        // No margin beside it: from the window's left edge to its right edge.
        expect(Math.abs(frame.left), `${where} ${name}: left edge`).toBeLessThanOrEqual(1);
        expect(Math.abs(frame.right - windowWidth), `${where} ${name}: right edge`).toBeLessThanOrEqual(1);

        // The artwork fills it at its own shape (3:1 here): no side bars, no crop, no stretch.
        const image = slides(page).nth(0).locator('img');
        await expect(image).toHaveCSS('object-fit', 'contain');
        await expect.poll(() => image.evaluate((img) => img.complete && img.naturalWidth)).toBe(1500);
        const drawn = await image.evaluate((img) => {
          const r = img.getBoundingClientRect();
          const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
          return { width: img.naturalWidth * scale, height: img.naturalHeight * scale };
        });
        expect(Math.abs(drawn.width - frame.width), `${where} ${name}: side bars`).toBeLessThanOrEqual(1);
        expect(Math.abs(drawn.height - frame.height)).toBeLessThanOrEqual(1);
        expect(frame.width / frame.height).toBeCloseTo(3, 1);

        // The content below keeps the page's column.
        const content = await box(page.locator('#main-content section').filter({ hasNot: page.getByTestId('home-banners') }).last());
        expect(content.left).toBeGreaterThan(8);
        expect(content.width).toBeLessThan(frame.width);

        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      });
    }
  }
});

test.describe('mixed banner shapes: the carousel follows the banner on screen', () => {
  const rect = (locator) => locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  });
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  /** Everything measured at one instant, for the banner at `at` (0-based). */
  const snapshot = (page, at) =>
    section(page).evaluate((root, at) => {
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const track = root.querySelector('[data-testid="home-banners-track"]');
      return {
        scrollOff: Math.abs(track.scrollLeft - at * track.clientWidth),
        track: box(track),
        frame: box(root.querySelectorAll('[data-testid="home-banner-frame"]')[at]),
        dots: box(root.querySelector('[data-testid="home-banners-dots"]')),
        previous: box(root.querySelector('[data-testid="home-banners-previous"]')),
        next: box(root.querySelector('[data-testid="home-banners-next"]')),
      };
    }, at);

  /** Track, frame, dots and arrows measured against the banner at `at` (0-based), once the carousel has settled. */
  async function expectFitted(page, at, label) {
    // The scroll is smooth and the height eases: wait until the banner is in place and the height has followed it.
    await expect
      .poll(
        async () => {
          const s = await snapshot(page, at);
          return s.scrollOff < 2 && Math.abs(s.track.height - s.frame.height) < 0.5;
        },
        { message: `${label}: settles on banner ${at + 1} with its height`, timeout: 10_000 },
      )
      .toBe(true);
    const { track: t, frame: f, dots, previous, next } = await snapshot(page, at);
    expect(Math.abs(t.height - f.height), `${label}: track height is banner ${at + 1}'s`).toBeLessThan(0.5);
    // No empty space: the dots follow the image with the section's usual 0.75rem gap.
    expect(dots.top - t.bottom, `${label}: gap between banner ${at + 1} and the dots`).toBeGreaterThanOrEqual(10);
    expect(dots.top - t.bottom, `${label}: gap between banner ${at + 1} and the dots`).toBeLessThanOrEqual(14);
    // The arrows are centred on the banner on screen.
    for (const [name, arrow] of [['Previous banner', previous], ['Next banner', next]]) {
      expect(Math.abs(arrow.top + arrow.height / 2 - (f.top + f.height / 2)), `${label}: ${name} centred on banner ${at + 1}`).toBeLessThanOrEqual(2);
    }
    // Not cropped or stretched: the image keeps its own shape inside the frame.
    const image = slides(page).nth(at).locator('img');
    await expect(image).toHaveCSS('object-fit', 'contain');
    const natural = await image.evaluate((img) => img.naturalWidth / img.naturalHeight);
    // No height cap: the frame always has the banner's own shape, so the image fills it whole.
    expect(f.width / f.height).toBeCloseTo(natural, 1);
    expect(await sideways(page), `${label}: scrolls sideways`).toBeLessThanOrEqual(1);
  }

  for (const [where, path, role] of [
    ['retail Home', '/', null],
    ['Wholesale Home', '/b2b', 'b2bBuyer'],
  ]) {
    for (const [name, width, height] of [
      ['desktop', 1440, 900],
      ['tablet', 820, 1180],
      ['phone', 390, 844],
    ]) {
      test(`${where}, ${name} ${width}px: shorter → taller → shorter, no empty space`, async ({ page, request, signIn }) => {
        if (role) await placeWholesaleBanners(request);
        else await placeBanners(await linkableProduct(request));
        if (role) await signIn(role);
        await page.setViewportSize({ width, height });
        await page.clock.install();
        await page.goto(path);
        await settled(page);
        await expect(slides(page)).toHaveCount(3);
        await expect.poll(() => slides(page).nth(1).locator('img').evaluate((img) => img.naturalWidth), { timeout: 15_000 }).toBe(1200);
        await holdAtFirst(page);

        const label = `${where} ${name}`;
        // 1 of 3 is 3:1, 2 of 3 is 2:1 (taller), 3 of 3 is 3:1 again.
        await expectFitted(page, 0, label);
        const shortHeight = (await rect(section(page).getByTestId('home-banners-track'))).height;

        await section(page).getByRole('button', { name: 'Next banner' }).click();
        await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
        await expectFitted(page, 1, label);
        const tallHeight = (await rect(section(page).getByTestId('home-banners-track'))).height;
        expect(tallHeight, `${label}: grows for the taller banner`).toBeGreaterThan(shortHeight + 10);

        await dot(page, 3, 3).click();
        await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
        await expectFitted(page, 2, label);
        expect((await rect(section(page).getByTestId('home-banners-track'))).height, `${label}: shrinks back`).toBeLessThan(tallHeight - 10);

        await dot(page, 1, 3).click();
        await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
        await expectFitted(page, 0, label);
        page.expectClean();
      });
    }
  }
});

/**
 * The arrow keys step from the banner last asked for, even while the smooth
 * scroll to it is still on its way — a key pressed mid-scroll must not count
 * from the banner being left.
 */
test.describe('keyboard navigation while a smooth scroll is still travelling', () => {
  const track = (page) => section(page).getByTestId('home-banners-track');
  const scrollIndex = (page) => track(page).evaluate((el) => Math.round(el.scrollLeft / el.clientWidth));
  const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  test('rapid ArrowRight presses reach banner 3 of 3, rapid ArrowLeft presses come back to 1 of 3', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await page.clock.install();
    await page.goto('/');
    await settled(page);
    await expect(slides(page)).toHaveCount(3);
    await holdAtFirst(page);

    await track(page).focus();
    // Pressed back to back: the second press lands while the first scroll is still moving.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await expect.poll(() => scrollIndex(page)).toBe(2);
    await expect(slides(page).nth(2)).toBeInViewport({ ratio: 0.9 });
    await expect(section(page).getByRole('button', { name: 'Next banner' })).toBeDisabled();
    // Past the last banner nothing happens (no wrap-around).
    await page.keyboard.press('ArrowRight');
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');

    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await expect.poll(() => scrollIndex(page)).toBe(0);
    await expect(slides(page).nth(0)).toBeInViewport({ ratio: 0.9 });
    await expect(section(page).getByRole('button', { name: 'Previous banner' })).toBeDisabled();
    await page.keyboard.press('ArrowLeft');
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');

    // Mixed in quick succession: right, right, left → 2 of 3, and it stays there.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await expect.poll(() => scrollIndex(page)).toBe(1);
    await page.waitForTimeout(600);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    page.expectClean();
  });

  test('the Wholesale Home steps with the arrow keys the same way', async ({ page, request, signIn }) => {
    await placeWholesaleBanners(request);
    await signIn('b2bBuyer');
    await page.clock.install();
    await page.goto('/b2b');
    await settled(page);
    await expect(slides(page)).toHaveCount(3);
    await holdAtFirst(page);

    await track(page).focus();
    await page.keyboard.press('ArrowRight');
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await page.keyboard.press('ArrowRight');
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await expect.poll(() => scrollIndex(page)).toBe(2);
    await page.keyboard.press('ArrowLeft');
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await expect.poll(() => scrollIndex(page)).toBe(1);
    expect(await sideways(page)).toBeLessThanOrEqual(1);
    page.expectClean();
  });

  test('scrolling the track by hand still moves the dots — also right after an arrow key', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await page.clock.install();
    await page.goto('/');
    await settled(page);
    await expect(slides(page)).toHaveCount(3);
    await holdAtFirst(page);

    // A plain scroll (as a swipe or trackpad does) moves the dots.
    await track(page).evaluate((el) => el.scrollTo({ left: 2 * el.clientWidth, behavior: 'auto' }));
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await track(page).evaluate((el) => el.scrollTo({ left: 0, behavior: 'auto' }));
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');

    // A key press, then the user takes over (pointer down, then their own scroll): their scroll wins.
    await track(page).focus();
    await page.keyboard.press('ArrowRight');
    await track(page).dispatchEvent('pointerdown');
    await track(page).evaluate((el) => el.scrollTo({ left: 2 * el.clientWidth, behavior: 'auto' }));
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await page.waitForTimeout(600);
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    page.expectClean();
  });
});

/**
 * AUTO-ROTATION: every AUTO_ADVANCE_MS (5 s) to the next banner, looping back
 * to the first, on each Home with its own list. The page's clock is faked and
 * paused once the page is ready, so every step is exact.
 */
test.describe('the banners move on by themselves every 5 seconds', () => {
  const STEP = 5_000;
  const track = (page) => section(page).getByTestId('home-banners-track');
  const scrollIndex = (page) => track(page).evaluate((el) => Math.round(el.scrollLeft / el.clientWidth));
  const away = (page) => page.mouse.move(2, 2);
  /**
   * The smooth scroll runs in real time while the page clock is faked and paused:
   * let it reach banner `at` before the clock moves again, as it would have in
   * the same time on a real page.
   */
  const scrolledTo = (page, at) =>
    expect.poll(() => track(page).evaluate((el, i) => Math.abs(el.scrollLeft - i * el.clientWidth), at)).toBeLessThan(2);

  /** Open a Home with a faked clock, then pause it, resting on banner 1 with a fresh interval and the pointer off the carousel. */
  async function openPaused(page, path) {
    await page.clock.install();
    await page.goto(path);
    await settled(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 50));
    // A dot is a person's move: banner 1, and a full interval from now.
    await section(page).getByRole('button', { name: /^Show banner 1 of / }).click();
    await away(page);
    await expect(current(page)).toHaveAccessibleName(/^Show banner 1 of /);
  }

  for (const [where, path, role] of [
    ['retail Home', '/', null],
    ['Wholesale Home', '/b2b', 'b2bBuyer'],
  ]) {
    test(`${where}: 1 → 2 → 3 → back to 1, one step every 5 seconds, its own list only`, async ({ page, request, signIn }) => {
      if (role) {
        await placeWholesaleBanners(request);
        await signIn(role);
      } else {
        await placeBanners(await linkableProduct(request));
      }
      await openPaused(page, path);
      await expect(slides(page)).toHaveCount(3);

      await page.clock.runFor(STEP - 100);
      await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
      await page.clock.runFor(200);
      await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
      await scrolledTo(page, 1);

      await page.clock.runFor(STEP);
      await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
      await scrolledTo(page, 2);

      // Loops back to the first.
      await page.clock.runFor(STEP);
      await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
      await scrolledTo(page, 0);
      page.expectClean();
    });
  }

  test('an arrow or a dot moves it at once, and the next automatic step waits a full 5 seconds from there', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await openPaused(page, '/');

    await page.clock.runFor(STEP - 1_000);
    await section(page).getByRole('button', { name: 'Next banner' }).click();
    await away(page);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await scrolledTo(page, 1);
    // Had the old timer kept running it would have fired 1 s later; the interval started again.
    await page.clock.runFor(STEP - 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await page.clock.runFor(200);
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await scrolledTo(page, 2);

    // A dot, the same.
    await page.clock.runFor(STEP - 1_000);
    await dot(page, 1, 3).click();
    await away(page);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await scrolledTo(page, 0);
    await page.clock.runFor(STEP - 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await page.clock.runFor(200);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    page.expectClean();
  });

  test('it keeps going with the pointer resting on it; it holds still only while pressed or stepped through by keyboard', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await openPaused(page, '/');

    // No pause control: a shop's home carousel just keeps going.
    await expect(section(page).getByTestId('home-banners-rotation')).toHaveCount(0);
    await expect(section(page).getByRole('button', { name: /pause|play/i })).toHaveCount(0);

    // The pointer resting on it does not stop it.
    await section(page).hover();
    await page.clock.runFor(STEP + 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await scrolledTo(page, 1);
    await away(page);

    // Pressed (a finger or a mouse button held on it): held, then on again a full interval after release.
    await track(page).dispatchEvent('pointerdown');
    await page.clock.runFor(STEP * 3);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await track(page).dispatchEvent('pointerup');
    await page.clock.runFor(STEP - 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await page.clock.runFor(200);
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await scrolledTo(page, 2);

    // Keyboard focus on the track (someone stepping through it): held until focus leaves.
    await track(page).focus();
    await page.clock.runFor(STEP * 3);
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await track(page).evaluate((el) => el.blur());
    await page.clock.runFor(STEP + 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    page.expectClean();
  });

  test('rapid arrow clicks never stack timers: one automatic step per interval afterwards', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await openPaused(page, '/');

    const next = section(page).getByRole('button', { name: 'Next banner' });
    await next.click();
    await next.click();
    await away(page);
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await scrolledTo(page, 2);
    await page.clock.runFor(STEP - 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 3 of 3');
    await page.clock.runFor(200);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await scrolledTo(page, 0);
    // Exactly one step per interval — no second timer left behind by the clicks.
    await page.clock.runFor(STEP - 200);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await page.clock.runFor(300);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    page.expectClean();
  });

  test('leaving Home stops its timer; coming back starts one timer again, from banner 1', async ({ page, request }) => {
    await placeBanners(await linkableProduct(request));
    await openPaused(page, '/');

    // Away from Home inside the app: the carousel is gone, and so is its timer.
    await page.locator('header').getByRole('link', { name: 'Products', exact: true }).first().click();
    await expect(page).toHaveURL(/\/products/);
    await expect(section(page)).toHaveCount(0);
    await page.clock.runFor(STEP * 3);

    // Back: a fresh carousel, on banner 1, stepping exactly once per interval.
    await page.goBack();
    await expect(slides(page)).toHaveCount(3);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await away(page);
    await page.clock.runFor(STEP - 100);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await page.clock.runFor(200);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    await scrolledTo(page, 1);
    await page.clock.runFor(STEP - 200);
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    page.expectClean();
  });

  test('one banner never moves: no timer, no dots', async ({ page }) => {
    await banners({ action: 'replace', banners: [{ name: 'E2E Only', altText: 'The only banner', width: 1500, height: 500 }] });
    await page.clock.install();
    await page.goto('/');
    await settled(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 50));
    await expect(slides(page)).toHaveCount(1);
    await expect(section(page).getByTestId('home-banners-dots')).toHaveCount(0);
    await expect(section(page).getByTestId('home-banners-rotation')).toHaveCount(0);
    await page.clock.runFor(STEP * 4);
    expect(await scrollIndex(page)).toBe(0);
    await expect(slides(page).nth(0)).toBeInViewport({ ratio: 0.9 });
    page.expectClean();
  });

  test('someone who prefers reduced motion gets no automatic movement, and the arrows still work', async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await placeBanners(await linkableProduct(request));
    await page.clock.install();
    await page.goto('/');
    await settled(page);
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 50));
    await expect(slides(page)).toHaveCount(3);
    await expect(section(page).getByTestId('home-banners-rotation')).toHaveCount(0);
    await page.clock.runFor(STEP * 4);
    await expect(current(page)).toHaveAccessibleName('Show banner 1 of 3');
    await section(page).getByRole('button', { name: 'Next banner' }).click();
    await expect(current(page)).toHaveAccessibleName('Show banner 2 of 3');
    page.expectClean();
  });
});

test.describe('the Banners screen in the admin console', () => {
  const list = (page) => page.getByRole('list', { name: 'Banners, in the order shoppers see them' });
  const row = (page, id) => page.getByTestId(`banner-row-${id}`);

  async function openBanners(page) {
    const listed = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/admin/banners' && r.request().method() === 'GET',
    );
    await page.goto('/admin/banners');
    await listed;
    await expect(page.getByRole('heading', { level: 1, name: 'Home banners' })).toBeVisible();
  }

  const publicIds = async (request) =>
    (await (await request.get(`${API}/catalog/banners`)).json()).data.banners.map((banner) => banner.id);

  test('is in the console’s Marketplace section, and lists every banner with what shoppers see of it', async ({
    page,
    request,
    signIn,
  }) => {
    const placed = await placeBanners(await linkableProduct(request));
    await signIn('admin');
    await page.goto('/admin/dashboard');
    await page.getByRole('link', { name: 'Banners', exact: true }).first().click();
    await expect(page).toHaveURL(/\/admin\/banners$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Home banners' })).toBeVisible();

    await expect(list(page).getByRole('listitem')).toHaveCount(6);
    await expect(row(page, placed.monsoon.id)).toContainText('Live');
    await expect(row(page, placed.draft.id)).toContainText('Product unavailable');
    await expect(row(page, placed.draft.id)).toContainText('not on the storefront');
    await expect(row(page, placed.off.id)).toContainText('Off');
    await expect(row(page, placed.later.id)).toContainText('Scheduled');
    page.expectClean();
  });

  test('one tab per Home: Retail and Wholesale each list only their own banners, and a new banner joins the tab it is added on', async ({ page, signIn }) => {
    await banners({
      action: 'replace',
      banners: [
        { name: 'E2E Retail tab', altText: 'Retail tab', width: 1500, height: 500, channel: 'B2C' },
        { name: 'E2E Wholesale tab', altText: 'Wholesale tab', width: 1500, height: 500, channel: 'B2B' },
      ],
    });
    await signIn('admin');
    await openBanners(page);

    const tabs = page.getByRole('tablist', { name: 'Which Home' });
    await expect(tabs.getByRole('tab', { name: 'Retail (B2C)' })).toHaveAttribute('aria-selected', 'true');
    await expect(list(page).getByRole('listitem')).toHaveCount(1);
    await expect(list(page)).toContainText('E2E Retail tab');

    const wholesaleList = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/admin/banners' && new URL(r.url()).searchParams.get('channel') === 'B2B',
    );
    await tabs.getByRole('tab', { name: 'Wholesale (B2B)' }).click();
    await wholesaleList;
    await expect(page).toHaveURL(/\/admin\/banners\?channel=B2B$/);
    await expect(tabs.getByRole('tab', { name: 'Wholesale (B2B)' })).toHaveAttribute('aria-selected', 'true');
    await expect(list(page).getByRole('listitem')).toHaveCount(1);
    await expect(list(page)).toContainText('E2E Wholesale tab');
    await expect(page.getByText(/top of the Wholesale Home/).first()).toBeVisible();

    // The form for a new banner starts on the tab's Home.
    await page.getByTestId('banner-add').click();
    await expect(page.getByTestId('banner-channel')).toHaveValue('B2B');
    await page.getByRole('button', { name: 'Cancel' }).click();

    // A reload stays on the Wholesale tab.
    await page.reload();
    await expect(tabs.getByRole('tab', { name: 'Wholesale (B2B)' })).toHaveAttribute('aria-selected', 'true');
    await expect(list(page)).toContainText('E2E Wholesale tab');
    page.expectClean();
  });

  test('switching off, reordering and deleting change the storefront at once', async ({ page, request, signIn }) => {
    const placed = await placeBanners(await linkableProduct(request));
    await signIn('admin');
    await openBanners(page);

    // Off: gone from the storefront.
    await row(page, placed.monsoon.id).getByRole('button', { name: 'Switch off' }).click();
    await expect(row(page, placed.monsoon.id)).toContainText('Off');
    expect(await publicIds(request)).toEqual([placed.delivery.id, placed.motors.id]);

    // Motors up past Delivery: the storefront follows.
    await page.getByRole('button', { name: 'Move E2E Motors up' }).click();
    await expect.poll(() => publicIds(request)).toEqual([placed.motors.id, placed.delivery.id]);

    // Delete, after confirming.
    await row(page, placed.delivery.id).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete banner' }).click();
    await expect(row(page, placed.delivery.id)).toHaveCount(0);
    expect(await publicIds(request)).toEqual([placed.motors.id]);

    // The storefront itself.
    await page.goto('/');
    await settled(page);
    await expect(slides(page)).toHaveCount(1);
    await expect(slides(page).locator('img')).toHaveAttribute('alt', 'New motors are in');
    await expect(section(page).getByRole('button', { name: 'Next banner' })).toHaveCount(0);
    page.expectClean();
  });

  test('a new banner needs a real image — and this stack, with no media storage, says so', async ({ page, signIn }) => {
    await banners({ action: 'clear' });
    await signIn('admin');
    await openBanners(page);
    await page.getByTestId('banner-add').click();

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAYAAAAb4BS0AAAAEElEQVR4nGNgYGD4z8DAAAAEAQEAXzBP9wAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.getByTestId('banner-image-input').setInputFiles({ name: 'sale.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByTestId('banner-preview')).toBeVisible();
    await page.getByTestId('banner-name').fill('E2E Upload');
    await page.getByTestId('banner-alt').fill('Upload test');

    const sent = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/banners' && r.request().method() === 'POST');
    await page.getByTestId('banner-save').click();
    expect((await sent).status()).toBe(503);
    await expect(page.getByTestId('banner-form').getByRole('alert')).toContainText(/media storage is not configured/i);

    // Text dressed as a PNG never reaches storage at all.
    await page.getByTestId('banner-image-input').setInputFiles({
      name: 'fake.png',
      mimeType: 'image/png',
      buffer: Buffer.from('this is not an image'),
    });
    const refused = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/admin/banners' && r.request().method() === 'POST');
    await page.getByTestId('banner-save').click();
    expect((await refused).status()).toBe(400);

    expect(page.networkFailures.filter((line) => !/^POST \S+\/api\/v1\/admin\/banners — HTTP (400|503)$/.test(line))).toEqual([]);
  });

  for (const role of ['customer', 'vendor']) {
    test(`${role} cannot open it, and the server refuses every banner write the same`, async ({ page, request, signIn }) => {
      const placed = await placeBanners(await linkableProduct(request));
      await signIn(role);
      await page.goto('/admin/banners');
      await expect(page).toHaveURL(/\/forbidden$/);

      const auth = bearer(await tokenFor(request, role));
      const id = placed.monsoon.id;
      expect((await request.get(`${API}/admin/banners`, auth)).status()).toBe(403);
      expect((await request.patch(`${API}/admin/banners/${id}`, { ...auth, data: { name: 'x' } })).status()).toBe(403);
      expect((await request.patch(`${API}/admin/banners/${id}/active`, { ...auth, data: { isActive: false } })).status()).toBe(403);
      expect((await request.put(`${API}/admin/banners/order`, { ...auth, data: { bannerIds: [id] } })).status()).toBe(403);
      expect((await request.delete(`${API}/admin/banners/${id}`, auth)).status()).toBe(403);
      expect((await request.get(`${API}/admin/banners`)).status()).toBe(401);
      expect((await publicIds(request))[0]).toBe(id);
    });
  }
});
