import { test, expect, settled, expectRendered } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  THE VENDOR BIDS FOR A MONTHLY PLACEMENT
 * ==========================================================================
 *
 * WHAT THIS REPLACED, AND WHY
 * ---------------------------
 * This file used to be `05-seller-campaign-picker.spec.js`, which drove the
 * pay-per-click campaign form at `/vendor/ads` and posted to
 * `/vendor/ads/campaigns`. Both were deleted when that product was retired, so
 * the spec could only fail. Its subject — that a seller reaches a real workflow
 * rather than a dead end — is what this covers for the system that replaced it.
 *
 * THE BUG THIS EXISTS TO CATCH
 * ----------------------------
 * The bidding API shipped with the auction; the screens did not. `/vendor/
 * ad-auctions` was aliased to the BOOKINGS page, so every advertising route
 * answered "you have not won a placement yet" and a vendor had no way to reach
 * an auction at all. A route that renders the wrong component is exactly the
 * failure a browser test can see and an API test cannot.
 *
 * WHAT IS ASSERTED ABOUT MONEY
 * ----------------------------
 * The minimum next bid is read OFF THE PAGE and then bid, rather than computed
 * here. If the figure shown and the figure the server accepts ever part
 * company, this fails — which is the whole point of the server computing it.
 *
 * DATA COMES FROM THE SEED, WHICH USES THE REAL ENDPOINTS. `scripts/seed-demo.js`
 * creates the space through the admin API and produces the auctions through the
 * same housekeeping pass the cron runs. Nothing is mocked and no auction is
 * fabricated in this file.
 */

