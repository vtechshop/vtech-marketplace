import { test, expect, settled } from '../fixtures.mjs';
import { BUSINESS, expectNothingInvented, expectOperatorContact } from '../legalOperator.mjs';
import { REFUND_TIMELINE } from '../../../src/config/business.js';

/**
 * The Refund Policy page — until 19 December 2026 the "Refund & Cancellation
 * Policy", at the same URL. Its cancellation sections are now the
 * Cancellation Policy and its returns and replacements the Return &
 * Replacement Policy (`78-policy-pages.spec.js`).
 *
 * Read before anybody buys, so it opens with no session from the foot of any
 * page. And it promises nothing the server does not do: no platform-wide
 * return window, no fee. The one timeline it states — when a refund is
 * initiated, and how long banks usually take — is the owner's commitment
 * (`config/business.js` REFUND_TIMELINE), and it is stated exactly once.
 */

const SECTIONS = [
  'Overview',
  'Refund Eligibility',
  'Refund Processing',
  'Pending Refunds',
  'Failed Refunds',
  'Failed and Duplicate Payments',
  'Payment Methods and COD',
  'B2B Refunds and Disputes',
  'Partial / Adjusted Refunds',
  'Non-Refundable / Restricted Cases',
  'Responsibilities',
  'How to Request a Refund',
  'Related Policies',
  'Changes to This Policy',
  'Contact / Support',
];

const HELP_LINKS = [
  `About ${BUSINESS.brandName}`,
  'Contact Us',
  'Shipping & Delivery',
  'Return & Replacement',
  'Refund Policy',
  'Cancellation Policy',
  'Delete your account',
];

const WIDTHS = [390, 768, 1024, 1280];
const TITLE = 'Refund Policy';

