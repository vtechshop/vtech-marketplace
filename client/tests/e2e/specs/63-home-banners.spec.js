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
async function placeBanners(product) {
  const { banners: saved } = await banners({
    action: 'replace',
    banners: [
      { name: 'E2E Monsoon', altText: 'Monsoon sale on power tools', width: 1500, height: 500, productId: product.id },
      { name: 'E2E Delivery', altText: 'Free delivery this week', width: 1200, height: 600 },
      { name: 'E2E Motors', altText: 'New motors are in', width: 1500, height: 500 },
      { name: 'E2E Draft', altText: 'An unreleased wrench', width: 1500, height: 500, productSku: 'AUD-A-DRAFT-01' },
      { name: 'E2E Off', altText: 'Switched off', width: 1500, height: 500, isActive: false },
      { name: 'E2E Later', altText: 'Not yet', width: 1500, height: 500, startAt: tomorrow() },
    ],
  });
  return Object.fromEntries(saved.map((banner) => [banner.name.replace('E2E ', '').toLowerCase(), banner]));
}

/** A seeded retail product on the storefront, for a banner to lead to. */
const linkableProduct = (request) => stockedRetailProduct(request, { quantity: 1 });

const section = (page) => page.getByTestId('home-banners');
const slides = (page) => section(page).getByTestId('home-banner');
const dot = (page, at, of) => section(page).getByRole('button', { name: `Show banner ${at} of ${of}` });
const current = (page) => section(page).locator('[aria-current="true"]');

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
    await expect(main.getByRole('heading', { level: 1, name: 'Marketplace home' })).toBeAttached();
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
    await expect(page.getByRole('heading', { level: 1, name: 'Marketplace home' })).toBeAttached();
    await expect(page.locator('#main-content a[href^="/products/"]').first()).toBeVisible();
    // The only failure is the one stubbed here.
    expect(page.networkFailures.filter((line) => !/\/catalog\/banners — HTTP 503$/.test(line))).toEqual([]);
    expect(page.consoleErrors.filter((line) => !/503/.test(line))).toEqual([]);
  });

  test('the Wholesale Home is left as it was: no banners there', async ({ page, request, signIn }) => {
    await placeBanners(await linkableProduct(request));
    await signIn('b2bBuyer');
    await page.goto('/b2b');
    await settled(page);
    await expect(page.getByRole('heading', { level: 1, name: /source in bulk/i })).toBeVisible();
    await expect(section(page)).toHaveCount(0);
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
