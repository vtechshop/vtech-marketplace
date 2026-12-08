import { test, expect, settled, stockedRetailProduct, API_URL, ACCOUNTS, PASSWORD } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  "ASK AI" AND ALL CATEGORIES
 * ==========================================================================
 *
 * Ask AI: for signed-in shoppers, from the floating button on the shopping
 * pages and from Contact; it answers from the live catalogue, the published
 * policies and the person's own orders, shows what it found as cards, and
 * always offers a person. The e2e stack runs the offline stand-in, which picks
 * its lookup from plain words — so each question below names its subject.
 *
 * All Categories: the left rail of categories with pictures, the chosen one on
 * the right, its count and "View all" into the catalogue, from the same
 * endpoint the app's Categories tab reads.
 */

const main = (page) => page.locator('main');
const panel = (page) => page.getByTestId('assistant-panel');

async function openAssistant(page) {
  await page.getByTestId('assistant-open').click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole('heading', { name: 'Ask AI' })).toBeVisible();
}

async function ask(page, text) {
  const answered = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/v1/support/assistant/messages' && r.request().method() === 'POST',
  );
  await panel(page).getByTestId('assistant-input').fill(text);
  await panel(page).getByTestId('assistant-send').click();
  const response = await answered;
  expect(response.status()).toBe(200);
  return response.json();
}

test.describe('Ask AI', () => {
  test('is not offered to someone signed out', async ({ page }) => {
    await page.goto('/');
    await settled(page);
    await expect(page.getByTestId('assistant-open')).toHaveCount(0);
    await page.goto('/contact');
    await settled(page);
    await expect(page.getByTestId('contact-ask-ai')).toHaveCount(0);
    page.expectClean();
  });

  test('a shopper opens it from Home, starts from a suggestion, and gets an answer from the published policy', async ({
    page,
    signIn,
  }) => {
    await signIn('customer');
    await page.goto('/');
    await settled(page);
    await openAssistant(page);

    await expect(panel(page).getByTestId('assistant-welcome')).toContainText('how can I help you today?');
    await expect(panel(page)).toContainText('AI-generated answers may not always be correct.');
    await expect(panel(page).getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/919944556683');

    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/support/assistant/messages');
    await panel(page).getByRole('button', { name: 'How do refunds work?' }).click();
    expect((await answered).status()).toBe(200);

    await expect(panel(page).getByTestId('assistant-message-user')).toHaveText('How do refunds work?');
    await expect(panel(page).getByTestId('assistant-message-assistant')).toContainText(
      'From the Refund & Cancellation Policy',
    );
    await expect(panel(page)).toContainText(/questions? left today/);

    // Closing keeps the conversation; opening shows it again.
    await panel(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await openAssistant(page);
    await expect(panel(page).getByTestId('assistant-message-user')).toHaveText('How do refunds work?');
    page.expectClean();
  });

  test('finds a real product and opens it from its card', async ({ page, signIn, request }) => {
    const product = await stockedRetailProduct(request);
    await signIn('customer');
    await page.goto('/products');
    await settled(page);
    await openAssistant(page);

    const body = await ask(page, product.name);
    expect(body.data.reply.products.map((card) => card.id)).toContain(product.id);

    const card = panel(page).getByTestId('assistant-product').filter({ hasText: product.name }).first();
    await expect(card).toBeVisible();
    await card.click();
    await expect(page).toHaveURL(new RegExp(`/products/${product.id}$`));
    await expect(panel(page)).toHaveCount(0);
    page.expectClean();
  });

  test('answers about the shopper’s own orders — and only theirs', async ({ page, signIn, request }) => {
    await signIn('customer');
    await page.goto('/orders');
    await settled(page);
    await openAssistant(page);

    const body = await ask(page, 'Where is my order?');

    // What the server answered is the person's own order list, as /customer/orders has it.
    const login = await request.post(`${API_URL}/api/v1/auth/login`, {
      data: { email: ACCOUNTS.customer, password: PASSWORD },
    });
    const token = (await login.json()).data.accessToken;
    const mine = await (
      await request.get(`${API_URL}/api/v1/customer/orders?limit=50`, { headers: { Authorization: `Bearer ${token}` } })
    ).json();
    const myNumbers = new Set(mine.data.map((order) => order.orderNumber));
    for (const card of body.data.reply.orders) expect(myNumbers.has(card.orderNumber)).toBe(true);

    if (body.data.reply.orders.length > 0) {
      await expect(panel(page).getByTestId('assistant-order').first()).toBeVisible();
    } else {
      await expect(panel(page).getByTestId('assistant-message-assistant')).toContainText('You have no orders yet.');
    }
    page.expectClean();
  });

  test('Contact offers it too', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/contact');
    await settled(page);

    await page.getByTestId('contact-ask-ai').click();
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    page.expectClean();
  });

  test('when the server cannot be reached it says so and retries — it never claims to be switched off', async ({
    page,
    signIn,
  }) => {
    await signIn('customer');
    // The status read fails (as while a sleeping server wakes up), then recovers.
    // Set before Home loads: the page reads the status as soon as it opens.
    let failing = true;
    await page.route('**/api/v1/support/assistant', (route) =>
      failing && route.request().method() === 'GET'
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{"success":false,"message":"Unavailable"}' })
        : route.continue(),
    );
    await page.goto('/');
    await settled(page);

    await openAssistant(page);
    await expect(panel(page).getByTestId('assistant-unreachable')).toBeVisible();
    await expect(panel(page).getByText('Ask AI is not switched on yet.')).toHaveCount(0);

    failing = false;
    await panel(page).getByTestId('assistant-retry').click();
    await expect(panel(page).getByTestId('assistant-welcome')).toBeVisible();
  });

  test('the floating button stays off checkout', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/checkout');
    await settled(page);
    await expect(page.getByTestId('assistant-open')).toHaveCount(0);
  });
});

