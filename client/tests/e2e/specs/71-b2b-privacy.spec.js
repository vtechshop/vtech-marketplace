import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SECURITY FIX 3 — A DRAFT STAYS THE BUYER'S; A SUPPLIER NEVER SEES WHO
 * ==========================================================================
 *
 * Through the real pages:
 *   - a buyer's saved draft is not in the supplier's requests, and the supplier
 *     cannot open it by id;
 *   - the buyer sends it from the request page ("Send to supplier"), and only
 *     then does it reach the supplier;
 *   - the supplier's message inbox labels the buyer "Business buyer" and never
 *     shows their name.
 *
 * The server rules are proven in server/tests/integration/b2bPrivacy.api.test.js.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.status()).toBe(200);
  return (await response.json()).data.accessToken;
}

async function helmet(request, buyerToken) {
  const products = (await (await request.get(`${API}/customer/b2b/products?q=GuardPro&limit=10`, bearer(buyerToken))).json()).data;
  const product = products.find((entry) => entry.sku === 'AUD-A-HELM-01');
  expect(product, 'the seeded GuardPro helmet').toBeTruthy();
  return product;
}

test.describe('a draft request, then a sent one', () => {
  test.describe.configure({ mode: 'serial' });

  let draft;
  let buyerName;

  test('a saved draft is not in the supplier’s requests and cannot be opened by id', async ({ page, signIn, request }) => {
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    const me = (await (await request.get(`${API}/auth/me`, bearer(buyerToken))).json()).data.user;
    buyerName = me.firstName;

    const created = await request.post(`${API}/customer/b2b/rfqs`, {
      ...bearer(buyerToken),
      data: {
        delivery: { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001' },
        lines: [{ productId: (await helmet(request, buyerToken)).id, quantity: 120, targetUnitPrice: 45000 }],
        requirements: 'Draft — not to be seen yet.',
        submit: false,
      },
    });
    expect(created.status()).toBe(201);
    draft = (await created.json()).data.rfq;
    expect(draft.status).toBe('DRAFT');

    const vendorToken = await tokenFor(request, 'vendor');
    expect((await request.get(`${API}/vendor/b2b/rfqs/${draft.id}`, bearer(vendorToken))).status()).toBe(404);

    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/vendor/b2b/rfqs');
    await settled(page);
    await expect(page.locator('#main-content')).not.toContainText(draft.rfqNumber);
    page.expectClean();
  });

  test('the buyer sends it from the request page', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/b2b/rfqs/${draft.id}`);
    await settled(page);

    const send = page.getByRole('button', { name: 'Send to supplier' }).first();
    await expect(send).toBeVisible();
    await send.click();
    await expect(page.getByRole('button', { name: 'Send to supplier' })).toHaveCount(0);
    await expect(page.locator('#main-content')).toContainText(/waiting for (the )?supplier/i);
    page.expectClean();
  });

  test('now the supplier has it — and their inbox calls the buyer “Business buyer”', async ({ page, signIn, request }) => {
    const buyerToken = await tokenFor(request, 'b2bBuyer');
    const detail = (await (await request.get(`${API}/customer/b2b/rfqs/${draft.id}`, bearer(buyerToken))).json()).data;
    expect(detail.conversationId, 'sending opened the thread').toBeTruthy();
    const posted = await request.post(`${API}/customer/b2b/conversations/${detail.conversationId}/messages`, {
      ...bearer(buyerToken),
      data: { body: 'Can these ship within ten days?' },
    });
    expect(posted.status()).toBeLessThan(300);

    await signIn('vendor');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/vendor/b2b/rfqs');
    await settled(page);
    await expect(page.locator('#main-content')).toContainText(draft.rfqNumber);

    await page.locator('header').getByRole('button', { name: /^messages/i }).click();
    const panel = page.getByRole('dialog', { name: 'Messages' });
    const row = panel.getByRole('button').filter({ hasText: 'Can these ship within ten days?' });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Business buyer');
    await expect(panel).not.toContainText(buyerName);
    page.expectClean();
  });
});