const main = (page) => page.locator('main');
const legalLinks = (page) => page.locator('footer').getByRole('navigation', { name: 'Legal' });
const helpLinks = (page) => page.locator('footer').getByRole('navigation', { name: 'Help' });
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('the Refund Policy page', () => {
  test('opens with no session, and renders cleanly', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);

    // Not sent to sign in, and not the "not found" page.
    await expect(page).toHaveURL(/\/refund-policy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page).toHaveTitle(/Refund Policy/);
    await expect(main(page)).not.toContainText('Refund & Cancellation');
    await expect(main(page).getByText('Page not found')).toHaveCount(0);
    // No console error, no failed request, no unexpected API error.
    page.expectClean();
  });

  test('has one page heading and every section, in order, each reachable from the contents', async ({ page }) => {
    await page.goto('/refund-policy');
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
    // Every contents link points at a section that exists.
    for (const href of await contents.getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('href')))) {
      await expect(main(page).locator(`article section${href}`)).toHaveCount(1);
    }

    // A contents link goes to its section.
    await contents.getByRole('link', { name: 'Failed Refunds' }).click();
    await expect(page).toHaveURL(/#failed-refunds$/);
    await expect(main(page).locator('#failed-refunds')).toBeInViewport();
    // No heading level is skipped: nothing below the sections' own level.
    await expect(main(page).locator('article :is(h3, h4, h5, h6)')).toHaveCount(0);
    page.expectClean();
  });

  test('is reached from the footer of the storefront, among the help links', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    await expect(helpLinks(page).getByRole('link')).toHaveText(HELP_LINKS);
    await expect(legalLinks(page).getByRole('link')).toHaveText(['Terms & Conditions', 'Privacy Policy', 'Seller Terms']);

    const link = helpLinks(page).getByRole('link', { name: 'Refund Policy' });
    await expect(link).toHaveAttribute('href', '/refund-policy');
    await link.click();

    await expect(page).toHaveURL(/\/refund-policy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    page.expectClean();
  });

  test('leaves the footer Terms and Privacy links working', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);

    await legalLinks(page).getByRole('link', { name: 'Terms & Conditions' }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Terms & Conditions' })).toBeVisible();

    await legalLinks(page).getByRole('link', { name: 'Privacy Policy' }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible();
    page.expectClean();
  });

  test('links to the Terms, the Cancellation Policy and the Return & Replacement Policy from its overview', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const overview = main(page).locator('#overview');

    await expect(overview.getByRole('link', { name: 'Cancellation Policy' })).toHaveAttribute('href', '/cancellation-policy');
    await expect(overview.getByRole('link', { name: 'Return & Replacement Policy' })).toHaveAttribute(
      'href',
      '/return-replacement-policy',
    );
    // The related policies, less this one.
    await expect(main(page).locator('#related').getByRole('link')).toHaveText([
      'Terms & Conditions',
      'Privacy Policy',
      'Return & Replacement Policy',
      'Cancellation Policy',
    ]);
    await overview.getByRole('link', { name: 'Terms & Conditions' }).click();
    await expect(page).toHaveURL(/\/terms$/);
  });

  test('says a replacement request starts no refund, and an order paid twice has the second payment refunded', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);

    await expect(main(page).locator('#refund-eligibility')).toContainText('A replacement request does not start a refund.');
    await expect(main(page).locator('#failed-duplicate-payments')).toContainText(
      'If an order is accidentally paid twice, the second payment is refunded under this policy.',
    );
    await expect(main(page).locator('#how-to-request')).toContainText('Request replacement');
  });

  test('is open to a signed-in account too, from the same footer link', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/dashboard');
    await settled(page);

    await helpLinks(page).getByRole('link', { name: 'Refund Policy' }).click();

    await expect(page).toHaveURL(/\/refund-policy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  });

  test('names the operator with its published details, and nothing invented', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const text = await main(page).innerText();

    await expect(main(page).getByText(`Last updated: ${BUSINESS.refundPolicyLastUpdated}`)).toBeVisible();
    await expectOperatorContact(main(page));
    expectNothingInvented(text);
  });

  test('states the refund timeline the owner committed to, once', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const processing = main(page).locator('article section#refund-processing');

    await expect(processing).toContainText(
      `We initiate a refund within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days of the cancellation, or of the refund being agreed.`,
    );
    await expect(processing).toContainText(
      `banks usually credit it within ${REFUND_TIMELINE.bankCreditBusinessDays} business days`,
    );
    // Nowhere else on the page does a number of days appear.
    const elsewhere = (await main(page).innerText()).replace(await processing.innerText(), '');
    expect(elsewhere).not.toMatch(/within \d+|\d+[- ](business |working |calendar )?(days?|hours?)/i);
  });

  test('promises nothing the platform does not enforce', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    // No blanket guarantee, no fee or deduction. (The refund timeline is checked above.)
    expect(text).not.toMatch(/money[- ]back guarantee|100% refund|full refund guaranteed|free returns|no questions asked/);
    expect(text).not.toMatch(/restocking fee|processing fee|deduct/);
    // What it does say, because it is what the server does.
    expect(text).toContain('a product marked “not returnable” on its page is not accepted for return');
    expect(text).toContain('a replacement request does not start a refund');
    expect(text).toContain('cash on delivery is not always available');
    expect(text).toContain('only when the payment provider confirms');
    expect(text).toContain('no particular outcome is guaranteed');
  });

  test('makes the seller responsible for refunds, and describes the platform as the marketplace, not the approver', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    expect(text).toContain('each seller is responsible for refunds, returns and replacements of the products it sells, and for the related costs, subject to applicable law and the payment provider’s rules');
    expect(text).toContain('sends refunds of online payments through the payment provider');
    expect(text).toContain('any refund that results is the seller’s responsibility');
    expect(text).toContain('it is not the seller of the products sold on it, and this does not limit any responsibility it has under applicable law');
    expect(text).not.toMatch(/platform approves|decides disputes|decided by the platform|amount the platform decides/);
  });

  for (const width of WIDTHS) {
    test(`does not scroll sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/refund-policy');
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();

      expect(await sideways(page), `the page is wider than the screen at ${width}px`).toBe(0);
      // The text column is inside the screen, with a gutter.
      const box = await main(page).locator('article').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
      // Every footer link is on screen, inside its width.
      await page.locator('footer').scrollIntoViewIfNeeded();
      const footerLinks = page.locator('footer nav a');
      expect(await footerLinks.count()).toBe(HELP_LINKS.length + 3);
      for (const link of await footerLinks.all()) {
        await expect(link).toBeVisible();
        const linkBox = await link.boundingBox();
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(width);
      }
    });
  }
});
