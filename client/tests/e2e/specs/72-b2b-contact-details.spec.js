import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SECURITY FIX 5 — NO BUYER CONTACT DETAILS IN NEGOTIATION TEXT (web)
 * ==========================================================================
 *
 * Through the real pages:
 *   - the request form and the buyer's conversation warn above the text box;
 *   - a message with a phone number is refused by the server, the page shows
 *     the server's reason and the exact text matched, and the draft is kept;
 *   - an ordinary product question goes through.
 *
 * The server rules are proven in server/tests/integration/securityFix5.api.test.js;
 * the mobile app's equivalent is mobile/__tests__/contactDetailsPrivacy.test.tsx.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const WARNING = /Don't include your email address or phone number/;

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

test('the request form warns before anything is typed', async ({ page, signIn }) => {
  await signIn('b2bBuyer');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/b2b/rfqs/new');
  await settled(page);
  await expect(page.getByTestId('contact-details-warning').first()).toBeVisible();
  await expect(page.getByTestId('contact-details-warning').first()).toHaveText(WARNING);
  page.expectClean();
});

test('a phone number in a message is refused with the reason; a product question goes through', async ({ page, signIn, request }) => {
  const buyerToken = await tokenFor(request, 'b2bBuyer');
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const product = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();
  const created = await request.post(`${API}/customer/b2b/rfqs`, {
    ...bearer(buyerToken),
    data: { delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' }, lines: [{ productId: product.id, quantity: 150 }], requirements: 'EN 397, white, 6-point harness.', submit: true },
  });
  expect(created.status()).toBe(201);
  const rfq = (await created.json()).data.rfq;

  await signIn('b2bBuyer');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/b2b/rfqs/${rfq.id}`);
  await settled(page);

  const conversation = page.locator('form').filter({ has: page.getByRole('button', { name: 'Send', exact: true }) });
  await expect(page.getByTestId('contact-details-warning').last()).toBeVisible();

  const box = conversation.getByLabel('Message');
  await box.fill('Call me on 98765 43210');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(page.getByRole('alert').filter({ hasText: "can't be shared during RFQ negotiation" })).toBeVisible();
  await expect(page.getByTestId('contact-details-errors')).toContainText('98765 43210');
  await expect(box).toHaveValue('Call me on 98765 43210');

  await box.fill('Can you ship 150 within ten days?');
  await conversation.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('#main-content')).toContainText('Can you ship 150 within ten days?');
  await expect(page.getByTestId('contact-details-errors')).toHaveCount(0);

  // The one refused call is the only failure on the page.
  expect(page.networkFailures.filter((line) => !/\/messages — HTTP 422$/.test(line))).toEqual([]);
  expect(page.networkFailures.filter((line) => /\/messages — HTTP 422$/.test(line))).toHaveLength(1);
  expect(page.consoleErrors.filter((line) => !/422/.test(line))).toEqual([]);
});
