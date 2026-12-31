import { test, expect, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  WHICH WORKSPACES AN ACCOUNT IS OFFERED — the owner's rules, in the browser
 * ==========================================================================
 *
 *   Vendor      shopping + Sell + Earnings. NEVER Affiliate, also not with an
 *               old affiliate application (pending, rejected, closed).
 *   Affiliate   shopping + Affiliate. NEVER Sell or seller Earnings.
 *   Customer    shopping only: no Sell, no Affiliate, no Earnings. An affiliate
 *               applicant follows their application from a status row on the
 *               Profile page, not from the menu.
 *   B2B buyer   Procurement only.
 *   Legacy Vendor + Affiliate   Vendor navigation only; /affiliate shows the
 *               administrator-review notice and no affiliate data.
 *
 * The menu is ONE component at every width, decided by `workspaceAccess`
 * (lib/accountType.js) — the rule the app uses too. Typing the address of the
 * other account type's pages shows the server's refusal in their place
 * (routes/WorkspaceGuard.jsx).
 *
 * The seeded accounts are real. What no seed holds — an old affiliate record on
 * a vendor, an applicant, a legacy account with both roles (the server refuses
 * to make one) — is a stand-in answer to `/affiliate/me` or to the session's
 * user. Nothing is written to the database.
 */

const SELLER_CANNOT_AFFILIATE = "This is a seller account. A seller account can't also become an affiliate.";
const AFFILIATE_CANNOT_SELL = "This is an affiliate account. An affiliate account can't also register as a seller.";
const ROLE_CONFLICT =
  'This account is both a seller and an affiliate. An administrator will review it and keep one. Your affiliate commission history and any unpaid earnings are kept.';

const ITEMS = ['Dashboard', 'Procurement', 'Sell', 'Affiliate', 'Earnings', 'Platform Fee', 'Console'];

/** `GET /affiliate/me` answers with this record (or "not registered" for null). */
async function affiliateRecord(page, status) {
  await page.route('**/api/v1/affiliate/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        message: 'ok',
        data: status
          ? {
              isRegistered: true,
              affiliate: {
                id: 'e2eAffiliateRecord',
                displayName: 'Stand-in',
                referralCode: status === 'ACTIVE' ? 'E2ESTAND' : null,
                referralUrl: null,
                status,
                clickCount: 0,
                codeLocked: false,
                stats: { referrals: 0, conversions: 0, pendingAmount: 0, approvedAmount: 0, payableAmount: 0, paidAmount: 0, reversedAmount: 0 },
              },
            }
          : { isRegistered: false, affiliate: null },
      }),
    }),
  );
}

/** Every answer that carries the signed-in user carries it with `patch` applied. */
async function patchSessionUser(page, patch) {
  const handler = async (route) => {
    const response = await route.fetch();
    let body;
    try {
      body = await response.json();
    } catch {
      return route.fulfill({ response });
    }
    const user = body?.data?.user ?? body?.data;
    if (user && Array.isArray(user.roles)) Object.assign(user, patch(user));
    return route.fulfill({ response, json: body });
  };
  for (const path of ['auth/login', 'auth/refresh', 'users/me', 'auth/me']) {
    await page.route(`**/api/v1/${path}`, handler);
  }
}

async function openMenu(page) {
  const button = page.locator('header').getByRole('button', { name: /^workspaces/i });
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  return page.getByRole('navigation', { name: 'Workspaces' });
}

