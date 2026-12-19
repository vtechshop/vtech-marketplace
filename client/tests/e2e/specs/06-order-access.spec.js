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
  /**
   * RETARGETED, BECAUSE THE PREMISE CHANGED.
   *
   * This asserted that an affiliate has no ORDER_READ_OWN and so is offered no
   * Orders link. Joining the programme no longer replaces the account's roles:
   * an affiliate applies on Create Account as a CUSTOMER, and approval adds
   * AFFILIATE to that same account - claiming the role at signup used to COST
   * the person the buying permissions their signup had granted them.
   *
   * So an affiliate keeps customer order history, exactly as this file's header
   * says a seller does. What still matters, and is what is asserted here, is
   * that the navbar and the route agree with the API: the link is offered, it
   * leads somewhere that loads, and nothing earns a 403.
   */
  test('an affiliate keeps the customer order history their signup granted', async ({ page, signIn }) => {
    await signIn('affiliate');

    await page.goto('/affiliate');
    await settled(page);
    await expect(ordersLink(page), 'an affiliate holds ORDER_READ_OWN and should be offered Orders').toHaveCount(1);

    await page.goto('/orders');
    await settled(page);

    // Not bounced, and not shown the error a 403 would produce.
    await expect(page).not.toHaveURL(/\/forbidden/);
    await expect(page.getByText(/could not load your orders/i)).toHaveCount(0);

    // The orders API answered; nothing earned a 403.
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
