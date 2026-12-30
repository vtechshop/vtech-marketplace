import { test, expect, settled } from '../fixtures.mjs';

/**
 * Placing an order does not ask for the checkout summary again.
 *
 * `usePlaceOrder` used to invalidate every query under ['orders'] — which also
 * matches ['orders', 'checkout-summary'], still mounted on the checkout page
 * when the order came back. The order had just emptied the cart, so the summary
 * refetched 58ms after the 201 and got 400 "Your cart is empty".
 *
 * This drives the real flow — add a product, open checkout, place the order —
 * and watches every request the browser makes.
 */

const SUMMARY = '/api/v1/customer/orders/checkout-summary';
const ORDERS = '/api/v1/customer/orders';
const CART = '/api/v1/customer/cart';

test('placing an order refreshes the order and the cart, and never re-asks for the checkout summary', async ({
  page,
  signIn,
}) => {
  await signIn('customer');

  const requests = [];
  const responses = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) requests.push({ method: request.method(), path: pathname });
  });
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/')) {
      responses.push({ method: response.request().method(), path: pathname, status: response.status() });
    }
  });

  // Something in the cart, the way a person puts it there.
  await page.goto('/products');
  await settled(page);
  await page.locator('#main-content a[href^="/products/"]').first().click();
  await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
  await settled(page);
  await page.getByRole('button', { name: /^add to cart$/i }).click();
  await expect(page.getByText(/added to your cart/i)).toBeVisible();

  // 1. The checkout summary loads before the order exists.
  await page.goto('/checkout');
  await settled(page);
  const placeOrder = page.getByRole('button', { name: /^place order$/i });
  await expect(placeOrder).toBeEnabled();
  expect(
    responses.filter((r) => r.method === 'GET' && r.path === SUMMARY && r.status === 200),
    'checkout never loaded its summary',
  ).not.toHaveLength(0);

  // 2. Place the order.
  const before = requests.length;
  const [created] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === ORDERS && r.request().method() === 'POST'),
    placeOrder.click(),
  ]);
  expect(created.status(), 'the order was not created').toBe(201);
  const orderId = (await created.json()).data.order.id;

  // 7. Straight on to paying for that order. Wait for the payment page itself:
  // `settled` returns at once after an in-app route change, before the page's
  // code has even loaded, and its heading renders only once the order has been
  // fetched. The refetch this spec guards against fired 58ms after the 201 —
  // long before this heading could appear — so waiting cannot hide it.
  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}/pay$`));
  await expect(page.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();
  await settled(page);

  const after = requests.slice(before);

  // 4 + 6. Nothing asked for the summary once the order was placed, so nothing
  // could answer "Your cart is empty".
  expect(
    after.filter((r) => r.path === SUMMARY),
    'the checkout summary was requested again after the order was placed',
  ).toEqual([]);
  expect(responses.filter((r) => r.path === SUMMARY && r.status >= 400)).toEqual([]);

  // 5. The order and the cart were fetched fresh.
  expect(after.some((r) => r.method === 'GET' && r.path === `${ORDERS}/${orderId}`), 'the new order was not fetched').toBe(true);
  expect(after.some((r) => r.method === 'GET' && r.path === CART), 'the cart was not refreshed').toBe(true);

  // 3. The cart is empty.
  await page.goto('/cart');
  await settled(page);
  await expect(page.getByText(/your cart is empty/i)).toBeVisible();

  // 5. The order list includes the new order.
  await page.goto('/orders');
  await settled(page);
  await expect(page.locator(`#main-content a[href="/orders/${orderId}"]`).first()).toBeVisible();

  // Opening checkout again prices the cart as it is now: empty, and said so.
  // That 400 is the page doing its job, so it is judged separately below. The
  // summary may carry a query (`?splitBySeller=true`, multi-seller checkout).
  await page.goto('/checkout');
  await settled(page);
  await expect(page.getByText(/your cart is empty/i).first()).toBeVisible();

  expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
  expect(
    page.networkFailures.filter(
      (line) => !/^GET \S+\/api\/v1\/customer\/orders\/checkout-summary(\?\S*)? — HTTP 400$/.test(line),
    ),
    'unexpected failed API calls',
  ).toEqual([]);
  expect(
    page.networkFailures.filter((line) => /checkout-summary/.test(line)),
    'only the deliberate visit to an empty checkout may answer 400',
  ).toHaveLength(1);
});
