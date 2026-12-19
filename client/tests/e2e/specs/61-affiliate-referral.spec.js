import crypto from 'node:crypto';
import { test, expect, settled, ACCOUNTS, PASSWORD, API_URL } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';
import { formatRateBasisPoints } from '../../../src/features/affiliate/commissionDisplay.js';

/**
 * ==========================================================================
 *  A REFERRAL, FROM THE LINK TO THE COMMISSION
 * ==========================================================================
 *
 * The affiliate programme is three people and a link, and every part of it is
 * tested at the API — but the part that only exists in a browser never was: a
 * code arrives in a URL, is held in the tab until somebody signs in, and is
 * then claimed by a component nobody sees. If that quietly fails, affiliates
 * send customers and earn nothing, and no error is shown to anyone.
 *
 *   somebody joins            through the form, and is told they are being reviewed
 *   the administrator         finds the application and activates it
 *   the affiliate             now has a link that works
 *   a customer follows it     signed out; the code is kept, and claimed — once —
 *                             the moment they sign in
 *   they buy something        through the cart and the checkout
 *   the affiliate             sees a commission awaiting delivery
 *   the order is delivered    and the commission is approved
 *
 * EVERYTHING THOSE THREE DO IS DONE IN THE PAGE. The test joins nobody, approves
 * nobody and attributes nobody itself, and it never writes the tab's storage.
 *
 * THE MONEY IS THE SERVER'S. Nothing the browser sends names an affiliate, a
 * rate or an amount; the commission is read back from the administrator's
 * record and checked against the order it was earned on.
 *
 * AND THE AFFILIATE NEVER LEARNS WHO BOUGHT. Not the customer's name, their
 * email, their account or the order's id — on any page, or in anything the
 * server answers them with.
 *
 * IT STOPS AT "APPROVED". A commission clears only when the housekeeping job
 * runs after the hold, and nothing in the application triggers that — so being
 * paid is not something this spec can show, and it does not pretend to.
 *
 * WHAT IS ARRANGED OUTSIDE THE PAGE, as 18 and 20 arrange it: the referred
 * customer's account and delivery address exist beforehand, the gateway's
 * signed callback pays the order, and the seller's own fulfilment calls deliver
 * it. The product's stock is set by this spec and put back.
 */

const API = `${API_URL}/api/v1`;
/** stack.mjs fixes this so a test can act as the payment gateway. */
const E2E_WEBHOOK_SECRET = 'e2e-payment-webhook-secret-value-32chars';
const bearer = (token) => ({ headers: { Authorization: `Bearer ${token}` } });
/** Where ReferralCapture keeps the code until somebody signs in. Read here, never written. */
const PENDING_REFERRAL = 'mp_pending_referral';
const stamp = Date.now().toString(36);

/** Names nothing else in the stack uses, so finding one on an affiliate's page means a leak. */
const BUYER = {
  firstName: 'Zephyrine',
  lastName: 'Quillfeather',
  email: `e2e.referred.${stamp}@example.test`,
};

async function loginOverApi(request, email) {
  const response = await request.post(`${API}/auth/login`, { data: { email, password: PASSWORD } });
  expect(response.status(), `could not sign ${email} in over the API`).toBe(200);
  return (await response.json()).data.accessToken;
}

const tokenFor = (request, role) => loginOverApi(request, ACCOUNTS[role]);

async function userId(request, token) {
  const response = await request.get(`${API}/users/me`, bearer(token));
  expect(response.status()).toBe(200);
  const body = (await response.json()).data;
  return (body.user ?? body).id;
}

/* -------------------------------------------------------------------------- *
 * Stock, payment and delivery — as 18 and 20 do them
 * -------------------------------------------------------------------------- */

/** A retail product the seeded vendor owns, with the stock it started with. */
async function vendorProduct(request, vendorToken) {
  const home = (await (await request.get(`${API}/catalog/home`)).json()).data;
  const stock = await request.get(`${API}/vendor/inventory?limit=100`, bearer(vendorToken));
  const owned = new Map(
    (await stock.json()).data.filter((row) => row.product).map((row) => [row.product.id, row]),
  );
  const product = home.newArrivals.find((item) => {
    const row = owned.get(item.id);
    return row && row.mode === 'SHARED' && row.trackInventory;
  });
  expect(product, 'no tracked retail product owned by the seeded vendor').toBeTruthy();
  return { id: product.id, name: product.name, onHand: owned.get(product.id).buckets.ALL.onHand };
}

async function stockOf(request, vendorToken, productId) {
  const response = await request.get(`${API}/vendor/inventory/${productId}`, bearer(vendorToken));
  return (await response.json()).data.inventory.buckets.ALL;
}

