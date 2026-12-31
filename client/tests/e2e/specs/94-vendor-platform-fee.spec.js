import crypto from 'node:crypto';
import { test, expect, ACCOUNTS, PASSWORD, API_URL, settled } from '../fixtures.mjs';

/**
 * The annual vendor platform fee, in the browser, on the e2e stack's mock
 * gateway.
 *
 *   1. switch OFF (the default): the fee page says nothing is collected
 *   2. switch ON and the seller's first due date 11 days ago: the seller is LAPSED — the
 *      banner says selling is paused and the selling API refuses with
 *      PLATFORM_FEE_LAPSED, while existing-order reads stay open
 *   3. the seller accepts the Seller Terms and pays: a SIGNED gateway webhook
 *      (never the browser) settles it, the page turns ACTIVE, the banner goes
 *      and selling works again
 *   4. the admin page shows the payment, the revenue and the switch state
 *
 * The switch is global and the due date is the seller's, so both are put back in
 * `afterAll` (the suite runs with one worker).
 */

const API = `${API_URL}/api/v1`;
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const DAY = 86_400_000;

async function tokenFor(request, email) {
  const login = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(login.status(), `${email} could not sign in over the API`).toBe(200);
  return (await login.json()).data.accessToken;
}

async function setSwitch(request, enabled) {
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const response = await request.patch(`${API}/admin/features/vendorPlatformFee`, { ...bearer(admin), data: { enabled } });
  expect(response.ok(), await response.text()).toBe(true);
}

/**
 * The seller's OWN first due date. (A platform-wide date in the past would not
 * lapse a seller the seed approved minutes ago: they still get the new-seller
 * window from approval. That is the rule working, not the test's business.)
 */
async function setSellerFirstDue(request, sellerId, firstDueAt) {
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const response = await request.post(`${API}/admin/platform-fee/sellers/${sellerId}/first-due`, {
    ...bearer(admin),
    data: { firstDueAt },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

let sellerId = null;

function mockWebhook(request, { providerPaymentId, amount }) {
  const raw = JSON.stringify({
    id: `evt_fee_${Date.now()}`,
    type: 'payment.update',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'e2e-fee',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  return request.post(`${API}/vendor-fees/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
}

test.describe.configure({ mode: 'serial' });

test.afterAll(async ({ request }) => {
  if (sellerId) await setSellerFirstDue(request, sellerId, null);
  await setSwitch(request, false);
});

test('switch OFF: the fee page says nothing is being collected', async ({ page, signIn }) => {
  await signIn('vendorB');
  await page.goto('/vendor/platform-fee');
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Annual platform fee', level: 1 })).toBeVisible();
  await expect(page.getByText('Not being collected', { exact: true })).toBeVisible();
  page.expectClean();
});

test('the Workspaces menu offers Platform Fee, and it opens the fee page', async ({ page, signIn }) => {
  await signIn('vendorB');
  await page.goto('/vendor/dashboard');
  await settled(page);
  const button = page.locator('header').getByRole('button', { name: /^workspaces/i });
  await button.click();
  const menu = page.getByRole('navigation', { name: 'Workspaces' });
  await menu.getByRole('link', { name: /^Platform Fee/ }).click();
  await expect(page).toHaveURL(/\/vendor\/platform-fee$/);
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Annual platform fee', level: 1 })).toBeVisible();
  // The switch is still OFF here: the page says so. The amount and the Pay
  // action, once it is collected, are the next test's business.
  await expect(page.getByText('Not being collected', { exact: true })).toBeVisible();
  // The trigger names the workspace this page belongs to.
  await expect(button).toHaveAccessibleName(/Platform Fee/);
  page.expectClean();
});

test('lapsed: banner, selling refused, existing-order reads open; paying restores selling', async ({ page, signIn, request }) => {
  await setSwitch(request, true);
  const vendorToken = await tokenFor(request, ACCOUNTS.vendorB);
  sellerId = (await (await request.get(`${API}/vendor/me`, bearer(vendorToken))).json()).data.seller.id;
  await setSellerFirstDue(request, sellerId, new Date(Date.now() - 11 * DAY).toISOString());

  // The selling API refuses; reads and the settlement balance stay open.
  const refused = await request.post(`${API}/vendor/products`, { ...bearer(vendorToken), data: {} });
  expect(refused.status()).toBe(403);
  expect(await refused.text()).toContain('PLATFORM_FEE_LAPSED');
  expect((await request.get(`${API}/vendor/products`, bearer(vendorToken))).status()).toBe(200);
  expect((await request.get(`${API}/vendor/settlements/balance`, bearer(vendorToken))).status()).toBe(200);

  await signIn('vendorB');
  await page.goto('/vendor/dashboard');
  await settled(page);
  await expect(page.locator('[data-platform-fee-banner="LAPSED"]')).toBeVisible();
  await expect(page.getByText('Selling is paused', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Pay the annual platform fee' }).click();
  await expect(page).toHaveURL(/\/vendor\/platform-fee$/);
  await settled(page);
  await expect(page.getByTestId('fee-state')).toHaveText('Selling paused');
  await expect(page.getByTestId('fee-amount')).toHaveText('₹5,000.00');

  const payButton = page.getByRole('button', { name: /^Pay ₹5,000/ });
  await expect(payButton, 'Pay is offered before the terms are accepted').toBeDisabled();
  await page.getByTestId('fee-accept-terms').check();

  const [started] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/platform-fee/payments' && r.request().method() === 'POST'),
    payButton.click(),
  ]);
  expect(started.status()).toBe(201);
  const sent = JSON.parse(started.request().postData());
  expect(Object.keys(sent).sort(), 'the page sent something besides the terms acceptance').toEqual(['acceptTerms', 'termsVersion']);
  const { payment } = (await started.json()).data;
  expect(payment.amount).toBe(500_000);

  // Only the signed gateway webhook settles it.
  const admin = await tokenFor(request, ACCOUNTS.admin);
  const list = await (await request.get(`${API}/admin/platform-fee/payments`, bearer(admin))).json();
  const row = list.data.items.find((item) => item.id === payment.id);
  expect(row?.providerPaymentId, 'the admin history does not show the attempt').toBeTruthy();
  const hook = await mockWebhook(request, { providerPaymentId: row.providerPaymentId, amount: payment.amount });
  expect(hook.status(), await hook.text()).toBe(200);

  await expect(page.getByTestId('fee-state')).toHaveText('Active', { timeout: 20_000 });
  await expect(page.getByTestId('fee-history')).toContainText('Paid');

  // Selling is back at once.
  const allowed = await request.post(`${API}/vendor/products`, { ...bearer(vendorToken), data: {} });
  expect(allowed.status()).not.toBe(403);

  await page.goto('/vendor/dashboard');
  await settled(page);
  await expect(page.locator('[data-platform-fee-banner]')).toHaveCount(0);
  page.expectClean();
});

test('admin: settings, switch state, payment history and revenue', async ({ page, signIn }) => {
  await signIn('admin');
  await page.goto('/admin/platform-fee');
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Annual platform fee', level: 1 })).toBeVisible();
  await expect(page.getByTestId('fee-switch')).toHaveText('Collecting (switch on)');
  await expect(page.getByLabel('Annual fee (₹)')).toHaveValue('5000');
  await expect(page.getByLabel('Grace period (days)')).toHaveValue('10');
  await expect(page.getByLabel('Renewal window (days)')).toHaveValue('30');
  await expect(page.getByTestId('fee-payments')).toContainText('PAID');
  await expect(page.getByTestId('fee-revenue-net')).not.toHaveText('₹0.00');
  page.expectClean();
});
