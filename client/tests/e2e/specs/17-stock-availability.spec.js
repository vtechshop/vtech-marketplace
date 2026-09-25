import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  STOCK ON THE STOREFRONT — SHOWN BEFORE CHECKOUT, STILL DECIDED AT CHECKOUT
 * ==========================================================================
 *
 * The defect: checkout said "… does not have enough stock. Only 0 left." about
 * a product whose page still offered "Quantity 1" and a live Add to cart, and
 * nothing on Home or in the catalogue had said a word about stock.
 *
 * The storefront now shows the server's stock BAND — never a count — on cards,
 * on the product page, in the cart and at checkout. Checkout's own refusal is
 * unchanged and still shown word for word.
 *
 * STOCK IS SET THROUGH THE SELLER'S OWN API, in this isolated test database,
 * the way a seller would set it — and put back afterwards, so no other spec
 * inherits a sold-out product.
 */

const API = `${API_URL}/api/v1`;
const PLENTY = 50;

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, {
    data: { email: ACCOUNTS[role], password: PASSWORD },
  });
  expect(response.status(), `could not sign ${role} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

/**
 * A retail product the seeded vendor owns and Home actually shows, so one
 * product can be followed across Home, the catalogue and its own page.
 */
async function vendorProductOnHome(request) {
  const token = await tokenFor(request, 'vendor');
  const home = (await (await request.get(`${API}/catalog/home`)).json()).data;
  const onHome = [...home.newArrivals, ...(home.deals ?? [])];

  const stock = await request.get(`${API}/vendor/inventory?limit=100`, bearer(token));
  // Keyed by the row's `product.id`: the list populates the product, so its
  // `productId` field is not a plain id there.
  const owned = new Map(
    (await stock.json()).data.filter((row) => row.product).map((row) => [row.product.id, row]),
  );

  const product = onHome.find((item) => {
    const row = owned.get(item.id);
    return row && row.mode === 'SHARED' && row.trackInventory;
  });
  expect(
    product,
    `Home shows no tracked product owned by the seeded vendor (${onHome.length} on Home, ${owned.size} owned)`,
  ).toBeTruthy();

  return { token, id: product.id, name: product.name, onHand: owned.get(product.id).buckets.ALL.onHand };
}

/** Set what is AVAILABLE, carrying any units live orders have reserved. */
async function setAvailable(request, product, available) {
  const current = await request.get(`${API}/vendor/inventory/${product.id}`, bearer(product.token));
  const { reserved } = (await current.json()).data.inventory.buckets.ALL;

  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(product.token),
    data: { setTo: reserved + available, reason: 'E2E stock display check' },
  });
  expect(response.status(), 'the seller API refused the stock change').toBe(200);
}

async function restore(request, product) {
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(product.token),
    data: { setTo: product.onHand, reason: 'E2E stock display check — restore' },
  });
}

const cardsFor = (page, product) => page.locator(`#main-content a[href="/products/${product.id}"]`);
const addButton = (page) => page.getByRole('button', { name: /^add to cart$/i });
const quantityBox = (page) => page.getByLabel(/^quantity$/i);
const stockLine = (page) => page.locator('#main-content p[data-stock]');

/** Empties the signed-in customer's cart through the page, not a second session. */
async function emptyCart(page) {
  await page.goto('/cart');
  await settled(page);
  const clear = page.getByRole('button', { name: /^clear cart$/i });
  if (await clear.count()) {
    await clear.click();
    await expect(page.getByText(/your cart is empty/i)).toBeVisible();
  }
}

/** The one refusal these checkout tests expect; anything else is still a failure. */
function expectOnlyTheStockRefusal(page) {
  expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
  expect(page.networkFailures).toEqual([
    expect.stringMatching(/^POST .*\/api\/v1\/customer\/orders — HTTP 400$/),
  ]);
}

test.describe('stock on product cards', () => {
  test('a sold-out product says "Out of stock" on Home and in the catalogue', async ({ page, request }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, 0);

      await page.goto('/');
      await settled(page);
      const homeCards = cardsFor(page, product);
      await expect(homeCards.first()).toBeVisible();
      for (const card of await homeCards.all()) {
        await expect(card).toContainText('Out of stock');
      }

      await page.goto('/products');
      await settled(page);
      await expect(cardsFor(page, product).first()).toContainText('Out of stock');

      // On a phone's two-column grid the label stays inside the card's image
      // and clear of the discount label in the opposite corner.
      await page.setViewportSize({ width: 390, height: 900 });
      await page.waitForTimeout(150);
      const card = cardsFor(page, product).first();
      await card.scrollIntoViewIfNeeded();
      const geometry = await card.evaluate((link) => {
        const box = (el) => el?.getBoundingClientRect();
        const image = box(link.querySelector('.aspect-square'));
        const label = box(link.querySelector('[data-stock]'));
        const discount = box(link.querySelector('.absolute.left-2.top-2'));
        return { image, label, discount, pageWidth: document.documentElement.scrollWidth };
      });
      expect(geometry.label.left).toBeGreaterThanOrEqual(geometry.image.left);
      expect(geometry.label.right).toBeLessThanOrEqual(geometry.image.right);
      expect(geometry.label.bottom).toBeLessThanOrEqual(geometry.image.bottom);
      if (geometry.discount) {
        expect(geometry.label.top, 'the stock label ran into the discount label').toBeGreaterThanOrEqual(
          geometry.discount.bottom,
        );
      }
      expect(geometry.pageWidth, 'the catalogue scrolls sideways on a phone').toBeLessThanOrEqual(390);

      page.expectClean();
    } finally {
      await restore(request, product);
    }
  });

  test('low stock says "Only a few left", and plentiful stock says nothing', async ({ page, request }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, 1);
      await page.goto('/');
      await settled(page);
      await expect(cardsFor(page, product).first()).toContainText('Only a few left');
      // A band, never the number behind it.
      await expect(cardsFor(page, product).first()).not.toContainText(/only 1 left/i);

      await setAvailable(request, product, PLENTY);
      await page.reload();
      await settled(page);
      const card = cardsFor(page, product).first();
      await expect(card).toBeVisible();
      await expect(card).not.toContainText(/out of stock|only a few left|in stock/i);

      page.expectClean();
    } finally {
      await restore(request, product);
    }
  });
});

