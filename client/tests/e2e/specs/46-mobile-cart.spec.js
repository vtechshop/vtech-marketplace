import { test, expect, settled, stockedRetailProduct, productCard } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  THE CART, WORKED BY TOUCH
 * ==========================================================================
 *
 * 10-cart-quantity holds the quantity box on a product page, and
 * 09-checkout-summary walks straight through the cart to checkout. Nothing in
 * the suite stays ON the cart page and works it: changes a quantity there,
 * checks the totals, reloads, follows a line back to its product, removes it.
 * On a phone that page is where a shopper's thumbs spend their time, so it is
 * done here with taps.
 *
 * THE FIGURES ARE THE SERVER'S. After every change the page is compared with
 * what the cart endpoint answered — the line total, the item count, the
 * subtotal — formatted with the application's own `formatMoney`. Nothing is
 * priced by this test.
 *
 * PHONE ONLY, AND WHICHEVER PHONE THE RUN IS. Like the other mobile specs,
 * this sets no device of its own: skipped under a project that is not a phone,
 * and under one that is, it first checks the page really is that project's
 * device.
 */

test.skip(({ isMobile }) => !isMobile, 'a phone journey: runs only under a mobile device project');

/** The page really is running as the device this project asks for. */
async function expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch }) {
  expect(hasTouch, 'this project has no touch').toBe(true);
  expect(page.viewportSize()).toEqual(viewport);

  const seen = await page.evaluate(() => ({
    width: window.innerWidth,
    scale: window.devicePixelRatio,
    agent: navigator.userAgent,
    vendor: navigator.vendor,
    touchEvents: 'ontouchstart' in window,
    chrome: typeof window.chrome,
  }));

  // A fractional scale can round a visible window's width by a pixel.
  expect(Math.abs(seen.width - viewport.width), `the page is ${seen.width}px wide`).toBeLessThanOrEqual(1);
  expect(seen.scale).toBeCloseTo(deviceScaleFactor, 3);
  expect(seen.agent).toBe(userAgent);
  expect(seen.agent).toMatch(/Mobile/);
  expect(seen.touchEvents, 'the page has no touch events').toBe(true);
  if (browserName === 'webkit') {
    expect(seen.vendor).toBe('Apple Computer, Inc.');
    expect(seen.chrome, 'a Chromium page is answering as WebKit').toBe('undefined');
  }
  if (browserName === 'chromium') expect(seen.vendor).toBe('Google Inc.');
}

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A control the shopper must press is fully inside the screen's width. */
async function expectInsideTheScreen(page, locator, what) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  expect(box, `${what} has no box`).not.toBeNull();
  const { width } = page.viewportSize();
  expect(box.x, `${what} starts off the left edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs off the right edge`).toBeLessThanOrEqual(width + 1);
}

const main = (page) => page.locator('#main-content');

/** The next answer from a cart endpoint, by method and path. */
const cartAnswer = (page, method, path = /^\/api\/v1\/customer\/cart(\/items(\/[0-9a-f]{24})?)?$/) =>
  page.waitForResponse((r) => r.request().method() === method && path.test(new URL(r.url()).pathname));

/** The cart page shows exactly what the server's cart says. */
async function expectPageMatches(page, cart, name) {
  const [line] = cart.lines;
  expect(cart.lines, 'the cart should hold this one product').toHaveLength(1);
  await expect(main(page).getByLabel(`Quantity for ${name}`)).toHaveValue(String(line.quantity));
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText(`(${cart.summary.itemCount})`);
  await expect(main(page)).toContainText(`Items (${cart.summary.totalQuantity})`);
  // The line's own total, and what one costs.
  await expect(main(page)).toContainText(formatMoney(line.lineTotal));
  await expect(main(page)).toContainText(`${formatMoney(line.unitPrice)} each`);
  expect(line.lineTotal, 'the server priced the line as something other than quantity × price').toBe(
    line.unitPrice * line.quantity,
  );
  // The subtotal, where the summary states it.
  await expect(main(page).getByText('Subtotal', { exact: true }).locator('xpath=following-sibling::span[1]')).toHaveText(
    formatMoney(cart.summary.subtotal),
  );
}

