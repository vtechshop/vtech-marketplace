import { test, expect, settled } from '../fixtures.mjs';
import { BUSINESS, expectNothingInvented, expectOperatorContact } from '../legalOperator.mjs';
import { REPLACEMENT_WINDOW, SELLER_TERMS } from '../../../src/config/business.js';

/**
 * The pages added with the Khirana Mart identity: Shipping & Delivery, Seller
 * Terms, About, and Delete your account.
 *
 * Each is public — read before an account exists, or after the app is gone —
 * each prints VTech's published details and nothing invented, and each states
 * only what the platform does: the owner's figures where the owner gave them
 * (0% product commission, 7-day hold), and no promise where none was made (no delivery
 * date, no deletion deadline).
 */

const main = (page) => page.locator('main');
const section = (page, id) => main(page).locator(`article section#${id}`);
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const PAGES = [
  { path: '/shipping-policy', heading: 'Shipping & Delivery Policy', lastUpdated: BUSINESS.shippingPolicyLastUpdated },
  { path: '/seller-terms', heading: 'Seller Terms', lastUpdated: BUSINESS.sellerTermsLastUpdated },
  { path: '/about', heading: `About ${BUSINESS.brandName}`, lastUpdated: null },
  { path: '/account-deletion', heading: 'Delete your account', lastUpdated: null },
];

for (const { path, heading, lastUpdated } of PAGES) {
  test.describe(`${path}`, () => {
    test('opens with no session, and prints the operator’s published details', async ({ page }) => {
      await page.goto(path);
      await settled(page);

      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(main(page).getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await expect(page).toHaveTitle(new RegExp(heading));
      await expect(main(page).getByText('Page not found')).toHaveCount(0);
      if (lastUpdated) await expect(main(page).getByText(`Last updated: ${lastUpdated}`)).toBeVisible();

      await expectOperatorContact(main(page));
      expectNothingInvented(await main(page).innerText());
      page.expectClean();
    });

    test('is reached from the footer', async ({ page }) => {
      await page.goto('/');
      await settled(page);

      await page.locator('footer').locator(`a[href="${path}"]`).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1, name: heading })).toBeVisible();
    });

    test('does not scroll sideways on a phone', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto(path);
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
      expect(await sideways(page)).toBe(0);
    });
  });
}

