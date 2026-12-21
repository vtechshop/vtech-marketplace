import fs from 'node:fs';
import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';
import { BUSINESS, expectNothingInvented, expectOperatorContact } from '../legalOperator.mjs';
import { REFUND_TIMELINE, REPLACEMENT_WINDOW } from '../../../src/config/business.js';

/**
 * ==========================================================================
 *  THE THREE ORDER POLICIES — approved by the owner, 19 December 2026
 * ==========================================================================
 *
 *   /return-replacement-policy   Return & Replacement Policy (new)
 *   /refund-policy               Refund Policy (was "Refund & Cancellation")
 *   /cancellation-policy         Cancellation Policy (new)
 *
 * Each is public, links to the other two and to the Terms and the Privacy
 * Policy, and is in the footer's Help links. Checkout names all three above
 * "Place order".
 *
 * WHAT THEY MAY PROMISE IS PINNED DOWN. The only periods any of them states
 * are the replacement request window (7 calendar days, the Return &
 * Replacement page only) and the refund timeline (initiated within 2 business
 * days; banks usually credit in 5–7). No restocking fee, no "free returns",
 * no grievance officer, and a replacement request is never automatic approval.
 */

const DAYS = REPLACEMENT_WINDOW.requestCalendarDays;

const PAGES = [
  {
    path: '/return-replacement-policy',
    heading: 'Return & Replacement Policy',
    footer: 'Return & Replacement',
    lastUpdated: BUSINESS.returnReplacementPolicyLastUpdated,
    // The replacement window, said in each of the ways the page says it.
    periods: [`${DAYS} calendar days`, `${DAYS} days`, `${DAYS}th day`, `${DAYS}-day`],
  },
  {
    path: '/refund-policy',
    heading: 'Refund Policy',
    footer: 'Refund Policy',
    lastUpdated: BUSINESS.refundPolicyLastUpdated,
    periods: [
      `within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days`,
      `within ${REFUND_TIMELINE.bankCreditBusinessDays} business days`,
    ],
  },
  {
    path: '/cancellation-policy',
    heading: 'Cancellation Policy',
    footer: 'Cancellation Policy',
    lastUpdated: BUSINESS.cancellationPolicyLastUpdated,
    periods: [
      `within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days`,
      `within ${REFUND_TIMELINE.bankCreditBusinessDays} business days`,
    ],
  },
];

const HELP_LINKS = [
  [`About ${BUSINESS.brandName}`, '/about'],
  ['Contact Us', '/contact'],
  ['Shipping & Delivery', '/shipping-policy'],
  ['Return & Replacement', '/return-replacement-policy'],
  ['Refund Policy', '/refund-policy'],
  ['Cancellation Policy', '/cancellation-policy'],
  ['Delete your account', '/account-deletion'],
];
const LEGAL_LINKS = [
  ['Terms & Conditions', '/terms'],
  ['Privacy Policy', '/privacy'],
  ['Seller Terms', '/seller-terms'],
];
/** What every one of the three links to: the Terms, the Privacy Policy and the other two. */
const RELATED = [
  ['Terms & Conditions', '/terms'],
  ['Privacy Policy', '/privacy'],
  ['Return & Replacement Policy', '/return-replacement-policy'],
  ['Refund Policy', '/refund-policy'],
  ['Cancellation Policy', '/cancellation-policy'],
];

const main = (page) => page.locator('main');
const section = (page, id) => main(page).locator(`article section#${id}`);
const footerNav = (page, name) => page.locator('footer').getByRole('navigation', { name });
const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every stated period: "7 calendar days", "within 2 business days", "5–7 business days", "7th day", "7-day". */
function periodsIn(text) {
  const found = [];
  for (const match of text.matchAll(/(?:within\s+)?\d+(?:[–-]\d+)?(?:th)?[- ](?:business |working |calendar )?(?:days?|hours?|weeks?|months?)/gi)) {
    found.push(match[0]);
  }
  return found;
}

