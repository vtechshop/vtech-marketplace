import { test, expect, ACCOUNTS, settled } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  ONE ACCOUNT, ONE ACCOUNT TYPE
 * ==========================================================================
 *
 * Every account shows ONE account type: shopping is something every account
 * does, not a badge, so a seller is "Vendor" and never "Customer, Vendor".
 * Precedence, highest first: Admin, Vendor, Affiliate, Business buyer,
 * Customer.
 *
 * The Users console shows each account's type, lists only the accounts that
 * hold both Vendor and Affiliate when "Needs review" is on, and settles one
 * through Resolve: a choice, a reason of 5–500 characters, and the server's
 * refusal in its own words. The role editor will not tick Vendor and Affiliate
 * together.
 *
 * No seeded account holds both roles (the server refuses to make one), so the
 * Resolve dialog is driven against a stand-in list row and a stand-in refusal;
 * nothing is written to the database.
 */

const main = (page) => page.locator('#main-content');
const glance = (page) => page.getByRole('list', { name: 'Account at a glance' });
const OTHER_TYPES = ['Customer', 'Business buyer', 'Vendor', 'Affiliate', 'Admin'];

async function profileShowsOnly(page, label) {
  await page.goto('/account/profile');
  await settled(page);

  await expect(main(page).getByTestId('account-type')).toHaveText(label);
  await expect(main(page).getByTestId('account-type-summary')).toHaveText(label);
  await expect(main(page).getByText('Account type', { exact: true })).toBeVisible();
  await expect(main(page).getByText('Roles', { exact: true })).toHaveCount(0);
  for (const other of OTHER_TYPES.filter((type) => type !== label)) {
    await expect(glance(page).getByText(other, { exact: true })).toHaveCount(0);
  }
  // The navigation bar names the same one type, and only that.
  const everywhere = await page.getByTestId('account-type').allTextContents();
  expect(everywhere.length).toBeGreaterThanOrEqual(2);
  expect(new Set(everywhere.map((text) => text.trim()))).toEqual(new Set([label]));
}

test.describe('the account type on Profile', () => {
  test('a customer is "Customer"', async ({ page, signIn }) => {
    await signIn('customer');
    await profileShowsOnly(page, 'Customer');
    page.expectClean();
  });

  test('a seller is "Vendor" — one badge, no "Customer"', async ({ page, signIn }) => {
    await signIn('vendor');
    await profileShowsOnly(page, 'Vendor');
    page.expectClean();
  });

  test('an affiliate is "Affiliate"', async ({ page, signIn }) => {
    await signIn('affiliate');
    await profileShowsOnly(page, 'Affiliate');
    page.expectClean();
  });

  test('a business buyer is "Business buyer"', async ({ page, signIn }) => {
    await signIn('b2bBuyer');
    await profileShowsOnly(page, 'Business buyer');
    page.expectClean();
  });

  test('an administrator is "Admin"', async ({ page, signIn }) => {
    await signIn('admin');
    await profileShowsOnly(page, 'Admin');
    page.expectClean();
  });
});

/* ========================================================================== *
 * The Users console
 * ========================================================================== */

// A row's id is the account's id; the dialogs' ids have more dashes, so they never match.
const rowFor = (page, email) => main(page).getByTestId(/^admin-user-[a-z0-9]+$/i).filter({ hasText: email });

async function find(page, email) {
  await main(page).getByLabel('Search', { exact: true }).fill(email);
  await expect(rowFor(page, email)).toHaveCount(1);
  return rowFor(page, email);
}

