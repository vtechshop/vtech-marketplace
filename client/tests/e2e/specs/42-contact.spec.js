import { test, expect, settled } from '../fixtures.mjs';
import { BUSINESS, DIALLED, expectNothingInvented } from '../legalOperator.mjs';

/**
 * The Contact Us page.
 *
 * It prints VTech's published support details (`config/business.js`) — email,
 * phone, WhatsApp and hours, each a working link under a label — with the
 * operator's name, address and GSTIN, and points to the places in the
 * application that already answer a question.
 *
 * There is no form: the server has nowhere to receive one.
 */

const SECTIONS = [
  'Customer Support',
  'Order & Delivery Help',
  'Returns, Refunds & Cancellations',
  'B2B / Wholesale Support',
  'Seller / Vendor Support',
  'Privacy Requests',
  'Legal Information',
];

/** The footer: help first, then the legal documents (`components/layout/Footer.jsx`). */
const FOOTER_LINKS = {
  Help: [
    `About ${BUSINESS.brandName}`,
    'Contact Us',
    'Shipping & Delivery',
    'Return & Replacement',
    'Refund Policy',
    'Cancellation Policy',
    'Delete your account',
  ],
  Legal: ['Terms & Conditions', 'Privacy Policy', 'Seller Terms'],
};
const WIDTHS = [390, 768, 1024, 1280];