test.describe('stock on the product page', () => {
  test('at zero: "Out of stock", quantity and Add to cart disabled, nothing can be sent', async ({
    page,
    signIn,
    request,
  }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, 0);
      await signIn('customer');

      const adds = [];
      page.on('request', (req) => {
        if (req.method() === 'POST' && /\/customer\/cart\/items$/.test(req.url())) adds.push(req.url());
      });

      await page.goto(`/products/${product.id}`);
      await settled(page);

      await expect(stockLine(page)).toHaveText('Out of stock');
      await expect(addButton(page)).toBeDisabled();
      await expect(quantityBox(page)).toBeDisabled();
      await expect(quantityBox(page)).toHaveValue('0');
      // Both disabled controls say why.
      const stockId = await stockLine(page).getAttribute('id');
      await expect(addButton(page)).toHaveAttribute('aria-describedby', stockId);
      await expect(quantityBox(page)).toHaveAttribute('aria-describedby', stockId);
      // No invented validation message about a quantity nobody can type.
      await expect(page.getByRole('alert')).toHaveCount(0);

      await addButton(page).click({ force: true }).catch(() => {});
      await page.waitForTimeout(300);
      expect(adds, 'a sold-out product was sent to the cart').toEqual([]);

      // Saving it for later is still allowed.
      await expect(page.getByRole('button', { name: /save for later|saved/i })).toBeEnabled();

      page.expectClean();
    } finally {
      await restore(request, product);
    }
  });

  test('at one: "Only a few left", and still buyable', async ({ page, signIn, request }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, 1);
      await signIn('customer');
      await page.goto(`/products/${product.id}`);
      await settled(page);

      await expect(stockLine(page)).toHaveText('Only a few left');
      await expect(page.locator('#main-content')).not.toContainText(/only 1 left/i);
      await expect(quantityBox(page)).toBeEnabled();
      await expect(addButton(page)).toBeEnabled();

      page.expectClean();
    } finally {
      await restore(request, product);
    }
  });

  test('with plenty: "In stock"', async ({ page, request }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, PLENTY);
      await page.goto(`/products/${product.id}`);
      await settled(page);

      await expect(stockLine(page)).toHaveText('In stock');
      await expect(addButton(page)).toBeEnabled();

      page.expectClean();
    } finally {
      await restore(request, product);
    }
  });
});

