import { test, expect, API_URL, ACCOUNTS, PASSWORD } from '../fixtures.mjs';

/**
 * ==========================================================================
 *  A WON PLACEMENT SAYS WHERE IT STANDS — and offers payment only when due
 * ==========================================================================
 *
 * A booking has a payment state and a placement state, and they move apart: a
 * placement that was cancelled keeps its payment PENDING. The page read the
 * payment state alone, so a cancelled placement still offered "Pay now", and
 * nothing said whether a placement was upcoming, live, ended or cancelled, or
 * by when it had to be paid for.
 *
 * WHAT IS REAL AND WHAT IS STAGED
 * -------------------------------
 * A payable booking and a cancelled one are made the way production makes
 * them: an administrator defines a space, a vendor bids, the auction is closed
 * and awarded, and — for the second — cancelled. Those tests run against the
 * real API end to end, and check that the server refuses what the page hides.
 *
 * LIVE, ENDED and PAID cannot be reached in a browser run: they need a
 * calendar month to pass and a gateway to settle. For those the page is shown
 * the server's own booking, as the list endpoint returned it, with only its
 * two status fields changed. Nothing about the shape is invented.
 */

const API = `${API_URL}/api/v1`;
const RESERVE_PAISE = 50_000;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function tokenFor(request, role) {
  const response = await request.post(`${API}/auth/login`, { data: { email: ACCOUNTS[role], password: PASSWORD } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.accessToken;
}

/**
 * A placement the seeded vendor has won and not yet paid for.
 * Answers the booking and the auction exactly as the vendor's own endpoints give them.
 */
async function wonPlacement(request, label) {
  const admin = bearer(await tokenFor(request, 'admin'));
  const vendor = bearer(await tokenFor(request, 'vendor'));
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const name = `E2E ${label} ${suffix}`;

  const created = await request.post(`${API}/admin/sponsored-spaces`, {
    headers: admin,
    data: { key: `E2E_STATE_${suffix}`, name, placement: 'HOME', reservePrice: RESERVE_PAISE },
  });
  expect(created.status(), await created.text()).toBe(201);
  const spaceId = (await created.json()).data.space.id;

  const sweep = await request.post(`${API}/admin/ad-auctions/housekeeping`, { headers: admin });
  expect(sweep.ok(), await sweep.text()).toBe(true);
  const listed = await request.get(`${API}/admin/ad-auctions?spaceId=${spaceId}&status=OPEN`, { headers: admin });
  const auctionId = (await listed.json()).data.sort((a, b) => a.period.localeCompare(b.period))[0].id;

  const bid = await request.post(`${API}/vendor/ad-auctions/${auctionId}/bids`, {
    headers: vendor,
    data: { amount: RESERVE_PAISE + 10_000 },
  });
  expect(bid.ok(), await bid.text()).toBe(true);
  expect((await request.post(`${API}/admin/ad-auctions/${auctionId}/close`, { headers: admin })).ok()).toBe(true);
  expect((await request.post(`${API}/admin/ad-auctions/${auctionId}/award`, { headers: admin })).ok()).toBe(true);

  const bookings = (await (await request.get(`${API}/vendor/ad-bookings?limit=100`, { headers: vendor })).json()).data;
  const booking = bookings.find((entry) => entry.auctionId === auctionId);
  expect(booking, 'the award produced no booking').toBeTruthy();

  const auction = (await (await request.get(`${API}/vendor/ad-auctions/${auctionId}`, { headers: vendor })).json()).data
    .auction;

  return { name, auctionId, booking, auction, admin, vendor };
}

const rowFor = (page, name) => page.locator('main li').filter({ hasText: name }).first();
const payNow = (row) => row.getByRole('button', { name: 'Pay now' });

/** The value beside a label in a row's status line: "Placement", "Payment" or "Runs". */
const stated = (row, label) => row.locator('dl > div').filter({ has: row.page().locator('dt', { hasText: label }) }).locator('dd');

async function openBookings(page) {
  const listed = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/v1/vendor/ad-bookings',
  );
  await page.goto('/vendor/ad-bookings');
  await listed;
  await expect(page.getByRole('heading', { level: 1, name: 'Sponsored placements' })).toBeVisible();
}

test.describe('a won placement, as the real API reports it', () => {
  test('a placement awaiting payment shows its deadline and can be paid for', async ({ page, signIn, request }) => {
    const { name, booking, auction } = await wonPlacement(request, 'payable');
    expect(booking.paymentStatus).toBe('PENDING');
    expect(booking.displayStatus).toBe('SCHEDULED');
    expect(auction.paymentDeadlineAt, 'the auction names no payment deadline for its winner').toBeTruthy();
    expect(new Date(auction.paymentDeadlineAt).getTime()).toBeGreaterThan(Date.now());

    await signIn('vendor');
    await openBookings(page);
    const row = rowFor(page, name);

    await expect(stated(row, 'Placement')).toHaveText('Upcoming');
    await expect(stated(row, 'Payment')).toHaveText('Payment due');

    // The deadline shown is the server's, to the minute — formatted by the same
    // browser, so this compares the date and not two locale libraries.
    const deadline = await page.evaluate(
      (value) =>
        new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
      auction.paymentDeadlineAt,
    );
    await expect(row).toContainText(`Pay by ${deadline} to keep this placement`);
    await expect(row).toContainText(/\((\d+ (day|hour|minute)s?)( \d+ (hour|minute)s?)? left\)/);
    page.expectClean();

    // The way in to paying still works: the server opens an attempt for the
    // winning bid, which this page never sent.
    await expect(payNow(row)).toBeVisible();
    const opened = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/v1/vendor/ad-bookings/${booking.id}/payments` &&
        response.request().method() === 'POST',
    );
    await payNow(row).click();
    const attempt = await opened;
    expect(attempt.status(), await attempt.text()).toBe(201);
    expect(attempt.request().postDataJSON() ?? {}).not.toHaveProperty('amount');
    expect((await attempt.json()).data.payment.amount).toBe(booking.winningAmount);
  });

  test('a cancelled placement is not offered for payment, and the server refuses it too', async ({
    page,
    signIn,
    request,
  }) => {
    const { name, auctionId, booking, admin, vendor } = await wonPlacement(request, 'cancelled');

    const cancelled = await request.post(`${API}/admin/ad-auctions/${auctionId}/cancel`, {
      headers: admin,
      data: { reason: 'E2E: withdrawn' },
    });
    expect(cancelled.ok(), await cancelled.text()).toBe(true);

    // The state that caused the bug: cancelled, and its payment still pending.
    const after = (await (await request.get(`${API}/vendor/ad-bookings/${booking.id}`, { headers: vendor })).json()).data
      .booking;
    expect(after.displayStatus).toBe('CANCELLED');
    expect(after.paymentStatus).toBe('PENDING');

    await signIn('vendor');
    const asked = [];
    page.on('request', (sent) => {
      const { pathname } = new URL(sent.url());
      if (pathname === `/api/v1/vendor/ad-auctions/${auctionId}`) asked.push(pathname);
    });
    await openBookings(page);
    const row = rowFor(page, name);

    await expect(stated(row, 'Placement')).toHaveText('Cancelled');
    await expect(stated(row, 'Payment')).toHaveText('Not paid');
    await expect(row).toContainText('This placement was cancelled and can no longer be paid for.');
    await expect(row).not.toContainText('Pay by');
    await expect(row).not.toContainText('Payment due');
    await expect(payNow(row)).toHaveCount(0);
    // The history is still there to read.
    await expect(row.getByRole('button', { name: 'Payments' })).toBeVisible();
    // No deadline was asked for: a cancelled placement has none.
    expect(asked).toEqual([]);
    page.expectClean();

    // Hiding a button protects nothing. This does, and it is unchanged.
    const refused = await request.post(`${API}/vendor/ad-bookings/${booking.id}/payments`, { headers: vendor, data: {} });
    expect(refused.status(), await refused.text()).toBe(409);
  });
});

test.describe('states a browser run cannot reach, shown from the server’s own booking', () => {
  const HEX = '0123456789abcdef';
  const fakeId = (seed) => Array.from({ length: 24 }, (_, index) => HEX[(seed * 7 + index * 3) % 16]).join('');

  /** The real booking, with a new id and name and only its status fields changed. */
  const variant = (booking, seed, name, changes) => ({
    ...booking,
    id: fakeId(seed),
    space: { ...booking.space, name },
    ...changes,
  });

  const PAID = { paymentStatus: 'PAID', paidAt: new Date().toISOString(), canAssignContent: true, contentBlockedReason: null };
  const OVER = { canAssignContent: false, contentBlockedReason: 'Content can be added once payment is complete.' };

  test('paid, live, ended, refunded and lapsed placements each say so, and none offers payment', async ({
    page,
    signIn,
    request,
  }) => {
    const { name, auctionId, booking } = await wonPlacement(request, 'template');

    const rows = [
      variant(booking, 1, 'Staged paid upcoming', { ...PAID, displayStatus: 'SCHEDULED' }),
      variant(booking, 2, 'Staged paid live', { ...PAID, displayStatus: 'LIVE' }),
      variant(booking, 3, 'Staged paid ended', { ...PAID, ...OVER, displayStatus: 'ENDED' }),
      variant(booking, 4, 'Staged unpaid ended', { ...OVER, paymentStatus: 'PENDING', displayStatus: 'ENDED' }),
      variant(booking, 5, 'Staged refunded cancelled', { ...OVER, paymentStatus: 'REFUNDED', displayStatus: 'CANCELLED' }),
    ];

    await page.route('**/api/v1/vendor/ad-bookings?*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      // The real, still-payable booking stays in the list beside the staged ones.
      await route.fulfill({ response, json: { ...body, data: [...body.data, ...rows] } });
    });

    // The one real row's payment window, moved into the past. The sweep that
    // cancels such a booking has simply not run yet.
    const closedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await page.route(`**/api/v1/vendor/ad-auctions/${auctionId}`, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({
        response,
        json: { ...body, data: { ...body.data, auction: { ...body.data.auction, paymentDeadlineAt: closedAt } } },
      });
    });

    await signIn('vendor');
    await openBookings(page);

    for (const [title, placement, payment, says] of [
      ['Staged paid upcoming', 'Upcoming', 'Paid', null],
      ['Staged paid live', 'Live', 'Paid', null],
      ['Staged paid ended', 'Ended', 'Paid', 'This placement has ended.'],
      ['Staged unpaid ended', 'Ended', 'Not paid', 'This placement has ended.'],
      ['Staged refunded cancelled', 'Cancelled', 'Refunded', 'This placement was cancelled and can no longer be paid for.'],
    ]) {
      const row = rowFor(page, title);
      await expect(stated(row, 'Placement'), title).toHaveText(placement);
      await expect(stated(row, 'Payment'), title).toHaveText(payment);
      if (says) await expect(row, title).toContainText(says);
      await expect(row, title).not.toContainText('Pay by');
      await expect(payNow(row), `${title} offers payment`).toHaveCount(0);
    }

    // A placement that is over does not invite content it cannot take.
    await expect(rowFor(page, 'Staged paid ended').getByRole('button', { name: /Add product/ })).toHaveCount(0);
    await expect(rowFor(page, 'Staged paid live').getByRole('button', { name: /Add product/ })).toBeVisible();

    // Payment still due, but the window has closed: said plainly, and not payable.
    const lapsed = rowFor(page, name);
    await expect(stated(lapsed, 'Payment')).toHaveText('Payment due');
    await expect(lapsed).toContainText('The payment window closed on');
    await expect(lapsed).toContainText('This placement can no longer be paid for.');
    await expect(payNow(lapsed)).toHaveCount(0);
  });

  test('the row stays inside a phone screen', async ({ page, signIn, request }) => {
    await wonPlacement(request, 'phone');
    await signIn('vendor');
    await page.setViewportSize({ width: 390, height: 844 });
    await openBookings(page);
    await expect(page.locator('main li dl').first()).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `the placements page overflows a 390px viewport by ${overflow}px`).toBeLessThanOrEqual(1);
    page.expectClean();
  });
});
