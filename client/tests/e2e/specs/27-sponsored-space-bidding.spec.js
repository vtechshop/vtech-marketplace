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

/** Like `openAuctionFor`, but also answers the earliest OPEN auction's id, for closing it. */
async function openAuctionWithId(request) {
  const token = await adminToken(request);
  const headers = { Authorization: `Bearer ${token}` };
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const name = `E2E duel ${suffix}`;

  const created = await request.post(`${API_URL}/api/v1/admin/sponsored-spaces`, {
    headers,
    data: { key: `E2E_DUEL_${suffix}`, name, placement: 'HOME', reservePrice: RESERVE_PAISE },
  });
  expect(created.status(), await created.text()).toBe(201);
  const spaceId = (await created.json()).data.space.id;

  await request.post(`${API_URL}/api/v1/admin/ad-auctions/housekeeping`, { headers });
  const listed = await request.get(`${API_URL}/api/v1/admin/ad-auctions?spaceId=${spaceId}&status=OPEN`, {
    headers,
  });
  const auctions = (await listed.json()).data.sort((a, b) => a.period.localeCompare(b.period));
  return { name, auctionId: auctions[0].id, headers };
}

async function signInAs(page, email) {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.locator('input[name="password"]').fill(PASSWORD);
  await page.locator('form').getByRole('button', { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}

/** Everything that could identify a seeded vendor, as it might appear on a page. */
const IDENTITY = {
  vendor: [/Audit Vendor A Industries/i, /Vikram/i, /audit\.vendor\.a@/i],
  vendorB: [/Audit Vendor B Traders/i, /Bhavna/i, /audit\.vendor\.b@/i],
};

async function expectNoIdentity(page, who) {
  const text = await page.locator('main').innerText();
  for (const marker of IDENTITY[who]) expect(text, `${who} identity shown`).not.toMatch(marker);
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
    await expect(row).toContainText("You're leading");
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

  test('two vendors bid; only amounts are shared; the server-chosen winner alone gets the placement', async ({
    page,
    signIn,
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const { name, auctionId, headers } = await openAuctionWithId(request);

    // Vendor A bids first.
    await signIn('vendor');
    await page.goto('/vendor/ad-auctions');
    await settled(page);
    const rowA = rowFor(page, name);
    await rowA.getByLabel('Your bid (₹)').fill('600');
    await rowA.getByRole('button', { name: 'Place bid' }).click();
    await expect(rowA).toContainText("You're leading");

    // Vendor B, in its own session, sees A's AMOUNT and nothing about A.
    const contextB = await browser.newContext();
    const pageB = await contextB.newPage();
    await signInAs(pageB, ACCOUNTS.vendorB);
    await pageB.goto('/vendor/ad-auctions');
    await settled(pageB);
    const rowB = rowFor(pageB, name);
    await expect(rowB).toContainText('₹600.00');
    await expect(rowB).toContainText('Open for bidding');
    await expectNoIdentity(pageB, 'vendor');

    // B outbids A through the page.
    await rowB.getByLabel('Your bid (₹)').fill('700');
    await rowB.getByRole('button', { name: 'Place bid' }).click();
    await expect(rowB).toContainText("You're leading");

    // A now sees it has been outbid — and the new amount, not who set it.
    await page.reload();
    await settled(page);
    await expect(rowFor(page, name)).toContainText("You've been outbid");
    await expect(rowFor(page, name)).toContainText('₹700.00');
    await expectNoIdentity(page, 'vendorB');

    // The auction closes and the SERVER awards it.
    expect((await request.post(`${API_URL}/api/v1/admin/ad-auctions/${auctionId}/close`, { headers })).ok()).toBe(true);
    expect((await request.post(`${API_URL}/api/v1/admin/ad-auctions/${auctionId}/award`, { headers })).ok()).toBe(true);

    // The winner sees the win, the amount, and the way to pay.
    await pageB.getByRole('tab', { name: 'Recent results' }).click();
    await settled(pageB);
    const wonRow = rowFor(pageB, name);
    await expect(wonRow).toContainText('You won this month');
    await expect(wonRow).toContainText('Winning bid ₹700.00');
    await expect(wonRow.getByRole('link', { name: 'Pay for this placement' })).toHaveAttribute(
      'href',
      '/vendor/ad-bookings',
    );
    await pageB.goto('/vendor/ad-bookings');
    await settled(pageB);
    await expect(pageB.locator('main')).toContainText(name);

    // The loser sees it lost, no pay link, and no booking of its own.
    await page.goto('/vendor/ad-auctions');
    await settled(page);
    await page.getByRole('tab', { name: 'Recent results' }).click();
    await settled(page);
    const lostRow = rowFor(page, name);
    await expect(lostRow).toContainText('You did not win');
    await expect(lostRow).toContainText('Auction closed — you did not win');
    await expect(lostRow.getByRole('link', { name: 'Pay for this placement' })).toHaveCount(0);
    await expect(lostRow.getByRole('button', { name: 'Place bid' })).toHaveCount(0);
    await expectNoIdentity(page, 'vendorB');
    await page.goto('/vendor/ad-bookings');
    await settled(page);
    await expect(page.locator('main')).not.toContainText(name);

    await contextB.close();
  });

  test('the detail page shows the server minimum, takes a bid, and My bids opens from a link', async ({
    page,
    signIn,
    request,
  }) => {
    const { name, auctionId } = await openAuctionWithId(request);

    await signIn('vendor');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    // The list carries the server's own minimum: the reserve, while nobody has bid.
    const row = rowFor(page, name);
    await expect(row).toContainText('Minimum bid ₹500.00.');

    // The space name opens its detail page.
    await row.getByRole('link', { name }).click();
    await expect(page).toHaveURL(new RegExp(`/vendor/ad-auctions/${auctionId}$`));
    await settled(page);
    await expect(page.getByTestId('minimum-next-bid')).toContainText('₹500.00');

    // A malformed amount is stopped on the page and nothing is sent.
    const bidField = page.getByLabel('Your bid');
    await bidField.fill('abc');
    await page.getByRole('button', { name: 'Place bid' }).click();
    await expect(page.getByText(/enter an amount/i)).toBeVisible();

    // A valid bid is accepted, and the server's next minimum moves with it.
    await bidField.fill('550');
    await page.getByRole('button', { name: 'Place bid' }).click();
    await expect(page.getByTestId('bid-placed')).toContainText('₹550.00');
    await expect(page.getByTestId('your-highest-bid')).toContainText('₹550.00');
    await expect(page.getByText("You're leading")).toBeVisible();
    // Standing bid + the default ₹100 increment, as computed by the server.
    await expect(page.getByTestId('minimum-next-bid')).toContainText('₹650.00');

    // `?tab=bids` opens this vendor's own bids directly.
    await page.goto('/vendor/ad-auctions?tab=bids');
    await settled(page);
    await expect(page.getByRole('tab', { name: 'My bids' })).toHaveAttribute('aria-selected', 'true');
    const mine = page.getByRole('heading', { name: 'Your bids' }).locator('xpath=ancestor::div[contains(@class,"rounded-card")][1]');
    await expect(mine).toContainText('₹550.00');
    await expect(mine).toContainText('Leading');

    // The seller dashboard reaches it — and still reaches the campaign ads.
    await page.goto('/vendor/dashboard');
    await settled(page);
    const main = page.locator('main');
    await expect(main.locator('a[href="/vendor/ad-auctions?tab=bids"]')).toHaveCount(1);
    await expect(main.locator('a[href="/vendor/ads"]').filter({ hasText: /^sponsored ads$/i })).toHaveCount(1);

    page.expectClean();
  });

  test('an account without the sponsorship permission is not shown the auctions', async ({ page, signIn }) => {
    await signIn('customer');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    await expect(page.getByRole('heading', { name: 'Placement auctions' })).toHaveCount(0);
    await expect(page).not.toHaveURL(/\/vendor\/ad-auctions$/);
  });
});
