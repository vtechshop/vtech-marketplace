import { test, expect, settled } from '../fixtures.mjs';
import { BUSINESS, expectNothingInvented, expectOperatorContact } from '../legalOperator.mjs';

/**
 * The Privacy Policy page.
 *
 * Like the Terms, it is read before anybody has an account, so it opens with
 * no session from the foot of any page. And it claims nothing the application
 * does not do: the business details it prints are VTech's published ones
 * (`config/business.js`), and it asserts no tracker, certification or statute
 * the code cannot back up.
 */

const SECTIONS = [
  'Introduction',
  'How the Marketplace and Payments Work',
  'Information We Collect',
  'Information You Provide',
  'Information Collected Through Use of the Platform',
  'How We Use Information',
  'Order and Transaction Information',
  'Payment Information',
  'Shipping and Delivery Information',
  'B2B and Marketplace Information',
  'Vendor and Affiliate Information',
  'Product Media and Uploaded Documents',
  'Support, Communications and Notifications',
  'Cookies and Similar Technologies',
  'Sharing of Information',
  'Service Providers / Third Parties',
  'Data Security',
  'Data Retention',
  'Your Rights and Choices',
  'Account Deletion / Data Deletion',
  "Children's Privacy",
  'Changes to This Privacy Policy',
  'Contact / Privacy Requests',
];

const WIDTHS = [390, 768, 1024, 1280];

