import { test, expect, settled, API_URL, ACCOUNTS, PASSWORD } from '../fixtures.mjs';

/**
 * Bidding in the monthly sponsored-space auctions, through the vendor screen.
 *
 * The auction rules themselves — reserve, increment, window, concurrency, who
 * may see whom — are proved at the API in `spaceAuctions.api.test.js`. What
 * only a browser can show is that a vendor can actually USE them: find an open
 * month, bid in rupees, see the server's answer, and see where they stand.
 *
 * The auction is made the way production makes one: an administrator defines
 * a space, and the housekeeping pass generates and opens its months.
 */

const RESERVE_PAISE = 50_000; // ₹500.00

async function adminToken(request) {
  const response = await request.post(`${API_URL}/api/v1/auth/login`, {
    data: { email: ACCOUNTS.admin, password: PASSWORD },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.accessToken;
}

/** A fresh HOME space with a reserve, and its auctions generated and opened. */
async function openAuctionFor(request) {
  const token = await adminToken(request);
  const headers = { Authorization: `Bearer ${token}` };
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const name = `E2E banner ${suffix}`;

  const created = await request.post(`${API_URL}/api/v1/admin/sponsored-spaces`, {
    headers,
    data: { key: `E2E_BANNER_${suffix}`, name, placement: 'HOME', reservePrice: RESERVE_PAISE },
  });
  expect(created.status(), await created.text()).toBe(201);

  const sweep = await request.post(`${API_URL}/api/v1/admin/ad-auctions/housekeeping`, { headers });
  expect(sweep.ok(), await sweep.text()).toBe(true);

  return name;
}

/** The first (earliest month) row for this space on the vendor screen. */
function rowFor(page, name) {
  return page.locator('main li').filter({ has: page.getByRole('heading', { name }) }).first();
}

test.describe('vendor bidding in the monthly auctions', () => {
  test('a vendor finds an open month, bids, and sees where they stand', async ({ page, signIn, request }) => {
    const name = await openAuctionFor(request);

    await signIn('vendor');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    await expect(page.getByRole('heading', { level: 1, name: 'Placement auctions' })).toBeVisible();
    const row = rowFor(page, name);
    await expect(row).toBeVisible();
    await expect(row).toContainText('Open for bidding');
    await expect(row).toContainText('₹500.00'); // the reserve
    await expect(row).toContainText('No bids yet');

    // A malformed amount is stopped on the page, and nothing is sent.
    await row.getByLabel('Your bid (₹)').fill('five hundred');
    await row.getByRole('button', { name: 'Place bid' }).click();
    await expect(row.getByRole('alert')).toContainText(/enter an amount in rupees/i);

    // A valid bid above the reserve is accepted.
    await row.getByLabel('Your bid (₹)').fill('600');
    const [placed] = await Promise.all([
      page.waitForResponse(
        (r) => /\/api\/v1\/vendor\/ad-auctions\/[0-9a-f]{24}\/bids$/.test(new URL(r.url()).pathname) &&
          r.request().method() === 'POST',
      ),
      row.getByRole('button', { name: 'Place bid' }).click(),
    ]);
    expect(placed.status()).toBe(201);
    expect(placed.request().postDataJSON()).toEqual({ amount: 60_000 }); // integer paise

    await expect(row.getByRole('status')).toContainText('Bid of ₹600.00 placed.');
    await expect(row).toContainText('You are the highest bidder');
    await expect(row).toContainText('₹600.00');

    const mine = page.getByRole('heading', { name: 'Your bids' }).locator('xpath=ancestor::div[contains(@class,"rounded-card")][1]');
    await expect(mine).toContainText('₹600.00');
    await expect(mine).toContainText('Leading');

    page.expectClean();
  });

  test("a bid the server refuses is shown with the server's reason", async ({ page, signIn, request }) => {
    const name = await openAuctionFor(request);

    await signIn('vendor');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    const row = rowFor(page, name);
    await row.getByLabel('Your bid (₹)').fill('100'); // below the ₹500 reserve
    const [refused] = await Promise.all([
      page.waitForResponse((r) => /\/bids$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST'),
      row.getByRole('button', { name: 'Place bid' }).click(),
    ]);
    expect(refused.status()).toBeGreaterThanOrEqual(400);
    expect(refused.status()).toBeLessThan(500);

    const body = await refused.json();
    await expect(row.getByRole('alert')).toContainText(body.message);
    await expect(row).toContainText('No bids yet');

    // The refusal is the expected answer here, so only the console is held clean.
    expect(page.consoleErrors, page.consoleErrors.join('\n')).toEqual([]);
  });

  test('an account without the sponsorship permission is not shown the auctions', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    await expect(page.getByRole('heading', { name: 'Placement auctions' })).toHaveCount(0);
    await expect(page).not.toHaveURL(/\/vendor\/ad-auctions$/);
  });
});