test.describe('the Users console', () => {
  test('each row shows its one account type', async ({ page, signIn }) => {
    await signIn('admin');
    await page.goto('/admin/users');
    await settled(page);

    for (const [account, label] of [
      ['customer', 'Customer'],
      ['vendor', 'Vendor'],
      ['affiliate', 'Affiliate'],
      ['b2bBuyer', 'Business buyer'],
    ]) {
      const row = await find(page, ACCOUNTS[account]);
      await expect(row.getByTestId('account-type')).toHaveText(label);
      await expect(row.getByTestId('role-conflict')).toHaveCount(0);
      await expect(row.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
    }
    page.expectClean();
  });

  test('"Needs review" asks the server for conflicting accounts only', async ({ page, signIn }) => {
    await signIn('admin');
    await page.goto('/admin/users');
    await settled(page);

    const toggle = main(page).getByTestId('admin-users-needs-review');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    const asked = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname.endsWith('/api/v1/admin/users') &&
        new URL(request.url()).searchParams.get('roleConflict') === 'true',
    );
    await toggle.click();
    await asked;
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(main(page).getByText('Showing only accounts that hold both Vendor and Affiliate.')).toBeVisible();
    await settled(page);
    page.expectClean();
  });

  test('the role editor will not tick Vendor and Affiliate together', async ({ page, signIn }) => {
    await signIn('admin');
    await page.goto('/admin/users');
    await settled(page);

    const row = await find(page, ACCOUNTS.vendor);
    await row.getByRole('button', { name: 'Roles' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('VENDOR', { exact: true })).toBeChecked();
    await expect(dialog.getByLabel('AFFILIATE', { exact: true })).toBeDisabled();
    await expect(dialog.getByText("Vendor and Affiliate can't be on the same account")).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    page.expectClean();
  });

  test('Resolve: explains, needs a choice and a 5–500 character reason, and shows the server refusal', async ({ page, signIn }) => {
    const legacy = {
      id: 'e2eLegacyConflict',
      firstName: 'Legacy',
      lastName: 'Both',
      fullName: 'Legacy Both',
      email: 'legacy.both@example.test',
      phone: null,
      roles: ['CUSTOMER', 'AFFILIATE', 'VENDOR'],
      accountType: 'VENDOR',
      roleConflict: true,
      status: 'ACTIVE',
      emailVerified: true,
      lastLoginAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const REFUSAL = 'This seller still has open orders. Finish or cancel them before keeping Affiliate.';

    // A stand-in list holding one older account with both roles…
    await page.route(
      (url) => url.pathname.endsWith('/api/v1/admin/users'),
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            message: 'ok',
            data: [legacy],
            meta: { pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
          }),
        }),
    );
    // …and the server's refusal to keep Affiliate while the seller has open orders.
    const writes = [];
    await page.route(`**/api/v1/admin/users/${legacy.id}/account-type`, (route) => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, message: REFUSAL }),
      });
    });

    await signIn('admin');
    await page.goto('/admin/users');
    await settled(page);

    const row = rowFor(page, legacy.email);
    await expect(row.getByTestId('account-type')).toHaveText('Vendor');
    await expect(row.getByTestId('role-conflict')).toHaveText('Needs review: Vendor + Affiliate');
    await row.getByRole('button', { name: 'Resolve' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Resolve account type for Legacy Both');
    await expect(dialog).toContainText('Keeping Vendor closes the affiliate profile and removes the Affiliate role');
    await expect(dialog).toContainText('keeping Affiliate suspends the seller profile and removes the Vendor role');
    await expect(dialog).toContainText('Earnings and records are kept — nothing is deleted.');

    const confirm = dialog.getByRole('button', { name: 'Confirm' });
    await expect(confirm).toBeDisabled();

    await dialog.getByRole('radio', { name: /Keep as Affiliate/ }).check();
    await expect(confirm).toBeDisabled();

    const reason = dialog.getByLabel(/^Reason/);
    await reason.fill('abc');
    await expect(dialog.getByText('Give a reason of at least 5 characters.')).toBeVisible();
    await expect(confirm).toBeDisabled();

    await reason.fill('Owner asked to stay an affiliate only.');
    await expect(confirm).toBeEnabled();
    await confirm.click();

    await expect(dialog.getByTestId('admin-user-resolve-error')).toHaveText(REFUSAL);
    await expect(dialog).toBeVisible();
    expect(writes).toEqual([{ keep: 'AFFILIATE', reason: 'Owner asked to stay an affiliate only.' }]);
    // The 409 is the stand-in's, and expected: the page is not asserted clean.
  });
});
