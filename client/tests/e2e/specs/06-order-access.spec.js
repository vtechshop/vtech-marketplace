import { test, expect, settled } from '../fixtures.mjs';

/**
 * Order history is for accounts that can buy.
 *
 * The customer orders API requires ORDER_READ_OWN, which CUSTOMER and B2B_BUYER
 * hold. An account without it — an affiliate who never signed up as a
 * customer, or a legacy VENDOR-only account — used to be offered "Orders" in
 * the navbar and then shown "Could not load your orders / You do not have
 * permission to perform this action" from a 403. The link and the routes now
 * carry the permission the API checks, and a seller who came in through Sell
 * keeps the customer order history they started with.
 */
const ordersLink = (page) => page.locator('header nav').getByRole('link', { name: /^orders$/i });

test.describe('order history access', () => {
  test('an account that cannot buy is not offered order history, and is not sent into a 403', async ({ page, signIn }) => {
    await signIn('affiliate');

    await page.goto('/affiliate');
    await settled(page);
    await expect(ordersLink(page), 'the navbar offers Orders to an account without ORDER_READ_OWN').toHaveCount(0);

    await page.goto('/orders');
    await settled(page);
    await expect(page).toHaveURL(/\/forbidden/);
    await expect(page.getByText(/could not load your orders/i)).toHaveCount(0);

    // No request to the orders API was made, so no 403 was earned.
    page.expectClean();
  });

  test('a customer reaches their orders from the navbar', async ({ page, signIn }) => {
    await signIn('customer');

    await page.goto('/');
    await settled(page);
    await ordersLink(page).click();

    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByRole('heading', { name: /your orders/i })).toBeVisible();
    await expect(page.getByText(/could not load your orders/i)).toHaveCount(0);
    page.expectClean();
  });

  test('a seller who registered through Sell keeps their customer order history', async ({ page, signIn }) => {
    await signIn('vendor');

    await page.goto('/orders');
    await settled(page);

    await expect(page.getByRole('heading', { name: /your orders/i })).toBeVisible();
    await expect(page.getByText(/could not load your orders|do not have permission/i)).toHaveCount(0);
    await expect(ordersLink(page)).toHaveCount(1);
    page.expectClean();
  });
});