test.describe('vendor placement bidding', () => {
  test('a vendor reaches auctions from the dashboard and places a bid', async ({ page, signIn }) => {
    await signIn('vendor');

    /* --- 1. The dashboard offers a way IN ---------------------------------- */
    await page.goto('/vendor/dashboard');
    await settled(page);

    const toAuctions = page.getByRole('link', { name: /available auctions/i }).first();
    await expect(toAuctions, 'the dashboard offers no route to the auctions').toBeVisible();
    await toAuctions.click();

    await expect(page).toHaveURL(/\/vendor\/ad-auctions$/);
    await settled(page);
    await expectRendered(page);

    /*
     * The regression, stated directly: this route must NOT be the bookings
     * page. That screen's heading promise is "the placements you have won".
     */
    await expect(
      page.getByText(/you have not won a placement yet/i),
      'ad-auctions is still rendering the bookings page',
    ).toHaveCount(0);

    /* --- 2. An auction is listed with what a bidder needs ------------------ */
    const rows = page.getByTestId('auction-row');
    const count = await rows.count();
    test.skip(count === 0, 'no auction is open for bidding in the seeded window');

    const row = rows.first();
    await expect(row.getByTestId('highest-bid')).toBeVisible();
    await expect(row.getByTestId('minimum-next-bid')).toBeVisible();

    /* --- 3. Open it and bid ------------------------------------------------ */
    await row.getByRole('button', { name: /place bid|view auction/i }).click();
    await expect(page).toHaveURL(/\/vendor\/ad-auctions\/[a-f0-9]{24}$/);
    await settled(page);
    await expectRendered(page);

    await expect(page.getByTestId('auction-month')).toBeVisible();

    const form = page.getByTestId('bid-form');
    test.skip(!(await form.isVisible().catch(() => false)), 'this auction is not accepting bids');

    // Read the minimum OFF THE PAGE. "₹1,000.00" -> "1000.00".
    const shown = await page.getByTestId('minimum-next-bid').innerText();
    const minimum = shown.replace(/[^0-9.]/g, '');
    expect(Number(minimum), 'no usable minimum was displayed').toBeGreaterThan(0);

    const placed = page.waitForResponse(
      (response) =>
        /\/api\/v1\/vendor\/ad-auctions\/[a-f0-9]{24}\/bids$/.test(new URL(response.url()).pathname) &&
        response.request().method() === 'POST',
      { timeout: 20_000 },
    );

    await page.getByLabel(/your bid/i).fill(minimum);
    await page.getByRole('button', { name: /^place bid$/i }).click();

    const response = await placed;
    expect(response.status(), 'the figure the page displayed was refused').toBe(201);
    await expect(page.getByTestId('bid-placed')).toBeVisible();

    /* --- 4. RE-BID. The form stays usable ---------------------------------- */
    await settled(page);
    const nextShown = await page.getByTestId('minimum-next-bid').innerText();
    const next = nextShown.replace(/[^0-9.]/g, '');
    expect(
      Number(next),
      'the minimum did not rise after a bid, so re-bidding cannot be tested',
    ).toBeGreaterThan(Number(minimum));

    const rebid = page.waitForResponse(
      (response) =>
        /\/api\/v1\/vendor\/ad-auctions\/[a-f0-9]{24}\/bids$/.test(new URL(response.url()).pathname) &&
        response.request().method() === 'POST',
      { timeout: 20_000 },
    );
    await page.getByLabel(/your bid/i).fill(next);
    await page.getByRole('button', { name: /^place bid$/i }).click();
    expect((await rebid).status(), 're-bidding was refused').toBe(201);

    /* --- 5. The bid appears in MY BIDS ------------------------------------- */
    await page.goto('/vendor/ad-auctions?tab=bids');
    await settled(page);
    await expect(page.getByTestId('bid-list')).toBeVisible();
  });

  test('a rejected bid explains itself instead of failing silently', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    const rows = page.getByTestId('auction-row');
    test.skip((await rows.count()) === 0, 'no auction is open for bidding');

    await rows.first().getByRole('button', { name: /place bid|view auction/i }).click();
    await settled(page);

    const form = page.getByTestId('bid-form');
    test.skip(!(await form.isVisible().catch(() => false)), 'this auction is not accepting bids');

    // One paise under the published minimum: the server must refuse it, and the
    // page must say so rather than appearing to succeed.
    const shown = await page.getByTestId('minimum-next-bid').innerText();
    const minor = Math.round(Number(shown.replace(/[^0-9.]/g, '')) * 100);
    const short = ((minor - 1) / 100).toFixed(2);

    await page.getByLabel(/your bid/i).fill(short);
    await page.getByRole('button', { name: /^place bid$/i }).click();

    await expect(page.getByTestId('bid-placed')).toHaveCount(0);
    // The server's own sentence, surfaced on the field.
    await expect(page.getByText(/at least/i).first()).toBeVisible();
  });

  test('no rival is named anywhere on the bidding screens', async ({ page, signIn }) => {
    await signIn('vendor');
    await page.goto('/vendor/ad-auctions');
    await settled(page);

    const rows = page.getByTestId('auction-row');
    test.skip((await rows.count()) === 0, 'no auction is listed');

    /**
     * The other seeded vendors, by the names the seed gives them. A leading bid
     * is an amount; whose it is is commercial information, and the vendor
     * payload carries no bidder at all.
     */
    const listText = await page.locator('body').innerText();
    for (const rival of ['Bhavna', 'Shah', 'Vikram', 'Rao']) {
      expect(listText, `a rival name (${rival}) appeared on the auction list`).not.toContain(rival);
    }

    await rows.first().getByRole('button', { name: /place bid|view auction/i }).click();
    await settled(page);

    const detailText = await page.locator('body').innerText();
    for (const rival of ['Bhavna', 'Shah', 'Vikram', 'Rao']) {
      expect(detailText, `a rival name (${rival}) appeared on the auction detail`).not.toContain(
        rival,
      );
    }
  });

  test('won placements stay behind their own route, and payment still gates content', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await page.goto('/vendor/ad-bookings');
    await settled(page);
    await expectRendered(page);

    /*
     * This vendor has won nothing in the seed, so the honest answer is the
     * empty state — and that it is reachable from its OWN route rather than
     * standing in for the auctions. The payment gate itself is proved
     * server-side in spaceContent.api.test.js, which drives the real states.
     */
    await expect(page.getByRole('heading', { name: /sponsored placements/i })).toBeVisible();
  });
});