test.describe('All Categories', () => {
  test('is in the header, lists every category with something to buy, and leads into the catalogue', async ({
    page,
    request,
  }) => {
    const browse = await (await request.get(`${API_URL}/api/v1/catalog/categories/browse`)).json();
    const categories = browse.data.categories;

    await page.goto('/');
    await settled(page);
    await page.locator('header').getByRole('link', { name: 'Categories', exact: true }).first().click();
    await expect(page).toHaveURL(/\/categories$/);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'All Categories' })).toBeVisible();

    if (categories.length === 0) {
      await expect(main(page).getByText('No categories yet')).toBeVisible();
      page.expectClean();
      return;
    }

    const rail = main(page).getByRole('navigation', { name: 'Categories' });
    await expect(rail.getByRole('button')).toHaveCount(categories.length);
    for (const category of categories) await expect(rail.getByTestId(`category-rail-${category.slug}`)).toBeVisible();

    // The first is chosen to begin with.
    const [first] = categories;
    const selected = main(page).getByTestId('category-selected');
    await expect(selected.getByRole('heading', { level: 2, name: first.name })).toBeVisible();
    await expect(selected).toContainText(`${first.productCount} ${first.productCount === 1 ? 'product' : 'products'}`);

    // Choosing another puts it in the address.
    const last = categories[categories.length - 1];
    await rail.getByTestId(`category-rail-${last.slug}`).click();
    await expect(page).toHaveURL(new RegExp(`/categories\\?c=${last.id}$`));
    await expect(selected.getByRole('heading', { level: 2, name: last.name })).toBeVisible();

    await selected.getByTestId('category-view-all').click();
    await expect(page).toHaveURL(new RegExp(`/products\\?category=${last.id}$`));
    page.expectClean();
  });

  test('does not scroll sideways on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/categories');
    await settled(page);
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways).toBeLessThanOrEqual(0);
    page.expectClean();
  });
});