async function setAvailable(request, vendorToken, product, available) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  const response = await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: reserved + available, reason: 'E2E affiliate referral check' },
  });
  expect(response.status(), 'the seller API refused the stock change').toBe(200);
}

async function restore(request, vendorToken, product) {
  const { reserved } = await stockOf(request, vendorToken, product.id);
  await request.post(`${API}/vendor/inventory/${product.id}/adjust`, {
    ...bearer(vendorToken),
    data: { setTo: Math.max(product.onHand, reserved), reason: 'E2E affiliate referral check — restore' },
  });
}

/** Deliver the gateway's callback for a payment, signed with the harness's test secret. */
async function settleAtGateway(request, adminToken, paymentId) {
  const view = await request.get(`${API}/admin/payments/${paymentId}`, bearer(adminToken));
  expect(view.status()).toBe(200);
  const { providerPaymentId, amount } = (await view.json()).data.payment;
  const raw = JSON.stringify({
    id: `evt_referral_${Date.now()}`,
    type: 'payment.captured',
    paymentId: providerPaymentId,
    status: 'PAID',
    amount,
    currency: 'INR',
    reference: 'referral_ref_paid',
  });
  const signature = `sha256=${crypto.createHmac('sha256', E2E_WEBHOOK_SECRET).update(raw).digest('hex')}`;
  const delivered = await request.post(`${API}/payments/webhook/mock`, {
    headers: { 'Content-Type': 'application/json', 'X-Mock-Signature': signature },
    data: raw,
  });
  expect(delivered.status(), 'the signed webhook was refused').toBe(200);
}

/** Move an order through the seller's real fulfilment: process, ship, deliver. */
async function fulfil(request, vendorToken, orderId) {
  const base = `${API}/vendor/b2b/orders/${orderId}`;
  const step = async (label, promise) => {
    const response = await promise;
    expect(response.status(), `${label}: ${await response.text()}`).toBeLessThan(300);
    return response.json();
  };
  await step('process', request.post(`${base}/process`, { ...bearer(vendorToken), data: {} }));
  await step('ready to ship', request.post(`${base}/ready-to-ship`, { ...bearer(vendorToken), data: {} }));
  const shipment = await step(
    'create shipment',
    request.post(`${base}/shipments`, { ...bearer(vendorToken), data: { idempotencyKey: `referral-ship-${orderId}` } }),
  );
  await step(
    'mark shipped',
    request.post(`${base}/shipments/${shipment.data.shipment.id}/ship`, {
      ...bearer(vendorToken),
      data: { carrier: 'Test Courier', trackingReference: `REF-${orderId.slice(-6)}` },
    }),
  );
  await step('confirm delivery', request.post(`${base}/confirm-delivery`, { ...bearer(vendorToken), data: {} }));
}

/* -------------------------------------------------------------------------- *
 * The programme, as the server holds it
 * -------------------------------------------------------------------------- */