test.describe('the cart on a phone', () => {
  test('is filled from a product, changed, reloaded, followed back to its product, and emptied — by tapping', async ({
    page,
    signIn,
    request,
    browserName,
    viewport,
    deviceScaleFactor,
    userAgent,
    hasTouch,
  }) => {
    // A product that can be bought, whatever earlier specs bought before this one.
    const retail = await stockedRetailProduct(request, { quantity: 10 });
    await signIn('customer');

    // A clean start, the way a shopper would make one: the cart's own control.
    await page.goto('/cart');
    await settled(page);
    await expectTheProjectsDevice(page, { browserName, viewport, deviceScaleFactor, userAgent, hasTouch });
    const clear = main(page).getByRole('button', { name: /^clear cart$/i });
    if (await clear.count()) {
      await clear.tap();
    }
    // EMPTY: said plainly, with a way back to the catalogue that fits the screen.
    await expect(main(page).getByText('Your cart is empty')).toBeVisible();
    const browse = main(page).getByRole('link', { name: /browse products/i });
    await expectInsideTheScreen(page, browse, 'Browse products');
    expect(await sideways(page), 'the empty cart scrolls sideways').toBeLessThanOrEqual(1);

    // To the catalogue from the empty cart, and into a product.
    await browse.tap();
    await expect(page).toHaveURL(/\/products$/);
    await settled(page);
    const product = productCard(page, retail);
    await product.tap();
    await expect(page).toHaveURL(/\/products\/[0-9a-f]{24}$/);
    await settled(page);
    const heading = main(page).getByRole('heading', { level: 1 }).first();
    await expect(heading).not.toHaveText(/^all products$/i);
    const name = (await heading.innerText()).trim();
    const productPath = new URL(page.url()).pathname;

    // ADD: two of them, typed into the quantity box and sent with a tap.
    const minimumNote = await main(page).getByText(/sells in minimums of (\d+)/i).allInnerTexts();
    const minimum = minimumNote.length ? Number(/(\d+)/.exec(minimumNote[0])[1]) : 1;
    const first = minimum + 1;
    const quantity = main(page).getByLabel(/^quantity$/i);
    await quantity.tap();
    await quantity.fill(String(first));
    const added = cartAnswer(page, 'POST', /^\/api\/v1\/customer\/cart\/items$/);
    await main(page).getByRole('button', { name: /^add to cart$/i }).tap();
    const addedAnswer = await added;
    expect(addedAnswer.status()).toBe(201);
    expect(addedAnswer.request().postDataJSON().quantity).toBe(first);
    await expect(main(page).getByText(/added to your cart/i)).toBeVisible();

    // THE CART, from the phone header's own button.
    const headerCart = page.locator('header').getByRole('button', { name: /cart/i });
    await expectInsideTheScreen(page, headerCart, 'the header cart button');
    await headerCart.tap();
    await expect(page).toHaveURL(/\/cart$/);
    await settled(page);
    // The cart the server answered the add with is the one the page now shows:
    // the application keeps it, and does not ask again just to open the page.
    let cart = (await addedAnswer.json()).data.cart;
    expect(cart.lines[0].quantity).toBe(first);
    await expectPageMatches(page, cart, name);

    // Everything a thumb has to reach on this page is on the screen.
    const box = main(page).getByLabel(`Quantity for ${name}`);
    const remove = main(page).getByRole('button', { name: /^remove$/i });
    const checkout = main(page).getByRole('button', { name: /^proceed to checkout$/i });
    await expectInsideTheScreen(page, box, 'the quantity box');
    await expectInsideTheScreen(page, remove, 'Remove');
    await expectInsideTheScreen(page, main(page).getByRole('button', { name: /^clear cart$/i }), 'Clear cart');
    await expectInsideTheScreen(page, checkout, 'Proceed to checkout');
    await expect(checkout).toBeEnabled();
    expect(await sideways(page), 'the cart scrolls sideways').toBeLessThanOrEqual(1);

    // CHANGE THE QUANTITY here: the cart saves it when the box is left.
    const second = first + 1;
    await box.tap();
    await box.fill(String(second));
    const updated = cartAnswer(page, 'PATCH', /^\/api\/v1\/customer\/cart\/items\/[0-9a-f]{24}$/);
    await main(page).getByRole('heading', { level: 1 }).tap();
    const updatedAnswer = await updated;
    expect(updatedAnswer.status()).toBe(200);
    cart = (await updatedAnswer.json()).data.cart;
    expect(cart.lines[0].quantity).toBe(second);
    await expectPageMatches(page, cart, name);

    // IT IS THE SERVER'S CART: a reload brings the same thing back.
    const reloaded = cartAnswer(page, 'GET', /^\/api\/v1\/customer\/cart$/);
    await page.reload();
    cart = (await (await reloaded).json()).data.cart;
    await settled(page);
    expect(cart.lines[0].quantity).toBe(second);
    await expectPageMatches(page, cart, name);

    // A line leads back to its product, and the header brings the shopper back.
    await main(page).getByRole('link', { name, exact: true }).tap();
    await expect(page).toHaveURL(new RegExp(`${productPath}$`));
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1 }).first()).toHaveText(name);
    await page.locator('header').getByRole('button', { name: /cart/i }).tap();
    await expect(page).toHaveURL(/\/cart$/);
    await settled(page);
    await expect(main(page).getByLabel(`Quantity for ${name}`)).toHaveValue(String(second));

    // REMOVE the line: the cart is empty again, and says so.
    const removed = cartAnswer(page, 'DELETE', /^\/api\/v1\/customer\/cart\/items\/[0-9a-f]{24}$/);
    await main(page).getByRole('button', { name: /^remove$/i }).tap();
    const removedAnswer = await removed;
    expect(removedAnswer.status()).toBe(200);
    expect((await removedAnswer.json()).data.cart.lines).toEqual([]);
    await expect(main(page).getByText('Your cart is empty')).toBeVisible();
    await expect(main(page).getByLabel(/^Quantity for /)).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /^proceed to checkout$/i })).toHaveCount(0);
    expect(await sideways(page), 'the emptied cart scrolls sideways').toBeLessThanOrEqual(1);

    page.expectClean();
  });
});
