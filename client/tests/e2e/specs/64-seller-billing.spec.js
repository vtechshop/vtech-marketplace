import { test, expect, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  SELLER BILLING & INVOICE DETAILS
 * ==========================================================================
 *
 * Against the real API. Each run opens its OWN seller (register → apply to
 * sell), so the seeded sellers other specs depend on are never changed.
 *
 * MEDIA STORAGE. A logo or signature is an upload; this stack has no media
 * storage, so an image that passes every check stops at 503 — and that refusal
 * is what is checked here. The spec first asks the API whether storage is
 * configured and refuses to run its upload checks if it is: an upload test must
 * never reach a real media account.
 *
 * The admin view sits on the verification review page, which lists only
 * PENDING applications, and an application cannot be completed here (its
 * documents are uploads). So that one test stands in the queue and the
 * application — pointing at this run's real seller — and leaves the billing
 * panel and its API real.
 */

const API = `${API_URL}/api/v1`;
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
const GSTIN = '27AAPFU0939F1ZV';
const PAN = 'AAPFU0939F';

const DETAILS = {
  legalBusinessName: 'E2E Tools Private Limited',
  address: { line1: '12 MG Road', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
  invoiceEmail: 'billing@e2e.example',
  invoicePhone: '+91 98765 43210',
  authorizedSignatoryName: 'Riya Sharma',
};

async function login(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.status()).toBe(200);
  return response.json().then((body) => body.data.accessToken);
}

/** A seller of its own for this run: a new account that applies to sell. */
async function freshSeller(request) {
  const email = `e2e.billing.${Date.now()}${Math.floor(Math.random() * 1000)}@example.com`;
  const registered = await request.post(`${API}/auth/register`, {
    data: { firstName: 'Billing', lastName: 'Tester', email, password: PASSWORD },
  });
  expect(registered.status()).toBe(201);
  const applied = await request.post(`${API}/vendor/register`, {
    ...bearer(await login(request, email)),
    data: { businessName: `E2E Billing ${Date.now()}`, sellerType: 'RETAILER', gstNumber: GSTIN, panNumber: PAN },
  });
  expect(applied.status()).toBe(201);
  // The VENDOR role takes effect on the next sign-in.
  const token = await login(request, email);
  return { email, token, sellerId: (await applied.json()).data.seller.id };
}

/** Sign in through the real form, as the fixture does for the seeded roles. */
async function signInAs(page, email) {
  await page.goto('/');
  await page.context().clearCookies();
  await page.evaluate(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {
      /* a context that blocks storage is still signed out */
    }
  });
  await page.goto('/login');
  const emailField = page.getByLabel(/email/i);
  await expect(emailField).toBeVisible({ timeout: 30_000 });
  await emailField.fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

async function openBilling(page) {
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/billing' && r.request().method() === 'GET');
  await page.goto('/vendor/billing');
  await loaded;
  await expect(page.getByRole('heading', { level: 1, name: /billing & invoice details/i })).toBeVisible();
}

const field = (page, testId) => page.getByTestId(testId);

test.describe('a seller’s billing & invoice details', () => {
  test('reached from the seller page; GSTIN and PAN read-only; saved, refused field by field, and kept', async ({ page, request }) => {
    const seller = await freshSeller(request);
    await signInAs(page, seller.email);

    await page.goto('/vendor');
    await page.getByRole('link', { name: /billing & invoice details/i }).first().click();
    await expect(page).toHaveURL(/\/vendor\/billing$/);
    await expect(page.getByTestId('billing-status')).toContainText('Not set up yet');

    // From the registration, as text — not a field.
    await expect(page.getByTestId('billing-gstin')).toHaveText(GSTIN);
    await expect(page.getByTestId('billing-pan')).toHaveText(PAN);
    await expect(page.getByTestId('billing-form').getByLabel(/gstin|pan/i)).toHaveCount(0);

    await field(page, 'billing-legal-name').fill(DETAILS.legalBusinessName);
    await field(page, 'billing-line1').fill(DETAILS.address.line1);
    await field(page, 'billing-city').fill(DETAILS.address.city);
    await field(page, 'billing-state').fill(DETAILS.address.state);
    await field(page, 'billing-pincode').fill('4110');
    await field(page, 'billing-email').fill(DETAILS.invoiceEmail);
    await field(page, 'billing-phone').fill(DETAILS.invoicePhone);
    await field(page, 'billing-signatory').fill(DETAILS.authorizedSignatoryName);

    // The preview reads as the invoice will, before saving.
    await expect(page.getByTestId('billing-preview-name')).toHaveText(DETAILS.legalBusinessName);
    await expect(page.getByTestId('billing-preview')).toContainText(`GSTIN: ${GSTIN}`);
    await expect(page.getByTestId('billing-preview')).not.toContainText('PAN');
    await expect(page.getByTestId('billing-preview-signatory')).toContainText(DETAILS.authorizedSignatoryName);

    // Refused in the browser, beside the field it is about — nothing is sent
    // (the server refuses it as well; the API specs cover that).
    const puts = [];
    const onRequest = (r) => {
      if (new URL(r.url()).pathname === '/api/v1/vendor/billing' && r.method() === 'PUT') puts.push(r);
    };
    page.on('request', onRequest);
    await page.getByTestId('billing-save').click();
    await expect(page.getByText('Enter a valid 6-digit PIN code')).toBeVisible();
    page.off('request', onRequest);
    expect(puts).toHaveLength(0);

    await field(page, 'billing-pincode').fill(DETAILS.address.pincode);
    const saved = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/billing' && r.request().method() === 'PUT');
    await page.getByTestId('billing-save').click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByTestId('billing-saved')).toBeVisible();
    await expect(page.getByTestId('billing-status')).toContainText('Complete');

    // Kept: a fresh load shows what was saved, and the server agrees.
    await openBilling(page);
    await expect(field(page, 'billing-legal-name')).toHaveValue(DETAILS.legalBusinessName);
    await expect(field(page, 'billing-pincode')).toHaveValue(DETAILS.address.pincode);
    const stored = await (await request.get(`${API}/vendor/billing`, bearer(seller.token))).json();
    expect(stored.data.billingDetails).toMatchObject({ legalBusinessName: DETAILS.legalBusinessName, invoiceEmail: DETAILS.invoiceEmail });

    expect(page.networkFailures.filter((line) => !/PUT \S+\/api\/v1\/vendor\/billing — HTTP 422$/.test(line))).toEqual([]);
  });

  test('the API refuses GSTIN and PAN here, and anyone who is not this seller', async ({ request }) => {
    const seller = await freshSeller(request);

    const tax = await request.put(`${API}/vendor/billing`, { ...bearer(seller.token), data: { ...DETAILS, gstNumber: '29ZZZZZ9999Z1Z5' } });
    expect(tax.status()).toBe(422);
    expect((await request.put(`${API}/vendor/billing`, { ...bearer(seller.token), data: { ...DETAILS, panNumber: 'ZZZZZ9999Z' } })).status()).toBe(422);
    const me = await (await request.get(`${API}/vendor/me`, bearer(seller.token))).json();
    expect(me.data.seller.gstNumber).toBe(GSTIN);

    expect((await request.get(`${API}/vendor/billing`)).status()).toBe(401);
    const customer = await login(request, ACCOUNTS.customer);
    expect((await request.get(`${API}/vendor/billing`, bearer(customer))).status()).toBe(403);
    expect((await request.get(`${API}/admin/sellers/${seller.sellerId}/billing`, bearer(customer))).status()).toBe(403);

    // Administrators read, masked; no admin route writes.
    const admin = await login(request, ACCOUNTS.admin);
    await request.put(`${API}/vendor/billing`, { ...bearer(seller.token), data: DETAILS });
    const view = await (await request.get(`${API}/admin/sellers/${seller.sellerId}/billing`, bearer(admin))).json();
    expect(view.data.registration.panNumber).toBe('XXXXXX939F');
    expect(view.data.billingDetails.legalBusinessName).toBe(DETAILS.legalBusinessName);
    expect((await request.put(`${API}/admin/sellers/${seller.sellerId}/billing`, { ...bearer(admin), data: DETAILS })).status()).toBe(404);
  });

  test('a logo or signature: PNG/JPEG only before anything is sent, and this stack — with no storage — says so', async ({ page, request }) => {
    const health = await (await request.get(`${API}/health`)).json();
    // Never upload to a real media account from a test run.
    expect(health.data.cloudinary, 'media storage is configured for this run; refusing to run upload checks').toBe('not_configured');

    const seller = await freshSeller(request);
    await signInAs(page, seller.email);
    await openBilling(page);

    // Refused in the page: nothing reaches the server.
    let sent = 0;
    page.on('request', (r) => {
      if (/\/api\/v1\/vendor\/billing\/(logo|signature)$/.test(new URL(r.url()).pathname)) sent += 1;
    });
    await page.getByTestId('billing-logo-input').setInputFiles({ name: 'art.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
    await expect(page.getByTestId('billing-logo-error')).toContainText('PNG or JPEG');
    await page.getByTestId('billing-signature-input').setInputFiles({
      name: 'sign.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(1024 * 1024 + 1),
    });
    await expect(page.getByTestId('billing-signature-error')).toContainText('1 MB');
    expect(sent).toBe(0);

    // A real PNG passes every check, and stops at the missing storage.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const upload = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/vendor/billing/logo');
    await page.getByTestId('billing-logo-input').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
    expect((await upload).status()).toBe(503);
    await expect(page.getByTestId('billing-logo-error')).toContainText(/media storage is not configured/i);

    expect(page.networkFailures.filter((line) => !/PUT \S+\/api\/v1\/vendor\/billing\/logo — HTTP 503$/.test(line))).toEqual([]);
  });
});

test.describe('an administrator’s read-only view', () => {
  test('on the seller review, PAN masked, with nothing to edit', async ({ page, request, signIn }) => {
    const seller = await freshSeller(request);
    await request.put(`${API}/vendor/billing`, { ...bearer(seller.token), data: DETAILS });

    // Stand-ins for the queue and the application (see the note at the top); the billing panel is real.
    const application = {
      submission: { id: 'e2e-verification', round: 1, decision: null, submittedAt: new Date().toISOString(), reviewNote: null, changesRequested: [] },
      submittedSnapshot: { gstNumber: GSTIN, panNumber: 'XXXXXX939F' },
      seller: { id: seller.sellerId, businessName: 'E2E Billing', sellerType: 'RETAILER', sellingChannels: [], address: null },
      documents: [],
    };
    await page.route((url) => url.pathname === '/api/v1/admin/sellers/verifications', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          message: 'ok',
          data: [{ id: 'e2e-verification', round: 1, submittedAt: application.submission.submittedAt, documentCount: 0, seller: { id: seller.sellerId, businessName: 'E2E Billing', sellerType: 'RETAILER', status: 'UNDER_REVIEW', gstNumber: GSTIN } }],
          meta: { pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } },
        }),
      }),
    );
    await page.route((url) => url.pathname === '/api/v1/admin/sellers/verifications/e2e-verification', (route) =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, message: 'ok', data: application }) }),
    );

    await signIn('admin');
    const billing = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/v1/admin/sellers/${seller.sellerId}/billing`);
    await page.goto('/admin/sellers');
    await page.getByRole('button', { name: /E2E Billing/ }).first().click();
    expect((await billing).status()).toBe(200);

    const panel = page.getByTestId('admin-seller-billing');
    await expect(panel).toContainText(DETAILS.legalBusinessName);
    await expect(panel).toContainText('XXXXXX939F');
    // The GSTIN contains the PAN by design; outside it, the PAN appears nowhere.
    expect((await panel.innerText()).replaceAll(GSTIN, '')).not.toContain(PAN);
    await expect(panel.locator('input, textarea, select')).toHaveCount(0);
    await expect(panel.getByRole('button')).toHaveCount(0);
  });
});
