import { test, expect, settled } from '../fixtures.mjs';

/**
 * The Contact Us page.
 *
 * It has two honest states and must be whole in both:
 *
 *   - the business has supplied a support email or phone: it is printed, as a
 *     working link, under a label;
 *   - it has supplied none (how this suite normally runs): the page says so in
 *     words, prints no empty label and no placeholder, and still points to the
 *     places in the application that answer a question.
 *
 * Which state a run is in is read from the page itself. When a run is built
 * with the `VITE_` contact variables set, the exact values are checked too.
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

const LEGAL_LINKS = ['Terms & Conditions', 'Privacy Policy', 'Refund & Cancellation', 'Contact Us'];
const WIDTHS = [390, 768, 1024, 1280];

/** What this run was built with, when the builder said. Blank means "not supplied". */
const supplied = (name) => (process.env[name] ?? '').trim() || null;
const CONFIGURED = {
  email: supplied('VITE_SUPPORT_EMAIL'),
  phone: supplied('VITE_SUPPORT_PHONE'),
  entity: supplied('VITE_LEGAL_ENTITY_NAME'),
  address: supplied('VITE_LEGAL_ADDRESS'),
};

const main = (page) => page.locator('main');
const section = (page, id) => main(page).locator(`article section#${id}`);
const legalLinks = (page) => page.locator('footer').getByRole('navigation', { name: 'Legal' });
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

  test('prints the contact details that were supplied, and nothing in place of the ones that were not', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);
    const support = section(page, 'support');
    const text = await main(page).innerText();

    const emails = support.locator('a[href^="mailto:"]');
    const phones = support.locator('a[href^="tel:"]');
    const hasEmail = (await emails.count()) > 0;
    const hasPhone = (await phones.count()) > 0;

    // A detail that is printed is a working link with its own text, under a label.
    for (const link of [...(await emails.all()), ...(await phones.all())]) {
      await expect(link).toBeVisible();
      expect((await link.innerText()).trim().length).toBeGreaterThan(0);
      expect((await link.getAttribute('href')).replace(/^(mailto|tel):/, '').length).toBeGreaterThan(0);
    }
    // No label without a value: every label in the list has text beside it.
    for (const row of await support.locator('dl > div').all()) {
      expect((await row.locator('dt').innerText()).trim().length).toBeGreaterThan(0);
      expect((await row.locator('dd').innerText()).trim().length).toBeGreaterThan(0);
    }
    await expect(support.locator('dl > div')).toHaveCount(Number(hasEmail) + Number(hasPhone));

    if (hasEmail || hasPhone) {
      // Supplied: no "not published" notice anywhere.
      await expect(main(page).getByText(/have not been published yet/i)).toHaveCount(0);
    } else {
      // Not supplied: it says so, once, in the place the details would be.
      await expect(support.getByRole('note')).toContainText('have not been published yet');
      await expect(support.locator('dl')).toHaveCount(0);
      // And the privacy section does not send anybody to a contact that is not there.
      if (!(await support.locator('address').count())) {
        await expect(section(page, 'privacy-requests')).toContainText('has not been published yet');
      }
    }

    // Never a placeholder, in either state.
    expect(text).not.toMatch(/\[[^\]]*\]|lorem|TODO|TBD|example\.com|xxx|undefined|null/i);
    expect(text).not.toMatch(/GSTIN|CIN\b|Pvt\.? Ltd|Private Limited/i);

    // When this run was built with the details, they are the ones shown.
    if (CONFIGURED.email) {
      await expect(emails).toHaveText(CONFIGURED.email);
      await expect(emails).toHaveAttribute('href', `mailto:${CONFIGURED.email}`);
    }
    if (CONFIGURED.phone) await expect(phones).toHaveText(CONFIGURED.phone);
    if (CONFIGURED.entity) await expect(support.locator('address')).toContainText(CONFIGURED.entity);
    if (CONFIGURED.address) await expect(support.locator('address')).toContainText(CONFIGURED.address);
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

  test('is reached from the footer, beside the other legal links', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    await expect(legalLinks(page).getByRole('link')).toHaveText(LEGAL_LINKS);

    const link = legalLinks(page).getByRole('link', { name: 'Contact Us' });
    await expect(link).toHaveAttribute('href', '/contact');
    await link.click();

    await expect(page).toHaveURL(/\/contact$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Contact Us' })).toBeVisible();
    page.expectClean();
  });

  for (const [name, path, heading] of [
    ['Terms & Conditions', '/terms', 'Terms & Conditions'],
    ['Privacy Policy', '/privacy', 'Privacy Policy'],
    ['Refund & Cancellation Policy', '/refund-policy', 'Refund & Cancellation Policy'],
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
      await legalLinks(page).locator(`a[href="${path}"]`).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1, name: heading })).toBeVisible();
      page.expectClean();
    });
  }

  test('points returns to the refund policy and privacy requests to the privacy policy', async ({ page }) => {
    await page.goto('/contact');
    await settled(page);

    await expect(
      section(page, 'returns-refunds').getByRole('link', { name: 'Refund & Cancellation Policy' }),
    ).toHaveAttribute('href', '/refund-policy');
    await expect(
      section(page, 'privacy-requests').getByRole('link', { name: 'Privacy Policy' }),
    ).toHaveAttribute('href', '/privacy');
    // The wholesale and seller routes it names are real ones.
    await expect(section(page, 'b2b').getByRole('link', { name: 'Disputes' })).toHaveAttribute('href', '/b2b/disputes');
    await expect(section(page, 'sellers').getByRole('link', { name: 'seller workspace' })).toHaveAttribute('href', '/vendor');
  });

  test('is open to a signed-in account too, and its order link leads to their orders', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/dashboard');
    await settled(page);

    await legalLinks(page).getByRole('link', { name: 'Contact Us' }).click();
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
      // All four footer links are on screen, inside its width.
      await page.locator('footer').scrollIntoViewIfNeeded();
      for (const name of LEGAL_LINKS) {
        const link = legalLinks(page).getByRole('link', { name });
        await expect(link).toBeVisible();
        const linkBox = await link.boundingBox();
        expect(linkBox.x).toBeGreaterThanOrEqual(0);
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(width);
      }
    });
  }
});
