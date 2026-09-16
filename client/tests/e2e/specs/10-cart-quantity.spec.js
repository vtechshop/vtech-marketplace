import { test, expect, settled } from '../fixtures.mjs';

/**
 * The quantity box on a product page.
 *
 * It used to turn whatever was typed into `Number(value)`: an empty box sent 0,
 * and 100 or 1.5 went straight to the server, whose 422 came back on screen as
 * "Request validation failed" with the actual reason hidden. The observed four
 * refusals in a row were a person trying again, not a retry.
 *
 * Now an invalid quantity is explained where it is typed and never sent, and a
 * refusal the server still makes shows the server's own reason. The server's
 * validation is unchanged — the last test forces a bad quantity past the page
 * to prove it still refuses one.
 */

const CART_ITEMS = '/api/v1/customer/cart/items';

/** A retail product whose minimum is 1, so every case below is about the box. */
async function openProductWithMinimumOfOne(page, signIn) {
  await signIn('customer');
  await page.goto('/products');
  await settled(page);

  const hrefs = await page
    .locator('#main-content a[href^="/products/"]')
    .evaluateAll((links) => [...new Set(links.map((link) => link.getAttribute('href')))]);

  for (const href of hrefs) {
    await page.goto(href);
    await settled(page);
    await expect(page.getByLabel(/^quantity$/i)).toBeVisible();
    if ((await page.getByText(/sells in minimums of/i).count()) === 0) return;
  }
  throw new Error('the seeded catalogue has no retail product with a minimum of 1');
}

function recordAdds(page) {
  const adds = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === CART_ITEMS && request.method() === 'POST') {
      adds.push(request.postDataJSON());
    }
  });
  return adds;
}

const quantityBox = (page) => page.getByLabel(/^quantity$/i);
const addButton = (page) => page.getByRole('button', { name: /^add to cart$/i });

test.describe('the quantity on a product page', () => {
  test('a valid whole number is added exactly as typed', async ({ page, signIn }) => {
    await openProductWithMinimumOfOne(page, signIn);
    const adds = recordAdds(page);

    await quantityBox(page).fill('2');
    await expect(quantityBox(page)).not.toHaveAttribute('aria-invalid', 'true');
    await expect(addButton(page)).toBeEnabled();

    const [response] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === CART_ITEMS && r.request().method() === 'POST'),
      addButton(page).click(),
    ]);
    expect(response.status()).toBe(201);
    await expect(page.getByText(/added to your cart/i)).toBeVisible();
    expect(adds).toEqual([expect.objectContaining({ quantity: 2 })]);

    page.expectClean();
  });

  for (const [label, typed, reason] of [
    ['an empty box', '', /enter a quantity/i],
    ['zero', '0', /at least 1/i],
    ['a negative number', '-3', /at least 1/i],
    ['a decimal', '1.5', /whole number/i],
    ['more than the maximum', '100', /at most 99/i],
  ]) {
    test(`${label} is explained where it is typed, and never sent`, async ({ page, signIn }) => {
      await openProductWithMinimumOfOne(page, signIn);
      const adds = recordAdds(page);

      await quantityBox(page).fill(typed);

      await expect(page.getByRole('alert').filter({ hasText: reason })).toBeVisible();
      await expect(quantityBox(page)).toHaveAttribute('aria-invalid', 'true');
      await expect(addButton(page)).toBeDisabled();
      // Not silently corrected into something else.
      await expect(quantityBox(page)).toHaveValue(typed);
      await expect(page.getByText(/request validation failed/i)).toHaveCount(0);

      // Correcting the number clears the explanation and allows the add.
      await quantityBox(page).fill('1');
      await expect(page.getByRole('alert').filter({ hasText: reason })).toHaveCount(0);
      await expect(addButton(page)).toBeEnabled();

      expect(adds, 'an invalid quantity reached the server').toEqual([]);
      page.expectClean();
    });
  }

  test("the server's own quantity reason is shown when it refuses one — once, with no retry", async ({ page, signIn }) => {
    await openProductWithMinimumOfOne(page, signIn);
    const adds = recordAdds(page);

    // The page will no longer send an out-of-range quantity, so rewrite the
    // outgoing request: the REAL server then answers with its real 422.
    await page.route(`**${CART_ITEMS}`, async (route) => {
      const body = route.request().postDataJSON();
      await route.continue({ postData: JSON.stringify({ ...body, quantity: 100 }) });
    });

    await quantityBox(page).fill('5');
    const [response] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === CART_ITEMS && r.request().method() === 'POST'),
      addButton(page).click(),
    ]);
    expect(response.status()).toBe(422);
    const body = await response.json();
    expect(body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'body.quantity' })]));

    // The reason itself, beside the box — not the envelope's generic message.
    await expect(page.getByRole('alert').filter({ hasText: /quantity is too large/i })).toBeVisible();
    await expect(page.getByText(/request validation failed/i)).toHaveCount(0);

    // One refusal is one request: nothing retried it.
    await page.waitForLoadState('networkidle');
    expect(adds).toHaveLength(1);

    // A different number clears the refusal that described the old one.
    await quantityBox(page).fill('4');
    await expect(page.getByText(/quantity is too large/i)).toHaveCount(0);

    expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
    expect(page.networkFailures).toEqual([expect.stringMatching(/^POST \S+\/api\/v1\/customer\/cart\/items — HTTP 422$/)]);
  });
});