test.describe('checkout is still the authority on stock', () => {
  test('more than is in stock is refused with the server’s own reason', async ({ page, signIn, request }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, 1);
      await signIn('customer');
      await emptyCart(page);

      // The page does not cap the quantity at a count it is never given…
      await page.goto(`/products/${product.id}`);
      await settled(page);
      await quantityBox(page).fill('2');
      await addButton(page).click();
      await expect(page.getByText(/added to your cart/i)).toBeVisible();

      // …so checkout refuses it, exactly as before, and says why.
      await page.goto('/checkout');
      await settled(page);
      await page.getByRole('button', { name: /^place order$/i }).click();

      const refusal = page.getByRole('alert').filter({ hasText: /does not have enough stock/i });
      await expect(refusal).toContainText(`${product.name} does not have enough stock. Only 1 left.`);
      await expect(refusal.getByRole('link', { name: /review your cart/i })).toBeVisible();
      await expect(page).toHaveURL(/\/checkout$/);

      await emptyCart(page);
      expectOnlyTheStockRefusal(page);
    } finally {
      await restore(request, product);
    }
  });

  test('stock that sells out while checkout is open is shown after the refusal, without a reload', async ({
    page,
    signIn,
    request,
  }) => {
    const product = await vendorProductOnHome(request);
    try {
      await setAvailable(request, product, PLENTY);
      await signIn('customer');
      await emptyCart(page);

      await page.goto(`/products/${product.id}`);
      await settled(page);
      await addButton(page).click();
      await expect(page.getByText(/added to your cart/i)).toBeVisible();

      await page.goto('/checkout');
      await settled(page);
      const items = page.locator('#main-content li').filter({ hasText: product.name });
      await expect(items).toBeVisible();
      await expect(items).not.toContainText('Out of stock');

      // Somebody else buys the last one while this page is open.
      await setAvailable(request, product, 0);

      const cartRefetch = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' && /\/api\/v1\/customer\/cart$/.test(response.url()),
      );
      await page.getByRole('button', { name: /^place order$/i }).click();

      // The server's refusal, verbatim — not softened, not replaced.
      await expect(page.getByRole('alert')).toContainText(
        `${product.name} does not have enough stock. Only 0 left.`,
      );
      // And the page learned the new state on its own.
      await cartRefetch;
      await expect(items).toContainText('Out of stock');

      // Back on the product page the offer is withdrawn.
      await page.goto(`/products/${product.id}`);
      await settled(page);
      await expect(stockLine(page)).toHaveText('Out of stock');
      await expect(addButton(page)).toBeDisabled();

      // The cart labels the line and explains it before checkout is tried again.
      await page.goto('/cart');
      await settled(page);
      await expect(page.locator('#main-content li').filter({ hasText: product.name })).toContainText(
        'Out of stock',
      );
      await expect(page.getByRole('status').filter({ hasText: /out of stock/i })).toBeVisible();

      await emptyCart(page);
      expectOnlyTheStockRefusal(page);
    } finally {
      await restore(request, product);
    }
  });
});