const main = (page) => page.locator('main');
const legalLinks = (page) => page.locator('footer').getByRole('navigation', { name: 'Legal' });
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('the Privacy Policy page', () => {
  test('opens with no session, and renders cleanly', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);

    // Not sent to sign in, and not the "not found" page.
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
    await expect(page).toHaveTitle(/Privacy Policy/);
    await expect(main(page).getByText('Page not found')).toHaveCount(0);
    // No console error, no failed request, no unexpected API error.
    page.expectClean();
  });

  test('has one page heading and every section, in order, each reachable from the contents', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);

    await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1);

    const headings = await main(page).locator('article h2').allTextContents();
    expect(headings.map((text) => text.replace(/^\s*\d+\.\s*/, '').trim())).toEqual(SECTIONS);
    // Numbered from 1, in order.
    expect(headings.map((text) => Number(text.match(/^\s*(\d+)\./)?.[1]))).toEqual(
      SECTIONS.map((_, index) => index + 1),
    );

    const contents = main(page).getByRole('navigation', { name: 'On this page' });
    await expect(contents.getByRole('link')).toHaveCount(SECTIONS.length);

    // A contents link goes to its section.
    await contents.getByRole('link', { name: 'Cookies and Similar Technologies' }).click();
    await expect(page).toHaveURL(/#cookies$/);
    await expect(main(page).locator('#cookies')).toBeInViewport();
    // No heading level is skipped: nothing below the sections' own level.
    await expect(main(page).locator('article :is(h3, h4, h5, h6)')).toHaveCount(0);
    page.expectClean();
  });

  test('is reached from the footer of the storefront, beside the Terms link', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    // The legal links, in their order. (Refunds and Contact are under Help.)
    await expect(legalLinks(page).getByRole('link')).toHaveText([
      'Terms & Conditions',
      'Privacy Policy',
      'Seller Terms',
    ]);

    const link = legalLinks(page).getByRole('link', { name: 'Privacy Policy' });
    await expect(link).toHaveAttribute('href', '/privacy');
    await link.click();

    await expect(page).toHaveURL(/\/privacy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
    page.expectClean();
  });

  test('leaves the footer Terms link working', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);

    const link = legalLinks(page).getByRole('link', { name: 'Terms & Conditions' });
    await expect(link).toHaveAttribute('href', '/terms');
    await link.click();

    await expect(page).toHaveURL(/\/terms$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible();
    page.expectClean();
  });

  test('is open to a signed-in account too, from the same footer link', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/dashboard');
    await settled(page);

    await legalLinks(page).getByRole('link', { name: 'Privacy Policy' }).click();

    await expect(page).toHaveURL(/\/privacy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
  });

  test('names the operator with its published details, and nothing invented', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);
    const text = await main(page).innerText();

    expect(text).toContain(`${BUSINESS.operatorName}, which operates ${BUSINESS.brandName}`);
    await expect(main(page).getByText(`Last updated: ${BUSINESS.privacyLastUpdated}`)).toBeVisible();
    await expectOperatorContact(main(page));
    expectNothingInvented(text);
  });

  test('says how to ask for deletion, and what is deleted and kept', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);
    const deletion = main(page).locator('article section#deletion');

    await expect(deletion.getByRole('link', { name: 'Delete your account' })).toHaveAttribute('href', '/account-deletion');
    await expect(deletion).toContainText('remove or anonymise your name, phone number, saved addresses and sign-in details');
    await expect(deletion).toContainText('as applicable tax and other legal retention requirements require');
  });

  test('claims nothing the application does not do', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    // No compliance badge, statute or encryption claim the project cannot support.
    expect(text).not.toMatch(/gdpr|ccpa|dpdp|pci|soc ?2|iso ?27001|hipaa|end-to-end/);
    // No deletion deadline: the server implements none.
    expect(text).not.toMatch(/within \d+ (business |working |calendar )?(days|hours)/);
    // What it does say, because it is what the code does.
    expect(text).toContain('sets no advertising cookies and no analytics cookies');
    expect(text).toContain('the platform does not store them');
    expect(text).toContain('does not currently offer a way to delete your account yourself');
  });

  /**
   * THE MARKETPLACE AND PAYMENT MODEL, as the owner set it (30 December 2026):
   * no product-sale commission, vendor revenue from the annual platform fee,
   * product payments through the payment provider, refunds borne by the vendor
   * — and none of the claims the owner ruled out.
   */
  test('states the marketplace and payment model, and none of the claims it rules out', async ({ page }) => {
    await page.goto('/privacy');
    await settled(page);
    const model = main(page).locator('article section#marketplace-model');
    const operator = BUSINESS.operatorName;

    for (const statement of [
      `${operator} does not charge a product-sale commission to vendors`,
      `${operator}’s revenue from vendors is based on the applicable annual platform fee.`,
      'Product payments are processed through the applicable payment provider.',
      'For marketplace orders involving multiple vendors, the payment provider may allocate the relevant amounts to the respective vendors',
      'Product refunds are handled and financially borne by the relevant vendor, subject to applicable law and the payment provider’s settlement/refund rules.',
      `To the maximum extent permitted by applicable law, ${operator} acts as a marketplace/platform and does not assume the vendor’s contractual responsibility for the sale, quality, fulfilment, delivery, return or refund of vendor products.`,
      'Nothing in this Privacy Policy removes any rights or protections that you have under applicable law and that cannot legally be excluded.',
    ]) {
      await expect(model).toContainText(statement);
    }
    await expect(model.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute('href', '/refund-policy');
    await expect(main(page).locator('section#payment-information')).toContainText(
      'Payment processing is performed by third-party payment providers, and is subject to their own terms and privacy policies.',
    );

    const text = (await main(page).innerText()).toLowerCase();
    expect(text).not.toMatch(/\b\d+ ?% (commission|of (the )?(goods|sale|order))/);
    expect(text).not.toContain('guarantees every vendor refund');
    expect(text).not.toMatch(/receives all (customer )?(product )?payments/);
    expect(text).not.toMatch(/(we are|the platform is|vtech is) responsible for (vendor )?(delivery|product quality)/);
    expect(text).not.toContain('from its own funds');
    page.expectClean();
  });

  for (const width of WIDTHS) {
    test(`does not scroll sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/privacy');
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();

      expect(await sideways(page), `the page is wider than the screen at ${width}px`).toBe(0);
      // The text column is inside the screen, with a gutter.
      const box = await main(page).locator('article').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
      // Both legal links are on screen in the footer.
      await page.locator('footer').scrollIntoViewIfNeeded();
      await expect(legalLinks(page).getByRole('link', { name: 'Privacy Policy' })).toBeVisible();
      await expect(legalLinks(page).getByRole('link', { name: 'Terms & Conditions' })).toBeVisible();
    });
  }
});
