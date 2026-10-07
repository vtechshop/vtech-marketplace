import { test, expect, settled } from '../fixtures.mjs';

/**
 * The Refund & Cancellation Policy page.
 *
 * Read before anybody buys, so it opens with no session from the foot of any
 * page. And it promises nothing the server does not do: no refund deadline, no
 * platform-wide return window, no fee — and, with no business details
 * configured (which is how this suite runs), no company, address or date.
 */

const SECTIONS = [
  'Overview',
  'Cancellation Policy',
  'Customer Order Cancellation',
  'B2B Order Cancellation',
  'Seller-Initiated Cancellation',
  'When Cancellation Is Not Available',
  'Returns',
  'Replacements',
  'Refund Eligibility',
  'Refund Processing',
  'Pending Refunds',
  'Failed Refunds',
  'Payment Methods and COD',
  'B2B Refunds and Disputes',
  'Partial / Adjusted Refunds',
  'Non-Refundable / Restricted Cases',
  'Seller-Specific Return and Refund Terms',
  'How to Request a Refund / Return / Cancellation',
  'Changes to This Policy',
  'Contact / Support',
];

const WIDTHS = [390, 768, 1024, 1280];
const TITLE = 'Refund & Cancellation Policy';

const main = (page) => page.locator('main');
const legalLinks = (page) => page.locator('footer').getByRole('navigation', { name: 'Legal' });
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('the Refund & Cancellation Policy page', () => {
  test('opens with no session, and renders cleanly', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);

    // Not sent to sign in, and not the "not found" page.
    await expect(page).toHaveURL(/\/refund-policy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page).toHaveTitle(/Refund & Cancellation Policy/);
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
    // Numbered 1 to 20, in order.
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

  test('is reached from the footer of the storefront, beside the other legal links', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    await expect(legalLinks(page).getByRole('link')).toHaveText([
      'Terms & Conditions',
      'Privacy Policy',
      'Refund & Cancellation',
      'Contact Us',
    ]);

    const link = legalLinks(page).getByRole('link', { name: 'Refund & Cancellation' });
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

  test('links to the Terms from its overview', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);

    await main(page).locator('#overview').getByRole('link', { name: 'Terms & Conditions' }).click();
    await expect(page).toHaveURL(/\/terms$/);
  });

  test('is open to a signed-in account too, from the same footer link', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/dashboard');
    await settled(page);

    await legalLinks(page).getByRole('link', { name: 'Refund & Cancellation' }).click();

    await expect(page).toHaveURL(/\/refund-policy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  });

  test('states no business detail that has not been supplied', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const text = await main(page).innerText();

    // No date, no address block, no contact line and no placeholder standing in for one.
    await expect(main(page).getByText(/last updated/i)).toHaveCount(0);
    await expect(main(page).locator('address')).toHaveCount(0);
    await expect(main(page).locator('a[href^="mailto:"], a[href^="tel:"]')).toHaveCount(0);
    expect(text).not.toMatch(/\[[^\]]*\]|lorem|TODO|TBD|example\.com|xxx/i);
    expect(text).not.toMatch(/GSTIN|CIN\b|Pvt\.? Ltd|Private Limited/i);
  });

  test('promises nothing the platform does not enforce', async ({ page }) => {
    await page.goto('/refund-policy');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    // No deadline, no blanket guarantee, no fee or deduction.
    expect(text).not.toMatch(/within \d+|\d+[- ](business |working |calendar )?(days?|hours?)/);
    expect(text).not.toMatch(/money[- ]back guarantee|100% refund|full refund guaranteed|free returns|no questions asked/);
    expect(text).not.toMatch(/restocking fee|processing fee|deduct/);
    // What it does say, because it is what the server does.
    expect(text).toContain('there is no single return period for the whole platform');
    expect(text).toContain('some products are not returnable');
    expect(text).toContain('cash on delivery is not always available');
    expect(text).toContain('only when the payment provider confirms');
    expect(text).toContain('no particular outcome is guaranteed');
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
      // All three legal links are on screen in the footer, inside its width.
      await page.locator('footer').scrollIntoViewIfNeeded();
      for (const name of ['Terms & Conditions', 'Privacy Policy', 'Refund & Cancellation']) {
        const link = legalLinks(page).getByRole('link', { name });
        await expect(link).toBeVisible();
        const linkBox = await link.boundingBox();
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(width);
      }
    });
  }
});