/** The administrator's record of an affiliate's commissions — the one with the ids in it. */
async function commissionsOf(request, adminToken, affiliateId) {
  const response = await request.get(`${API}/admin/affiliates/${affiliateId}/commissions?limit=50`, bearer(adminToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data ?? [];
}

async function adminAffiliate(request, adminToken, affiliateId) {
  const response = await request.get(`${API}/admin/affiliates/${affiliateId}`, bearer(adminToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data.affiliate;
}

/** The affiliate's own list of who they referred — which names nobody. */
async function referralsOf(request, affiliateToken) {
  const response = await request.get(`${API}/affiliate/referrals?limit=50`, bearer(affiliateToken));
  expect(response.status()).toBe(200);
  return (await response.json()).data ?? [];
}

/* -------------------------------------------------------------------------- *
 * The pages
 * -------------------------------------------------------------------------- */

const main = (page) => page.locator('#main-content');
/** One of the earnings figures on the affiliate's dashboard, by its label. */
const earning = (page, label) =>
  main(page).locator('dl > div').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd');
const isAttribution = (r) => new URL(r.url()).pathname === '/api/v1/affiliate/attribute' && r.method() === 'POST';

/** Sign in through the real form, in whatever tab this is. */
async function signInThroughTheForm(page, email) {
  await page.goto('/login');
  const emailField = page.getByLabel(/email/i);
  await expect(emailField, 'the login form never rendered').toBeVisible({ timeout: 30_000 });
  await emailField.fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** Nothing on the page says who bought, or which order of theirs it was. */
async function expectNoBuyerOn(page, { customerId, orderId }, where) {
  const text = await main(page).innerText();
  for (const [what, value] of [
    ['the customer’s first name', BUYER.firstName],
    ['the customer’s last name', BUYER.lastName],
    ['the customer’s email', BUYER.email],
    ['the customer’s account id', customerId],
    ['the order’s id', orderId],
  ]) {
    expect(text.toLowerCase(), `${where} shows the affiliate ${what}`).not.toContain(String(value).toLowerCase());
  }
}

test.describe('a referral becomes a commission', () => {
  let adminToken;
  let vendorToken;
  let product;

  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    adminToken = await tokenFor(request, 'admin');
    vendorToken = await tokenFor(request, 'vendor');
    product = await vendorProduct(request, vendorToken);
    await request.dispose();
  });

  test.afterAll(async ({ playwright }) => {
    // Leave the stock as the other specs expect it.
    const request = await playwright.request.newContext();
    if (product) await restore(request, vendorToken, product);
    await request.dispose();
  });

  test('somebody joins and is approved, a customer follows their link and buys, and the commission is approved on delivery', async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(420_000);
    await setAvailable(request, vendorToken, product, 50);

    // The other accounts whose reach is checked along the way.
    const otherCustomerToken = await tokenFor(request, 'customer');
    const otherAffiliateToken = await tokenFor(request, 'affiliate');

    // The customer who will be referred: an account and somewhere to deliver to.
    const opened = await request.post(`${API}/auth/register`, {
      data: { firstName: BUYER.firstName, lastName: BUYER.lastName, email: BUYER.email, password: PASSWORD },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    const buyerToken = await loginOverApi(request, BUYER.email);
    const customerId = await userId(request, buyerToken);
    const addressed = await request.post(`${API}/customer/addresses`, {
      ...bearer(buyerToken),
      data: {
        label: 'Home', type: 'HOME', recipientName: 'Z Q', recipientPhone: '+91 98765 43210',
        line1: '12 Example Street', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600001',
      },
    });
    expect(addressed.status(), await addressed.text()).toBeLessThan(300);

    /* ---------------------------------------------------------------------- *
     * SOMEBODY APPLIES — on Create Account, the only place to apply
     * ---------------------------------------------------------------------- */
    const affiliateEmail = `e2e.promoter.${stamp}@example.test`;
    const displayName = `Referral Promoter ${stamp}`;

    // A Super Admin opens the programme (closed by default), and closes it again
    // at the end of this test.
    const setProgramme = (open) =>
      request.patch(`${API}/admin/settings`, {
        ...bearer(adminToken),
        data: { limits: { affiliateRegistrationOpen: open } },
      });
    expect((await setProgramme(true)).status()).toBe(200);

    let applied;
    try {
      await page.goto('/register');
      await expect(page.getByLabel(/first name/i), 'the registration form never rendered').toBeVisible({ timeout: 30_000 });
      await page.getByLabel(/first name/i).fill('Referral');
      await page.getByLabel(/last name/i).fill('Promoter');
      await page.getByLabel(/^email/i).fill(affiliateEmail);
      await page.getByLabel(/^password/i).fill(PASSWORD);
      await page.locator('input[name="confirmPassword"]').fill(PASSWORD);
      await page.getByLabel(/account type/i).selectOption({ label: 'Affiliate' });
      await page.getByLabel(/display name/i).fill(displayName);

      const [joined] = await Promise.all([
        page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/auth/register' && r.request().method() === 'POST'),
        page.locator('form').getByRole('button', { name: /create account/i }).click(),
      ]);
      expect(joined.status(), await joined.text()).toBe(201);
      // One request: a customer account and its application. No role, no status, no rate.
      const sent = joined.request().postDataJSON();
      expect(sent.role).toBe('CUSTOMER');
      expect(Object.keys(sent.affiliateApplication).sort()).toEqual(['displayName']);
      applied = (await joined.json()).data.affiliate;
    } finally {
      await setProgramme(false);
    }
    expect(applied).toMatchObject({ status: 'PENDING', displayName, referralUrl: null });
    const affiliateId = applied.id;
    const webOrigin = new URL(page.url()).origin;

    // Told so — and given no link, because there is nothing to share yet.
    await expect(page).toHaveURL(/\/affiliate$/, { timeout: 20_000 });
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: 'Affiliate', exact: true })).toBeVisible();
    await expect(main(page).locator('header')).toContainText('Awaiting approval');
    await expect(main(page).getByText('Your application is being reviewed')).toBeVisible();
    await expect(main(page).getByLabel('Referral code')).toHaveCount(0);
    const code = applied.referralCode;
    expect(code).toMatch(/^[A-Z0-9]{4,}$/);

    const affiliateToken = await loginOverApi(request, affiliateEmail);
    const affiliateUserId = await userId(request, affiliateToken);

    // And it really does nothing: the link sends a visitor to the shop with no code on it.
    const tooEarly = await request.get(`${API}/r/${code}`, { maxRedirects: 0 });
    expect(tooEarly.status()).toBe(302);
    expect(tooEarly.headers().location, 'an unapproved affiliate’s link carries their code').toBe(`${webOrigin}/`);
    // An applicant is not an affiliate yet (Phase 2: no role until approved), so
    // there are no referrals to read at all.
    expect((await request.get(`${API}/affiliate/referrals?limit=50`, bearer(affiliateToken))).status()).toBe(403);

    // Nobody but an administrator decides it. Asked now, while there is something to decide.
    for (const [who, token] of [['a customer', otherCustomerToken], ['a seller', vendorToken], ['the applicant', affiliateToken]]) {
      const list = await request.get(`${API}/admin/affiliates`, bearer(token));
      expect(list.status(), `${who} read the affiliate queue`).toBe(403);
      const decide = await request.post(`${API}/admin/affiliates/${affiliateId}/review`, {
        ...bearer(token),
        data: { decision: 'ACTIVATE' },
      });
      expect(decide.status(), `${who} decided an affiliate application`).toBe(403);
    }
    expect((await adminAffiliate(request, adminToken, affiliateId)).status).toBe('PENDING');

    /* ---------------------------------------------------------------------- *
     * THE ADMINISTRATOR — in a browser of their own, activates the application
     * ---------------------------------------------------------------------- */
    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      const pageErrors = [];
      adminPage.on('pageerror', (error) => pageErrors.push(error.message));
      await signInThroughTheForm(adminPage, ACCOUNTS.admin);

      await adminPage.goto('/admin/affiliates');
      await settled(adminPage);
      await expect(main(adminPage).getByRole('heading', { level: 1, name: 'Affiliates', exact: true })).toBeVisible();
      // It opens on the applications waiting for a decision, and this one is among them.
      await expect(main(adminPage).getByLabel('Show')).toHaveValue('PENDING');
      const queued = main(adminPage).getByRole('button', { name: new RegExp(displayName) });
      await expect(queued).toHaveCount(1);
      await expect(queued).toContainText('Awaiting approval');
      await expect(queued).toContainText(code);
      await queued.click();

      await expect(main(adminPage).getByRole('heading', { name: displayName, exact: true })).toBeVisible();
      const [decided] = await Promise.all([
        adminPage.waitForResponse(
          (r) => new URL(r.url()).pathname === `/api/v1/admin/affiliates/${affiliateId}/review` && r.request().method() === 'POST',
        ),
        main(adminPage).getByRole('button', { name: 'Activate', exact: true }).click(),
      ]);
      expect(decided.status(), await decided.text()).toBe(200);
      expect(decided.request().postDataJSON()).toEqual({ decision: 'ACTIVATE' });

      // No longer waiting for a decision — and found among the active ones instead.
      await expect(main(adminPage).getByRole('button', { name: new RegExp(displayName) })).toHaveCount(0);
      await main(adminPage).getByLabel('Show').selectOption('ACTIVE');
      const active = main(adminPage).getByRole('button', { name: new RegExp(displayName) });
      await expect(active).toHaveCount(1);
      await expect(active).toContainText('Active');
      expect(pageErrors).toEqual([]);
    } finally {
      await adminContext.close();
    }
    expect(await adminAffiliate(request, adminToken, affiliateId)).toMatchObject({ status: 'ACTIVE', userId: affiliateUserId });

    /* ---------------------------------------------------------------------- *
     * THE AFFILIATE — now has a link that works
     * ---------------------------------------------------------------------- */
    await page.reload();
    await settled(page);
    await expect(main(page).locator('header')).toContainText('Active');
    await expect(main(page).getByText('Your application is being reviewed')).toHaveCount(0);
    await expect(main(page).getByText('Anyone who follows this and signs in is attributed to you.')).toBeVisible();
    await expect(main(page).getByLabel('Referral code')).toHaveValue(code);
    const link = await main(page).getByLabel('Link').inputValue();
    expect(new URL(link).pathname, 'the published link is not the referral route').toBe(`/api/v1/r/${code}`);
    await expect(main(page).getByText('No referrals yet')).toBeVisible();
    await expect(main(page).getByText('Nothing earned yet')).toBeVisible();

    // WHERE IT SENDS PEOPLE, asked without going there. Nothing below opens the
    // link in a browser unless it leads to this stack's own storefront.
    const redirect = await request.get(link, { maxRedirects: 0 });
    expect(redirect.status()).toBe(302);
    const destination = redirect.headers().location;
    expect(new URL(destination).origin, `the referral link leads away from the E2E storefront, to ${new URL(destination).origin}`).toBe(webOrigin);
    expect(destination).toBe(`${webOrigin}/?ref=${code}`);
    console.log(`[61] referral redirect: 302 -> ${webOrigin}/?ref=<code> (the E2E web origin)`);
    // Asking counted as a visit, as following the link does. One so far: this one.
    expect((await adminAffiliate(request, adminToken, affiliateId)).clickCount).toBe(1);

    /* ---------------------------------------------------------------------- *
     * A CUSTOMER — signed out, follows the link, and then signs in
     * ---------------------------------------------------------------------- */
    const buyerContext = await browser.newContext();
    try {
      const buyerPage = await buyerContext.newPage();
      const buyerErrors = [];
      buyerPage.on('pageerror', (error) => buyerErrors.push(error.message));
      const attributions = [];
      buyerPage.on('request', (r) => {
        if (isAttribution(r)) attributions.push(r);
      });

      await buyerPage.goto(link);
      // On this stack's storefront, with the code taken back out of the address.
      await expect(buyerPage).toHaveURL(`${webOrigin}/`);
      await settled(buyerPage);
      // The customer's visit was counted, once.
      expect((await adminAffiliate(request, adminToken, affiliateId)).clickCount).toBe(2);
      await expect(buyerPage.getByRole('button', { name: /^sign out$/i })).toHaveCount(0);
      // Kept for later — and nothing claimed, because nobody is signed in.
      expect(await buyerPage.evaluate((key) => window.sessionStorage.getItem(key), PENDING_REFERRAL)).toBe(code);
      expect(attributions).toHaveLength(0);
      expect(await referralsOf(request, affiliateToken)).toHaveLength(0);

      // They look around first. The code is still there when they come to sign in.
      await buyerPage.goto(`/products/${product.id}`);
      await settled(buyerPage);
      expect(await buyerPage.evaluate((key) => window.sessionStorage.getItem(key), PENDING_REFERRAL)).toBe(code);
      expect(attributions).toHaveLength(0);

      const claimed = buyerPage.waitForResponse((r) => isAttribution(r.request()));
      await signInThroughTheForm(buyerPage, BUYER.email);
      const claim = await claimed;
      expect(claim.status(), await claim.text()).toBe(200);
      // The code and nothing else: who is being attributed is whoever is signed in.
      expect(claim.request().postDataJSON()).toEqual({ code });
      // And the answer tells the customer nothing about the affiliate.
      expect(Object.keys((await claim.json()).data).sort()).toEqual(['attributed', 'expiresAt']);

      // Claimed, so it is forgotten — and not asked again, however they move about.
      await expect
        .poll(() => buyerPage.evaluate((key) => window.sessionStorage.getItem(key), PENDING_REFERRAL))
        .toBeNull();
      await buyerPage.goto('/products');
      await settled(buyerPage);
      await buyerPage.reload();
      await settled(buyerPage);
      expect(attributions, 'the referral was claimed more than once').toHaveLength(1);
      expect(buyerPage.url()).not.toContain('ref=');

      // One referral, this affiliate's, for this customer — who is a six-character reference to them.
      const referred = await referralsOf(request, affiliateToken);
      expect(referred).toHaveLength(1);
      expect(referred[0]).toMatchObject({ code, status: 'ACTIVE', converted: false, customerRef: customerId.slice(-6) });

      /* -------------------------------------------------------------------- *
       * THE CUSTOMER — buys something, through the cart and the checkout
       * -------------------------------------------------------------------- */
      await buyerPage.goto(`/products/${product.id}`);
      await settled(buyerPage);
      await buyerPage.getByRole('button', { name: /^add to cart$/i }).click();
      await expect(buyerPage.getByText(/added to your cart/i)).toBeVisible();
      await buyerPage.goto('/checkout');
      await settled(buyerPage);

      const [created] = await Promise.all([
        buyerPage.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/orders' && r.request().method() === 'POST'),
        buyerPage.getByRole('button', { name: /^place order$/i }).click(),
      ]);
      expect(created.status(), await created.text()).toBe(201);
      // The order says nothing about a referral: no affiliate, no code, no rate, no commission.
      expect(created.request().postData() ?? '').not.toMatch(/affiliate|referral|commission|"ref"|rate/i);
      expect(created.request().postData() ?? '').not.toContain(code);
      const order = (await created.json()).data.order;
      await expect(buyerPage).toHaveURL(new RegExp(`/orders/${order.id}/pay$`));
      await expect(buyerPage.getByRole('heading', { level: 1, name: /^payment$/i })).toBeVisible();

      // Nothing is earned on an order nobody has paid for.
      expect(await commissionsOf(request, adminToken, affiliateId)).toHaveLength(0);

      await buyerPage.getByRole('radio', { name: /upi/i }).check();
      const [attempt] = await Promise.all([
        buyerPage.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/customer/payments' && r.request().method() === 'POST'),
        buyerPage.getByRole('button', { name: /^continue$/i }).click(),
      ]);
      expect(attempt.status(), 'the payment attempt was refused').toBeLessThan(400);
      expect(attempt.request().postData() ?? '').not.toMatch(/affiliate|referral|commission/i);
      await expect(buyerPage.getByText(/waiting for your payment to be confirmed/i)).toBeVisible({ timeout: 15_000 });
      await settleAtGateway(request, adminToken, (await attempt.json()).data.payment.paymentId);
      await expect(buyerPage.getByText(/payment received/i)).toBeVisible({ timeout: 20_000 });

      /* -------------------------------------------------------------------- *
       * THE COMMISSION — created because the order was paid
       * -------------------------------------------------------------------- */
      await expect
        .poll(async () => (await commissionsOf(request, adminToken, affiliateId)).length, {
          message: 'paying the referred order created no commission',
        })
        .toBe(1);
      const [pending] = await commissionsOf(request, adminToken, affiliateId);
      const paidOrder = (await (await request.get(`${API}/customer/orders/${order.id}`, bearer(buyerToken))).json()).data.order;
      expect(paidOrder.paymentStatus).toBe('VERIFIED');
      expect(pending).toMatchObject({
        status: 'PENDING',
        affiliateId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        referralId: referred[0].id,
        channel: 'B2C',
        reversedAmount: 0,
        // On the goods, not on tax or delivery.
        basisAmount: paidOrder.totals.subtotal,
      });
      expect(pending.amount).toBeGreaterThan(0);
      expect(pending.netAmount).toBe(pending.amount);
      // The rate applied to the goods value, to the paisa.
      expect(Math.abs(pending.amount - (pending.basisAmount * pending.rateBasisPoints) / 10_000)).toBeLessThan(1);
      const amount = pending.amount;
      const ids = { customerId, orderId: order.id };
      console.log(
        `[61] commission after payment: status ${pending.status}, goods value ${pending.basisAmount}, ` +
          `rate ${pending.rateBasisPoints}bp, amount ${amount}`,
      );

      // THE AFFILIATE sees it — awaiting delivery — and not who bought.
      await page.goto('/affiliate');
      await settled(page);
      await expect(earning(page, 'Awaiting delivery')).toHaveText(formatMoney(amount));
      await expect(earning(page, 'Approved')).toHaveText(formatMoney(0));
      await expect(earning(page, 'Cleared')).toHaveText(formatMoney(0));
      const recent = main(page).getByRole('link', { name: new RegExp(order.orderNumber) });
      await expect(recent).toHaveCount(1);
      await expect(recent).toContainText(formatMoney(amount));
      await expect(recent).toContainText('Awaiting delivery');
      await expect(main(page).getByText(`Customer …${customerId.slice(-6)}`)).toBeVisible();
      await expect(main(page).getByText('Converted', { exact: true })).toBeVisible();
      await expect(main(page).getByText(/2 visits · 1 referred · 1 converted/)).toBeVisible();
      await expectNoBuyerOn(page, ids, 'the affiliate dashboard');

      await main(page).getByRole('link', { name: 'All commissions' }).click();
      await expect(page).toHaveURL(/\/affiliate\/commissions$/);
      await settled(page);
      const row = main(page).getByRole('row').filter({ hasText: order.orderNumber });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText('Awaiting delivery');
      await expect(row).toContainText(formatMoney(pending.basisAmount));
      await expect(row).toContainText(formatRateBasisPoints(pending.rateBasisPoints));
      await expect(row).toContainText(formatMoney(amount));
      await expect(main(page).getByRole('row')).toHaveCount(2); // the heading row, and this one
      await expectNoBuyerOn(page, ids, 'the commissions list');

      await row.getByRole('link', { name: 'Open' }).click();
      await expect(page).toHaveURL(new RegExp(`/affiliate/commissions/${pending.id}$`));
      await settled(page);
      await expect(main(page).getByRole('heading', { level: 1, name: order.orderNumber })).toBeVisible();
      await expect(main(page).locator('header')).toContainText('Awaiting delivery');
      await expect(main(page).getByText('The order is paid for. This is confirmed once the goods are delivered.')).toBeVisible();
      const youEarn = main(page).getByText('You earn', { exact: true }).locator('..');
      await expect(youEarn).toContainText(formatMoney(amount));
      await expect(main(page).getByRole('listitem')).toHaveCount(1);
      await expectNoBuyerOn(page, ids, 'the commission page');

      /* -------------------------------------------------------------------- *
       * THE ORDER IS DELIVERED — and the commission is approved because of it
       * -------------------------------------------------------------------- */
      await fulfil(request, vendorToken, order.id);
      await expect
        .poll(async () => (await commissionsOf(request, adminToken, affiliateId))[0]?.status, {
          message: 'delivering the order did not approve its commission',
        })
        .toBe('APPROVED');

      await page.reload();
      await settled(page);
      await expect(main(page).locator('header')).toContainText('Approved');
      await expect(main(page).locator('header')).not.toContainText('Awaiting delivery');
      await expect(main(page).getByText('The goods were delivered. It clears once the return window closes.')).toBeVisible();
      await expect(main(page).getByText('You earn', { exact: true }).locator('..')).toContainText(formatMoney(amount));
      // Its history now has both steps, in order.
      const history = main(page).getByRole('listitem');
      await expect(history).toHaveCount(2);
      await expect(history.nth(0)).toContainText('Awaiting delivery');
      await expect(history.nth(1)).toContainText('Approved');
      await expectNoBuyerOn(page, ids, 'the approved commission page');

      await page.goto('/affiliate');
      await settled(page);
      await expect(earning(page, 'Approved')).toHaveText(formatMoney(amount));
      await expect(earning(page, 'Awaiting delivery')).toHaveText(formatMoney(0));
      // Approved is not cleared, and not paid: that waits for the hold, which nothing here ends.
      await expect(earning(page, 'Cleared')).toHaveText(formatMoney(0));
      await expect(earning(page, 'Paid')).toHaveText(formatMoney(0));
      await expect(main(page).getByRole('link', { name: new RegExp(order.orderNumber) })).toContainText('Approved');
      await expectNoBuyerOn(page, ids, 'the affiliate dashboard after delivery');

      /* -------------------------------------------------------------------- *
       * THE SERVER — read back
       * -------------------------------------------------------------------- */
      const profile = await adminAffiliate(request, adminToken, affiliateId);
      expect(profile).toMatchObject({ status: 'ACTIVE', isActive: true, userId: affiliateUserId, referralCode: code });
      expect(profile.stats).toMatchObject({ referrals: 1, conversions: 1, pendingAmount: 0, approvedAmount: amount, payableAmount: 0, paidAmount: 0 });

      // One commission: this affiliate's, on this order, from this referral, for the same amount.
      const commissions = await commissionsOf(request, adminToken, affiliateId);
      expect(commissions).toHaveLength(1);
      expect(commissions[0]).toMatchObject({
        id: pending.id,
        status: 'APPROVED',
        affiliateId,
        orderId: order.id,
        referralId: referred[0].id,
        amount,
        netAmount: amount,
        reversedAmount: 0,
        basisAmount: pending.basisAmount,
        rateBasisPoints: pending.rateBasisPoints,
        payoutId: null,
      });
      expect(commissions[0].timeline.map((event) => event.status)).toEqual(['PENDING', 'APPROVED']);

      // One referral: the same one, now converted, for the customer who bought.
      const referrals = await referralsOf(request, affiliateToken);
      expect(referrals).toHaveLength(1);
      expect(referrals[0]).toMatchObject({ id: referred[0].id, code, status: 'CONVERTED', converted: true, customerRef: customerId.slice(-6) });
      const delivered = (await (await request.get(`${API}/customer/orders/${order.id}`, bearer(buyerToken))).json()).data.order;
      expect(delivered.status).toBe('DELIVERED');
      expect(attributions).toHaveLength(1);

      // What the server answers the affiliate with carries no trace of the buyer either.
      for (const path of ['/affiliate/dashboard', '/affiliate/commissions', `/affiliate/commissions/${pending.id}`, '/affiliate/referrals', '/affiliate/me']) {
        const answer = await request.get(`${API}${path}`, bearer(affiliateToken));
        expect(answer.status(), path).toBe(200);
        const body = (await answer.text()).toLowerCase();
        for (const secret of [customerId, order.id, BUYER.email, BUYER.firstName, BUYER.lastName]) {
          expect(body, `${path} tells the affiliate ${secret}`).not.toContain(secret.toLowerCase());
        }
      }

      /* -------------------------------------------------------------------- *
       * WHO ELSE CAN SEE IT — nobody
       * -------------------------------------------------------------------- */
      // A second affiliate: it is not theirs, so it is not found, and not in their list.
      const stranger = await request.get(`${API}/affiliate/commissions/${pending.id}`, bearer(otherAffiliateToken));
      expect(stranger.status(), 'another affiliate read this commission').toBe(404);
      const strangerList = await request.get(`${API}/affiliate/commissions?limit=50`, bearer(otherAffiliateToken));
      expect(((await strangerList.json()).data ?? []).map((entry) => entry.id)).not.toContain(pending.id);

      // A customer — the one who bought, or any other — has no commissions to read at all.
      // A seller's role does carry "read my own commissions", so they are let as far as the
      // lookup and told what a second affiliate is told: there is no such commission of theirs.
      for (const [who, token, refusal] of [
        ['the referred customer', buyerToken, 403],
        ['another customer', otherCustomerToken, 403],
        ['a seller', vendorToken, 404],
      ]) {
        const one = await request.get(`${API}/affiliate/commissions/${pending.id}`, bearer(token));
        expect(one.status(), `${who} read an affiliate’s commission`).toBe(refusal);
        expect(await one.text()).not.toContain(order.orderNumber);
        const theirs = await request.get(`${API}/admin/affiliates/${affiliateId}/commissions`, bearer(token));
        expect(theirs.status(), `${who} read the administrator’s commission list`).toBe(403);
      }
      // The affiliate has no way into the administrator's view of themselves.
      expect((await request.get(`${API}/admin/affiliates/${affiliateId}`, bearer(affiliateToken))).status()).toBe(403);
      expect((await request.get(`${API}/admin/affiliates/${affiliateId}/commissions`, bearer(affiliateToken))).status()).toBe(403);

      // And in the page: the customer who bought is not shown the affiliate desk, nor the commission.
      await buyerPage.goto('/admin/affiliates');
      await settled(buyerPage);
      await expect(main(buyerPage).getByRole('heading', { level: 1, name: 'Affiliates', exact: true })).toHaveCount(0);
      await expect(buyerPage.getByRole('button', { name: 'Activate', exact: true })).toHaveCount(0);
      await expect(buyerPage.locator('body')).toContainText(/access denied|forbidden|not have permission/i);
      await buyerPage.goto(`/affiliate/commissions/${pending.id}`);
      await settled(buyerPage);
      await expect(buyerPage.locator('body')).not.toContainText(formatMoney(amount));
      await expect(buyerPage.getByRole('heading', { level: 1, name: order.orderNumber })).toHaveCount(0);

      expect(buyerErrors).toEqual([]);
    } finally {
      await buyerContext.close();
    }

    // Everything the affiliate's own browser did so far was clean.
    page.expectClean();

    /* ---------------------------------------------------------------------- *
     * THE AFFILIATE FOLLOWS THEIR OWN LINK — and earns nothing by it
     * ---------------------------------------------------------------------- */
    const before = {
      referrals: await referralsOf(request, affiliateToken),
      commissions: await commissionsOf(request, adminToken, affiliateId),
      clicks: (await adminAffiliate(request, adminToken, affiliateId)).clickCount,
    };
    const refused = page.waitForResponse((r) => isAttribution(r.request()));
    await page.goto(link);
    const refusal = await refused;
    expect(refusal.status(), 'an affiliate attributed themselves to their own link').toBe(400);
    expect((await refusal.json()).message).toMatch(/your own referral link/i);
    await expect(page).toHaveURL(`${webOrigin}/`);
    // Refused, so it is dropped rather than tried again on every page.
    await expect.poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), PENDING_REFERRAL)).toBeNull();

    const after = {
      referrals: await referralsOf(request, affiliateToken),
      commissions: await commissionsOf(request, adminToken, affiliateId),
    };
    expect(after.referrals.map((entry) => entry.id)).toEqual(before.referrals.map((entry) => entry.id));
    expect(after.commissions).toHaveLength(1);
    expect(after.commissions[0]).toMatchObject({ id: before.commissions[0].id, status: 'APPROVED', amount: before.commissions[0].amount });
    console.log(
      `[61] final: affiliate ACTIVE; referrals ${after.referrals.length} (${after.referrals[0].status}); ` +
        `commissions ${after.commissions.length} (${after.commissions[0].status}, amount ${after.commissions[0].amount}); self-referral refused 400`,
    );
  });
});