test.describe('the Shipping & Delivery Policy', () => {
  test('says each seller delivers on their own terms, and promises no date or coverage', async ({ page }) => {
    await page.goto('/shipping-policy');
    await settled(page);
    const text = await main(page).innerText();

    await expect(section(page, 'overview')).toContainText('each seller dispatches and delivers the products they sell');
    await expect(section(page, 'retail-charges')).toContainText('the highest charge among those products');
    // Serviceable PIN codes are recorded but not checked at checkout, and the page says so.
    await expect(section(page, 'delivery-areas')).toContainText(
      'does not currently check your delivery address against them',
    );
    await expect(section(page, 'wholesale').getByRole('link', { name: 'Wholesale orders' })).toHaveAttribute(
      'href',
      '/b2b/orders',
    );
    expect(text.toLowerCase()).not.toMatch(/guaranteed delivery|free shipping on all|within \d+ (business |working )?days/);
  });

  test('sends a damaged, wrong or incomplete retail delivery to the Return & Replacement Policy', async ({ page }) => {
    await page.goto('/shipping-policy');
    await settled(page);

    const problems = section(page, 'problems');
    await expect(problems.getByRole('link', { name: 'Return & Replacement Policy' })).toHaveAttribute(
      'href',
      '/return-replacement-policy',
    );
    await expect(problems.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute('href', '/refund-policy');
    await expect(main(page)).not.toContainText('Refund & Cancellation');
  });
});

test.describe('the Seller Terms', () => {
  test('state the commission and the Cashfree Easy Split money flow', async ({ page }) => {
    await page.goto('/seller-terms');
    await settled(page);

    expect(SELLER_TERMS.commissionPercent).toBe(0);
    await expect(section(page, 'fees')).toContainText(
      `the platform’s product commission is ${SELLER_TERMS.commissionPercent}% on every order you fulfil`,
    );
    await expect(section(page, 'fees')).toContainText('online, cash on delivery or otherwise');
    // The affiliate's commission is the affiliate's, and said so separately.
    await expect(section(page, 'fees')).toContainText('It is paid to the affiliate, not kept by the platform.');
    await expect(section(page, 'fees')).not.toContainText('10%');
    // The gateway's charges are the vendor's; the fee and advertising are apart from sale payments.
    await expect(section(page, 'fees')).toContainText('deducted from your share of the payment for that order');
    await expect(section(page, 'fees')).toContainText(
      'The payment gateway’s processing charges on the payments for your sales are borne by you',
    );
    await expect(section(page, 'fees')).toContainText('Neither is deducted from your share of an order, and neither is a product commission.');

    // Cashfree Easy Split: the vendor's share goes to the vendor; the platform holds none of it.
    const payments = section(page, 'payments');
    await expect(payments).toContainText('Using Cashfree’s Easy Split service');
    await expect(payments).toContainText('your share is allocated by Cashfree directly to you');
    await expect(payments).toContainText('the platform does not receive, hold or pay out the money for your product sales');
    await expect(payments).toContainText('plus the tax and the delivery charge for your part of the order');
    // The old hold-then-payout model is described nowhere in the Seller Terms.
    const terms = main(page);
    for (const gone of [
      'Earnings and Payouts',
      'held until the buyer’s replacement window has closed',
      'become payable',
      'Payable earnings',
      'registered for payouts',
      'not currently included in your earnings',
      'holding period',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      await expect(terms, gone).not.toContainText(gone);
    }
    await expect(page.locator('#payouts')).toHaveCount(0);

    // The vendor stays responsible for fulfilment and refunds.
    await expect(section(page, 'returns')).toContainText(
      'You remain responsible, subject to applicable law, for fulfilling your orders and for the shipping, returns, refunds, replacements and support of the products you sell.',
    );
    await expect(section(page, 'returns')).toContainText('it is taken from your share of the payment for that order');
    const days = REPLACEMENT_WINDOW.requestCalendarDays;
    // Replacements: the platform's 7-day request window, linked to the policy.
    await expect(section(page, 'returns')).toContainText(`until the end of the ${days}th calendar day after delivery`);
    await expect(section(page, 'returns').getByRole('link', { name: 'Return & Replacement Policy' })).toHaveAttribute(
      'href',
      '/return-replacement-policy',
    );
    await expect(section(page, 'returns')).not.toContainText('whether a replacement is available');
    await expect(section(page, 'introduction')).toContainText(
      `${BUSINESS.operatorName}, which operates ${BUSINESS.brandName}`,
    );
    await expect(section(page, 'introduction')).toContainText('You accept these Seller Terms when you submit your seller application');
  });
});

test.describe('Delete your account', () => {
  test('opens a written-out request to the support address, and says what is kept', async ({ page }) => {
    await page.goto('/account-deletion');
    await settled(page);

    const button = main(page).getByTestId('account-deletion-email');
    await expect(button).toHaveText('Email a deletion request');
    const href = await button.getAttribute('href');
    expect(href.startsWith(`mailto:${BUSINESS.supportEmail}?subject=`)).toBe(true);
    expect(decodeURIComponent(href)).toContain(`Please delete my ${BUSINESS.brandName} account.`);

    await expect(section(page, 'what-is-deleted')).toContainText('removed or anonymised');
    await expect(section(page, 'what-is-kept')).toContainText('as applicable tax and other legal retention requirements require');
    // No deadline for acting on a request: none has been set.
    expect((await main(page).innerText()).toLowerCase()).not.toMatch(/within \d+|\d+ (business |working )?days/);
  });

  test('is also reached from the Privacy Policy', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);

    await section(page, 'deletion').getByRole('link', { name: 'Delete your account' }).click();
    await expect(page).toHaveURL(/\/account-deletion$/);
  });
});