const main = (page) => page.locator('main');
const section = (page, id) => main(page).locator(`article section#${id}`);
const footerNav = (page, name) => page.locator('footer').getByRole('navigation', { name });
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('the Contact Us page', () => {
  test('opens with no session, and renders cleanly', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);

    // Not sent to sign in, and not the "not found" page.
    await expect(page).toHaveURL(/\/contact$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Contact Us' })).toBeVisible();
    await expect(page).toHaveTitle(/Contact Us/);
    await expect(main(page).getByText('Page not found')).toHaveCount(0);
    // No console error, no failed request, no unexpected API error.
    page.expectClean();
  });

  test('has one page heading and every support section, in order', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);

    await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1);
    const headings = await main(page).locator('article h2').allTextContents();
    expect(headings.map((text) => text.trim())).toEqual(SECTIONS);
    // The introduction is there, above the sections.
    await expect(main(page).getByText(/use the support channels on this page/i)).toBeVisible();
    // What to send with a question about an order.
    const orders = section(page, 'orders');
    await expect(orders.getByText('the order number')).toBeVisible();
    await expect(orders.getByText(/registered on your account/)).toBeVisible();
    page.expectClean();
  });

  test('prints VTech’s support details as working links, under labels', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);
    const support = section(page, 'support');

    const detail = (label) => support.locator('dl > div').filter({ has: page.locator('dt', { hasText: label }) }).locator('dd');
    await expect(support.locator('dl > div')).toHaveCount(4);
    await expect(detail('Email').locator(`a[href="mailto:${BUSINESS.supportEmail}"]`)).toHaveText(BUSINESS.supportEmail);
    await expect(detail('Phone').locator(`a[href="tel:${DIALLED}"]`)).toHaveText(BUSINESS.supportPhone);
    await expect(detail('WhatsApp').locator(`a[href="https://wa.me/${BUSINESS.whatsappNumber}"]`)).toHaveText(
      BUSINESS.supportPhone,
    );
    await expect(detail('Support hours')).toHaveText(BUSINESS.supportHours);

    // Who operates the marketplace, where, and its GST registration.
    const address = support.locator('address');
    await expect(address).toContainText(`${BUSINESS.operatorName} — operator of ${BUSINESS.brandName}`);
    await expect(address).toContainText(BUSINESS.address);
    await expect(address).toContainText(`GSTIN: ${BUSINESS.gstin}`);

    // Retail and wholesale alike; no "not published" notice; nothing invented.
    await expect(support).toContainText('Support covers retail orders and wholesale requests');
    await expect(main(page).getByText(/have not been published yet/i)).toHaveCount(0);
    const text = await main(page).innerText();
    expect(text).not.toMatch(/\bundefined\b|\bnull\b/);
    expectNothingInvented(text);
    page.expectClean();
  });

  test('offers no form and promises no reply time', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);

    // Nothing to submit: the server has no endpoint to receive it.
    await expect(main(page).locator('form, textarea, input, button[type="submit"]')).toHaveCount(0);
    const text = (await main(page).innerText()).toLowerCase();
    expect(text).not.toMatch(/within \d+|\d+[- ](business |working )?(days?|hours?)|24\/7|we will (reply|respond|get back)/);
  });

  test('is reached from the footer, among the help links', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    await expect(footerNav(page, 'Help').getByRole('link')).toHaveText(FOOTER_LINKS.Help);
    await expect(footerNav(page, 'Legal').getByRole('link')).toHaveText(FOOTER_LINKS.Legal);
    // Under the brand: who operates it, with the GSTIN.
    await expect(page.getByTestId('footer-operator')).toHaveText(
      `Operated by ${BUSINESS.operatorName} · GSTIN ${BUSINESS.gstin}`,
    );

    const link = footerNav(page, 'Help').getByRole('link', { name: 'Contact Us' });
    await expect(link).toHaveAttribute('href', '/contact');
    await link.click();

    await expect(page).toHaveURL(/\/contact$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Contact Us' })).toBeVisible();
    page.expectClean();
  });

  for (const [name, path, heading] of [
    ['Terms & Conditions', '/terms', 'Terms & Conditions'],
    ['Privacy Policy', '/privacy', 'Privacy Policy'],
    ['Return & Replacement Policy', '/return-replacement-policy', 'Return & Replacement Policy'],
    ['Refund Policy', '/refund-policy', 'Refund Policy'],
    ['Cancellation Policy', '/cancellation-policy', 'Cancellation Policy'],
    ['Shipping & Delivery Policy', '/shipping-policy', 'Shipping & Delivery Policy'],
    ['Seller Terms', '/seller-terms', 'Seller Terms'],
    ['Delete your account', '/account-deletion', 'Delete your account'],
    [`About ${BUSINESS.brandName}`, '/about', `About ${BUSINESS.brandName}`],
  ]) {
    test(`links to ${path} from its legal information, and from the footer`, async ({ page }) => {
      await page.goto('/contact');
      await settled(page);

      // From the page's own list.
      const inPage = section(page, 'legal').getByRole('link', { name, exact: true });
      await expect(inPage).toHaveAttribute('href', path);
      await inPage.click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1, name: heading })).toBeVisible();

      // And the footer link to the same page still works.
      await page.goto('/contact');
      await settled(page);
      await page.locator('footer').locator(`a[href="${path}"]`).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1, name: heading })).toBeVisible();
      page.expectClean();
    });
  }

  test('points cancellations, returns and refunds to their own policies, and privacy requests to the privacy policy', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);

    const orderPolicies = section(page, 'returns-refunds');
    await expect(orderPolicies.getByRole('link', { name: 'Cancellation Policy' })).toHaveAttribute('href', '/cancellation-policy');
    await expect(orderPolicies.getByRole('link', { name: 'Return & Replacement Policy' })).toHaveAttribute(
      'href',
      '/return-replacement-policy',
    );
    await expect(orderPolicies.getByRole('link', { name: 'Refund Policy' })).toHaveAttribute('href', '/refund-policy');
    await expect(orderPolicies).not.toContainText('Refund & Cancellation');
    await expect(
      section(page, 'privacy-requests').getByRole('link', { name: 'Privacy Policy' }),
    ).toHaveAttribute('href', '/privacy');
    await expect(
      section(page, 'privacy-requests').getByRole('link', { name: 'Delete your account' }),
    ).toHaveAttribute('href', '/account-deletion');
    // The wholesale and seller routes it names are real ones.
    await expect(section(page, 'b2b').getByRole('link', { name: 'Disputes' })).toHaveAttribute('href', '/b2b/disputes');
    await expect(section(page, 'sellers').getByRole('link', { name: 'seller workspace' })).toHaveAttribute('href', '/vendor');
  });

  test('is open to a signed-in account too, and its order link leads to their orders', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/dashboard');
    await settled(page);

    await footerNav(page, 'Help').getByRole('link', { name: 'Contact Us' }).click();
    await expect(page).toHaveURL(/\/contact$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Contact Us' })).toBeVisible();

    await section(page, 'orders').getByRole('link', { name: 'Your orders' }).click();
    await expect(page).toHaveURL(/\/orders$/);
  });

  for (const width of WIDTHS) {
    test(`does not scroll sideways at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/contact');
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();

      expect(await sideways(page), `the page is wider than the screen at ${width}px`).toBe(0);
      // The text column is inside the screen, with a gutter.
      const box = await main(page).locator('article').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
      // Every footer link is on screen, inside its width.
      await page.locator('footer').scrollIntoViewIfNeeded();
      for (const link of await page.locator('footer nav a').all()) {
        await expect(link).toBeVisible();
        const linkBox = await link.boundingBox();
        expect(linkBox.x).toBeGreaterThanOrEqual(0);
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(width);
      }
    });
  }
});