/** The menu offers exactly `expected`, and none of the other items. */
async function menuOffersExactly(page, expected) {
  await page.goto('/dashboard');
  await settled(page);
  const menu = await openMenu(page);
  for (const name of expected) {
    await expect(menu.getByRole('link', { name: new RegExp(`^${name}`) }), `${name} should be offered`).toBeVisible();
  }
  for (const name of ITEMS.filter((item) => !expected.includes(item))) {
    await expect(menu.getByRole('link', { name: new RegExp(`^${name}`) }), `${name} must not be offered`).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
}

const guard = (page) => page.getByTestId('workspace-guard');

/* ========================================================================== *
 * The Workspaces menu, per account type
 * ========================================================================== */

test.describe('the Workspaces menu', () => {
  test('a Vendor: Dashboard, Sell, Earnings — never Affiliate', async ({ page, signIn }) => {
    await signIn('vendor');
    await menuOffersExactly(page, ['Dashboard', 'Sell', 'Earnings', 'Platform Fee']);
    page.expectClean();
  });

  for (const status of ['PENDING', 'REJECTED', 'CLOSED']) {
    test(`a Vendor with an old ${status} affiliate application is still never offered Affiliate`, async ({ page, signIn }) => {
      await affiliateRecord(page, status);
      await signIn('vendor');
      await menuOffersExactly(page, ['Dashboard', 'Sell', 'Earnings', 'Platform Fee']);
      // Nor is a status row offered on Profile: the account is a seller account.
      await page.goto('/account/profile');
      await settled(page);
      await expect(page.getByTestId('affiliate-application-status')).toHaveCount(0);
      page.expectClean();
    });
  }

  test('an Affiliate: Dashboard, Affiliate — never Sell or Earnings', async ({ page, signIn }) => {
    await signIn('affiliate');
    await menuOffersExactly(page, ['Dashboard', 'Affiliate']);
    page.expectClean();
  });

  test('a Customer: Dashboard only — no Sell, Affiliate, Earnings or Procurement', async ({ page, signIn }) => {
    await signIn('customer');
    await menuOffersExactly(page, ['Dashboard']);
    await page.goto('/account/profile');
    await settled(page);
    await expect(page.getByTestId('affiliate-application-status')).toHaveCount(0);
    page.expectClean();
  });

  test('an affiliate applicant: no Affiliate in the menu, a status row on Profile', async ({ page, signIn }) => {
    await affiliateRecord(page, 'PENDING');
    await signIn('customer');
    await menuOffersExactly(page, ['Dashboard']);

    await page.goto('/account/profile');
    await settled(page);
    const row = page.locator('#main-content').locator('div', { has: page.getByText('Affiliate application', { exact: true }) }).last();
    await expect(row).toBeVisible();
    const status = page.getByTestId('affiliate-application-status');
    await expect(status).toHaveText('Awaiting approval');

    // It leads to the application's own status page, which opens.
    await status.click();
    await expect(page).toHaveURL(/\/affiliate$/);
    await settled(page);
    await expect(guard(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Affiliate', exact: true })).toBeVisible();
    page.expectClean();
  });

  test('a Business buyer: Dashboard and Procurement only', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await menuOffersExactly(page, ['Dashboard', 'Procurement']);
    page.expectClean();
  });

  test('a legacy Vendor + Affiliate account: Vendor navigation only', async ({ page, signIn }) => {
    await affiliateRecord(page, 'ACTIVE');
    await patchSessionUser(page, (user) => ({
      roles: [...new Set([...user.roles, 'AFFILIATE'])],
      accountType: 'VENDOR',
      roleConflict: true,
    }));
    await signIn('vendor');
    await menuOffersExactly(page, ['Dashboard', 'Sell', 'Earnings', 'Platform Fee']);
    page.expectClean();
  });

  test('the phone-width layout is the same menu: a Vendor is offered no Affiliate there either', async ({ page, signIn }) => {
    await affiliateRecord(page, 'CLOSED');
    await signIn('vendor');
    await page.setViewportSize({ width: 390, height: 800 });
    await menuOffersExactly(page, ['Dashboard', 'Sell', 'Earnings', 'Platform Fee']);
    page.expectClean();
  });
});

/* ========================================================================== *
 * The address bar
 * ========================================================================== */

test.describe('typing the other account type’s address', () => {
  test('a Vendor on /affiliate pages sees the refusal and no affiliate data', async ({ page, signIn }) => {
    await signIn('vendor');
    const asked = [];
    page.on('request', (request) => {
      if (/\/api\/v1\/affiliate\/(dashboard|commissions|payouts|referrals)/.test(request.url())) asked.push(request.url());
    });

    for (const path of ['/affiliate', '/affiliate/commissions', '/affiliate/payouts']) {
      await page.goto(path);
      await settled(page);
      await expect(guard(page), path).toHaveText(SELLER_CANNOT_AFFILIATE);
      await expect(page.getByRole('heading', { level: 1, name: 'Affiliate', exact: true })).toHaveCount(0);
    }
    expect(asked, 'affiliate data was asked for behind the refusal').toEqual([]);
    page.expectClean();
  });

  test('an Affiliate on /vendor pages sees the refusal and no seller form', async ({ page, signIn }) => {
    await signIn('affiliate');
    for (const path of ['/vendor', '/vendor/dashboard', '/vendor/settlements']) {
      await page.goto(path);
      await settled(page);
      await expect(guard(page), path).toHaveText(AFFILIATE_CANNOT_SELL);
      await expect(page.getByLabel(/business name/i)).toHaveCount(0);
      await expect(page).not.toHaveURL(/\/forbidden/);
    }
    page.expectClean();
  });

  test('an applicant awaiting approval on /vendor sees the refusal', async ({ page, signIn }) => {
    await affiliateRecord(page, 'PENDING');
    await signIn('customer');
    await page.goto('/vendor');
    await settled(page);
    await expect(guard(page)).toHaveText(AFFILIATE_CANNOT_SELL);
    await expect(page.getByLabel(/business name/i)).toHaveCount(0);
    page.expectClean();
  });

  test('a Customer with no affiliate record can still open the seller application at /vendor', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/vendor');
    await settled(page);
    await expect(guard(page)).toHaveCount(0);
    await expect(page.getByLabel(/business name/i)).toBeVisible();
    page.expectClean();
  });

  test('a Customer with no affiliate record on /affiliate sees the existing "No affiliate account"', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/affiliate');
    await settled(page);
    await expect(guard(page)).toHaveCount(0);
    await expect(page.getByText(/no affiliate account/i).first()).toBeVisible();
    page.expectClean();
  });

  test('a legacy Vendor + Affiliate account on /affiliate pages sees the review notice, and no affiliate data or actions', async ({
    page,
    signIn,
  }) => {
    await affiliateRecord(page, 'ACTIVE');
    await patchSessionUser(page, (user) => ({
      roles: [...new Set([...user.roles, 'AFFILIATE'])],
      accountType: 'VENDOR',
      roleConflict: true,
    }));
    await signIn('vendor');
    const asked = [];
    page.on('request', (request) => {
      if (/\/api\/v1\/affiliate\/(dashboard|commissions|payouts|referrals)/.test(request.url())) asked.push(request.url());
    });

    for (const path of ['/affiliate', '/affiliate/commissions', '/affiliate/payouts']) {
      await page.goto(path);
      await settled(page);
      await expect(guard(page), path).toHaveText(ROLE_CONFLICT);
      await expect(page.getByRole('heading', { level: 1, name: 'Affiliate', exact: true })).toHaveCount(0);
      await expect(page.getByRole('link', { name: /commissions|payouts/i })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /request payout|copy/i })).toHaveCount(0);
    }
    expect(asked, 'affiliate data was asked for behind the notice').toEqual([]);

    // Their seller workspace is untouched.
    await page.goto('/vendor/dashboard');
    await settled(page);
    await expect(guard(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/vendor\/dashboard/);
    page.expectClean();
  });
});