for (const { path, heading, footer, lastUpdated, periods } of PAGES) {
  test.describe(path, () => {
    test('opens with no session, prints the operator’s details, and invents nothing', async ({ page }) => {
      await page.goto(path);
      await settled(page);

      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(main(page).getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
      await expect(page).toHaveTitle(new RegExp(heading));
      await expect(main(page).getByText('Page not found')).toHaveCount(0);
      await expect(main(page).getByText(`Last updated: ${lastUpdated}`)).toBeVisible();
      await expectOperatorContact(main(page));
      expectNothingInvented(await main(page).innerText());
      page.expectClean();
    });

    test('every contents link reaches its section', async ({ page }) => {
      await page.goto(path);
      await settled(page);
      const contents = main(page).getByRole('navigation', { name: 'On this page' });
      const hrefs = await contents.getByRole('link').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
      expect(hrefs.length).toBeGreaterThan(5);
      expect(new Set(hrefs).size).toBe(hrefs.length);
      for (const href of hrefs) await expect(main(page).locator(`article section${href}`)).toHaveCount(1);
    });

    test('links to the other two policies, the Terms and the Privacy Policy', async ({ page }) => {
      await page.goto(path);
      await settled(page);

      const expected = RELATED.filter(([, to]) => to !== path);
      const related = section(page, 'related').getByRole('link');
      await expect(related).toHaveText(expected.map(([name]) => name));
      for (const [name, to] of expected) {
        await expect(section(page, 'related').getByRole('link', { name, exact: true })).toHaveAttribute('href', to);
      }
      // And one of them goes there.
      const [name, to] = expected[expected.length - 1];
      await section(page, 'related').getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${to}$`));
    });

    test('is reached from the footer’s Help links', async ({ page }) => {
      await page.goto('/');
      await settled(page);

      const link = footerNav(page, 'Help').getByRole('link', { name: footer, exact: true });
      await expect(link).toHaveAttribute('href', path);
      await link.click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(main(page).getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
    });

    test('states no period but its own, no fee and no officer', async ({ page }) => {
      await page.goto(path);
      await settled(page);
      const text = await main(page).innerText();

      for (const period of periodsIn(text)) {
        expect(periods.some((allowed) => period.toLowerCase().includes(allowed.toLowerCase()) || allowed.toLowerCase().includes(period.toLowerCase())), `"${period}" on ${path}`).toBe(true);
      }
      expect(text).not.toMatch(/restocking fee|free returns?|grievance officer|money[- ]back guarantee|no questions asked|processing fee|return shipping (is )?free/i);
      expect(text).not.toContain('Refund & Cancellation');
    });

    test('does not scroll sideways on a phone', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 900 });
      await page.goto(path);
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible();
      expect(await sideways(page)).toBe(0);
      const box = await main(page).locator('article').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(390 - 8);
    });
  });
}

test.describe('the Return & Replacement Policy', () => {
  test(`allows ${DAYS} calendar days from the recorded delivery, and is never automatic approval`, async ({ page }) => {
    await page.goto('/return-replacement-policy');
    await settled(page);

    const eligibility = section(page, 'eligibility');
    await expect(eligibility).toContainText(
      `no more than ${DAYS} calendar days have passed since the delivery date recorded by the platform`,
    );
    await expect(eligibility).toContainText(`The ${DAYS} days are counted from the delivery date the platform records`);
    await expect(eligibility).toContainText('This applies to every retail product');
    await expect(eligibility).toContainText('for an item whose earlier request has already been decided');

    const notAutomatic = section(page, 'not-automatic');
    await expect(notAutomatic.getByRole('heading')).toContainText('Submitting a Request Is Not Automatic Approval');
    await expect(notAutomatic).toContainText('does not by itself mean a replacement will be sent, and it does not start a refund');
    await expect(section(page, 'replacement-not-possible')).toContainText(
      'No refund is started automatically by a replacement request.',
    );
    // Wholesale keeps its own route; returns for a refund stay the seller's terms.
    await expect(section(page, 'overview')).toContainText('Wholesale (B2B) orders are not covered by the replacement request');
    await expect(section(page, 'returns')).toContainText('There is no single return period for the whole platform.');
    await expect(section(page, 'pickup')).toHaveText(/The seller tells you on the request how the original product is to be handed back\./);
  });

  test('promises nothing more: no guarantee, no free pickup', async ({ page }) => {
    await page.goto('/return-replacement-policy');
    await settled(page);
    const text = (await main(page).innerText()).toLowerCase();

    expect(text).not.toMatch(/guarantee(d)? (a )?replacement|replacement (is )?guaranteed|at no (charge|cost) to you|free (pickup|replacement)/);
  });
});

test.describe('the Cancellation Policy', () => {
  test('keeps today’s rules: no fee, retail until paid, wholesale until packed, refunds per the Refund Policy', async ({ page }) => {
    await page.goto('/cancellation-policy');
    await settled(page);

    await expect(section(page, 'overview')).toContainText('The platform does not charge a cancellation fee.');
    await expect(section(page, 'before-confirmation')).toContainText(
      'unless an online payment for it is still being verified',
    );
    await expect(section(page, 'after-confirmation')).toContainText('can no longer be cancelled from your account');
    await expect(section(page, 'b2b-cancellation')).toContainText('until the seller has packed it');
    await expect(section(page, 'refund-after-cancellation')).toContainText(
      `we initiate it within ${REFUND_TIMELINE.initiatedWithinBusinessDays} business days of the cancellation`,
    );
    await expect(section(page, 'refund-after-cancellation').getByRole('link', { name: 'Refund Policy' })).toHaveAttribute(
      'href',
      '/refund-policy',
    );
  });
});

test.describe('the footer and the routes', () => {
  test('Help lists the three policies, each once; Legal is unchanged', async ({ page }) => {
    await page.goto('/');
    await settled(page);

    await expect(footerNav(page, 'Help').getByRole('link')).toHaveText(HELP_LINKS.map(([name]) => name));
    await expect(footerNav(page, 'Legal').getByRole('link')).toHaveText(LEGAL_LINKS.map(([name]) => name));
    const hrefs = await page.locator('footer nav a').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(hrefs).toEqual([...HELP_LINKS, ...LEGAL_LINKS].map(([, to]) => to));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  test('each policy is routed once, and the three are different pages', async ({ page }) => {
    const router = fs.readFileSync(new URL('../../../src/app/router.jsx', import.meta.url), 'utf8');
    for (const { path } of PAGES) {
      const routes = router.match(new RegExp(`path: '${path.slice(1)}'`, 'g')) ?? [];
      expect(routes, `${path} in router.jsx`).toHaveLength(1);
    }

    const headings = [];
    for (const { path } of PAGES) {
      await page.goto(path);
      await settled(page);
      headings.push(await main(page).getByRole('heading', { level: 1 }).innerText());
    }
    expect(headings).toEqual(PAGES.map(({ heading }) => heading));
  });
});

/* ------------------------------------------------------------------ checkout */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, email) {
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.status(), `${email} could not sign in over the API`).toBe(200);
  return (await login.json()).data.accessToken;
}

/** One of the seeded seller's published, stock-tracked retail products, with stock to sell. */
async function retailProduct(request) {
  const auth = bearer(await tokenFor(request, ACCOUNTS.vendor));
  const rows = (await (await request.get(`${API}/vendor/inventory?limit=100`, auth)).json()).data;
  const [row] = rows
    .filter(
      (entry) =>
        entry.product?.status === 'PUBLISHED' &&
        entry.product.channels.includes('B2C') &&
        entry.mode === 'SHARED' &&
        entry.trackInventory,
    )
    .sort((a, b) => a.product.sku.localeCompare(b.product.sku));
  expect(row, 'the seeded seller has no published, stock-tracked retail product').toBeTruthy();
  const { onHand, reserved } = row.buckets.ALL;
  if (onHand - reserved < 1) {
    const topUp = await request.post(`${API}/vendor/inventory/${row.product.id}/adjust`, {
      ...auth,
      data: { setTo: reserved + 1, reason: 'E2E: stock for a checkout view' },
    });
    expect(topUp.status()).toBe(200);
  }
  return row.product.id;
}

/** A new customer with an address and one item in the cart, signed in to the browser. */
async function customerAtCheckout(page, request) {
  const email = `e2e.policies.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Policy', lastName: 'Reader', email, password: PASSWORD, role: 'CUSTOMER' },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  const token = await tokenFor(request, email);
  const address = await request.post(`${API}/customer/addresses`, {
    ...bearer(token),
    data: {
      label: 'Home', type: 'HOME', recipientName: 'Policy Reader', recipientPhone: '+91 98765 43210',
      line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
    },
  });
  expect(address.ok(), await address.text()).toBe(true);
  const added = await request.post(`${API}/customer/cart/items`, {
    ...bearer(token),
    data: { productId: await retailProduct(request), quantity: 1 },
  });
  expect(added.ok(), await added.text()).toBe(true);

  await page.goto('/login');
  await expect(page.getByLabel(/email/i)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

test.describe('checkout', () => {
  test('names the four documents above "Place order", each a link to its page', async ({ page, request }) => {
    await customerAtCheckout(page, request);
    await page.goto('/checkout');
    await settled(page);

    const notice = page.getByTestId('checkout-policy-notice');
    await expect(notice).toHaveText(
      'By placing this order you agree to the Terms & Conditions, and confirm you have read the Cancellation Policy, Refund Policy and Return & Replacement Policy.',
    );
    for (const [name, to] of [
      ['Terms & Conditions', '/terms'],
      ['Cancellation Policy', '/cancellation-policy'],
      ['Refund Policy', '/refund-policy'],
      ['Return & Replacement Policy', '/return-replacement-policy'],
    ]) {
      await expect(notice.getByRole('link', { name, exact: true })).toHaveAttribute('href', to);
    }
    // Above the button, which it does not change.
    const place = page.getByRole('button', { name: 'Place order' });
    await expect(place).toBeEnabled();
    expect((await notice.boundingBox()).y).toBeLessThan((await place.boundingBox()).y);

    await notice.getByRole('link', { name: 'Return & Replacement Policy' }).click();
    await expect(page).toHaveURL(/\/return-replacement-policy$/);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Return & Replacement Policy' })).toBeVisible();
  });
});
