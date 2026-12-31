import { test, expect, settled } from '../fixtures.mjs';
import { BUSINESS, expectNothingInvented, expectOperatorContact } from '../legalOperator.mjs';

/**
 * The Terms & Conditions page.
 *
 * A legal page is read before anybody has an account, so it has to open with
 * no session, from the foot of any page. And it must say nothing the platform
 * cannot back up: the business details it prints are VTech's published ones
 * (`config/business.js`), and nothing beyond them.
 */

const SECTIONS = [
  'Introduction',
  'Acceptance of Terms',
  'Eligibility',
  'Account Registration & Account Security',
  'Customer Responsibilities',
  'Vendor/Seller Responsibilities',
  'Product Listings',
  'Orders & Pricing',
  'Payments',
  'Shipping & Delivery',
  'Cancellation, Returns & Refunds',
  'B2B Purchases',
  'Intellectual Property',
  'Prohibited Activities',
  'Platform Availability',
  'Account Suspension / Termination',
  'Limitation of Liability',
  'Indemnification',
  'Changes to These Terms',
  'Contact Information',
];

const WIDTHS = [390, 768, 1024, 1280];

const main = (page) => page.locator('main');
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('the Terms & Conditions page', () => {
  test('opens with no session, and renders cleanly', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);

    // Not sent to sign in, and not the "not found" page.
    await expect(page).toHaveURL(/\/terms$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible();
    await expect(page).toHaveTitle(/Terms & Conditions/);
    await expect(main(page).getByText('Page not found')).toHaveCount(0);
    page.expectClean();
  });

  test('has one page heading and every section, in order, each reachable from the contents', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);

    await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1);

    const headings = await main(page).locator('article h2').allTextContents();
    expect(headings.map((text) => text.replace(/^\s*\d+\.\s*/, '').trim())).toEqual(SECTIONS);

    const contents = main(page).getByRole('navigation', { name: 'On this page' });
    await expect(contents.getByRole('link')).toHaveCount(SECTIONS.length);

    // A contents link goes to its section.
    await contents.getByRole('link', { name: 'Cancellation, Returns & Refunds' }).click();
    await expect(page).toHaveURL(/#cancellation-returns-refunds$/);
    await expect(main(page).locator('#cancellation-returns-refunds')).toBeInViewport();
    // No heading level is skipped: nothing below the sections' own level.
    await expect(main(page).locator('article :is(h3, h4, h5, h6)')).toHaveCount(0);
    page.expectClean();
  });

  test('is reached from the footer of the storefront', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    const link = page.locator('footer').getByRole('navigation', { name: 'Legal' }).getByRole('link', {
      name: 'Terms & Conditions',
    });
    await expect(link).toHaveAttribute('href', '/terms');
    await link.click();

    await expect(page).toHaveURL(/\/terms$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible();
    // And the footer is still there on the page it leads to.
    await expect(page.locator('footer').getByRole('link', { name: 'Terms & Conditions' })).toBeVisible();
    page.expectClean();
  });

  test('is open to a signed-in account too, from the same footer link', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/dashboard');
    await settled(page);

    await page.locator('footer').getByRole('link', { name: 'Terms & Conditions' }).click();

    await expect(page).toHaveURL(/\/terms$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible();
  });

  test('names the operator with its published details, and nothing invented', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);
    const text = await main(page).innerText();

    // Who "we" are: VTech, which runs the Khirana Mart brand.
    expect(text).toContain(`${BUSINESS.operatorName}, which operates ${BUSINESS.brandName}`);
    await expect(main(page).getByText(`Last updated: ${BUSINESS.termsLastUpdated}`)).toBeVisible();
    await expectOperatorContact(main(page));
    // The governing law is VTech's own clause.
    expect(text).toContain(BUSINESS.governingLaw);
    expectNothingInvented(text);
  });

  test('links the Seller Terms and the Shipping & Delivery Policy', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);

    await expect(main(page).getByRole('link', { name: 'Seller Terms', exact: true })).toHaveAttribute('href', '/seller-terms');
    await expect(main(page).getByRole('link', { name: 'Shipping & Delivery Policy' })).toHaveAttribute(
      'href',
      '/shipping-policy',
    );
  });

  test('lets a retail order be cancelled until paid — unless a payment is still being verified — and names the order policies', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);
    const section = main(page).locator('article section#cancellation-returns-refunds');

    await expect(section).toContainText(
      'You can cancel a retail order yourself until it has been paid for, unless an online payment for it is still being verified.',
    );
    await expect(section.getByRole('link', { name: 'Cancellation Policy' })).toHaveAttribute('href', '/cancellation-policy');
    await expect(section.getByRole('link', { name: 'Return & Replacement Policy' })).toHaveAttribute(
      'href',
      '/return-replacement-policy',
    );
    await expect(section.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute('href', '/refund-policy');
    await expect(main(page)).not.toContainText('Refund & Cancellation');
  });

  test('makes no promise the platform does not keep', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    expect(text).not.toMatch(/money[- ]back guarantee|guaranteed delivery|100% (original|genuine|refund)|free returns/);
    expect(text).not.toMatch(/within \d+ (business |working )?(days|hours)/);
    // What it does say about a delivery time and about returns.
    expect(text).toContain('an estimate, not a guarantee');
    expect(text).toContain('some products are not returnable');
  });

  test('states a 0% product-sale commission, keeps any annual fee apart from customer payments, and makes sellers responsible for refunds', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    expect(text).toContain('the platform currently charges sellers a 0% product-sale commission');
    expect(text).toContain('does not take a percentage of the price of the products they sell');
    expect(text).toContain('any annual platform fee for sellers is separate from the payments customers make for products');
    expect(text).toContain('it is not part of, or deducted from, a customer’s payment for products');
    expect(text).toContain('each seller is responsible for refunds of the products it sells');
    expect(text).not.toMatch(/charges a fee on (product )?sales|once the platform approves it/);
  });

  test('describes the Cashfree Easy Split money flow, and no holding period or payouts of sale money', async ({ page }) => {
    await page.goto('/terms');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    expect(text).toContain('using cashfree’s easy split service');
    expect(text).toContain('plus the tax and the delivery charge for its part of the order');
    expect(text).toContain('is allocated by cashfree directly to that seller');
    expect(text).toContain('the affiliate’s commission on that order is deducted from the seller’s share and paid to the affiliate');
    expect(text).toContain('payment-gateway processing charges on product sales are borne by the respective seller');
    expect(text).toContain('the platform does not receive, hold or pay out the money for sellers’ product sales');
    expect(text).toContain('charged separately from product sales and from any annual platform fee');
    // The old hold-then-payout model, and its pointer to a holding period, are gone.
    expect(text).not.toMatch(/held for a period|becomes payable|holding period|payouts are made/);
  });

  for (const width of WIDTHS) {
    test(`does not scroll sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/terms');
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();

      expect(await sideways(page), `the page is wider than the screen at ${width}px`).toBe(0);
      // The text column is inside the screen, with a gutter.
      const box = await main(page).locator('article').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
    });
  }
});
