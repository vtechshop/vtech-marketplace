import { test, expect } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  A SELLER IS TOLD WHY THEIR EARNINGS ARE HELD, AND UNTIL WHEN
 * ==========================================================================
 *
 * Retail earnings stay on hold until the customer's 7-day replacement window
 * has closed (plus a 15-minute margin), and while a replacement request is in
 * progress. The earnings page shows:
 *
 *   Total earnings · Available · On hold · Next release (India time)
 *   the held amount split by reason
 *   each held statement entry's reason and expected release
 *
 * and an older server, which sends none of the new fields, still gets the page
 * it always got.
 *
 * THE TWO READS ARE ANSWERED HERE. The seller signs in through the real form
 * against the real API, and every other request the page makes goes to it; only
 * the balance and the statement are answered by this spec, so the figures and
 * dates are exact and the spec does not depend on what the server's hold rule
 * has done to the seeded ledger. What the server computes is its own suites'
 * business; this is the page's wording and layout of it.
 *
 * The browser is put in New York on purpose: the dates must still be India's.
 */

test.use({ timezoneId: 'America/New_York' });

const main = (page) => page.locator('#main-content');
/** One of the figures, found by the sentence under it. */
const figure = (page, description) => main(page).getByText(description, { exact: true }).locator('..');

/** 12:15 am on 9 Dec 2026 in India — the 7-day window plus the 15-minute margin. */
const WINDOW_RELEASE = '2026-12-08T18:45:00.000Z';
/** Noon on 10 Dec 2026 in India. */
const PERIOD_RELEASE = '2026-12-10T06:30:00.000Z';

const OLD_TERMS = {
  platformFeeBasisPoints: 800,
  b2cFeeBasisPoints: 800,
  b2bFeeBasisPoints: 500,
  holdDays: 3,
  minimumPayoutAmount: 10000,
  payoutRequestsOpen: true,
};

const BALANCE = {
  currency: 'INR',
  held: 250000,
  payable: 120000,
  available: 120000,
  recoverable: 0,
  processing: 30000,
  lifetime: { gross: 900000, fees: 72000, reversed: 8000, paid: 400000, net: 820000 },
};

const NEW_EARNINGS = {
  balance: BALANCE,
  terms: { ...OLD_TERMS, replacementWindowDays: 7, releaseMarginMinutes: 15 },
  destination: null,
  hold: {
    total: 250000,
    nextReleaseAt: WINDOW_RELEASE,
    byReason: [
      { reason: 'HOLD_PERIOD', amount: 50000, entries: 1, nextReleaseAt: PERIOD_RELEASE },
      { reason: 'REPLACEMENT_REQUEST', amount: 60000, entries: 1, nextReleaseAt: null },
      { reason: 'REPLACEMENT_WINDOW', amount: 140000, entries: 2, nextReleaseAt: WINDOW_RELEASE },
    ],
  },
};

const OLD_EARNINGS = { balance: BALANCE, terms: OLD_TERMS, destination: null };

const entry = (id, state, extra = {}) => ({
  id,
  type: 'SELLER_EARNING',
  state,
  direction: 'CREDIT',
  amount: 70000,
  signedAmount: 70000,
  orderNumber: `HOLD-${id.toUpperCase()}`,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...extra,
});

const NEW_STATEMENT = [
  entry('w1', 'HELD', { holdReason: 'REPLACEMENT_WINDOW', expectedReleaseAt: WINDOW_RELEASE }),
  entry('r1', 'HELD', { holdReason: 'REPLACEMENT_REQUEST', expectedReleaseAt: null }),
  entry('p1', 'HELD', { holdReason: 'HOLD_PERIOD', expectedReleaseAt: PERIOD_RELEASE }),
  entry('a1', 'PAYABLE', { holdReason: null, expectedReleaseAt: null }),
];
const OLD_STATEMENT = [entry('o1', 'HELD'), entry('o2', 'PAYABLE')];

/** Answer the balance and the statement; everything else is the real API's. */
async function answerEarnings(page, { earnings, statement }) {
  await page.route(
    (url) => url.pathname === '/api/v1/vendor/settlements/balance',
    (route) => route.fulfill({ json: { success: true, message: 'ok', data: earnings } }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/vendor/settlements/history',
    (route) =>
      route.fulfill({
        json: {
          success: true,
          message: 'ok',
          data: statement,
          meta: {
            pagination: {
              page: 1,
              limit: 20,
              total: statement.length,
              totalPages: 1,
              hasNextPage: false,
              hasPrevPage: false,
            },
          },
        },
      }),
  );
}

const row = (page, orderNumber) => main(page).getByRole('listitem').filter({ hasText: orderNumber });

test.describe('earnings on hold for the replacement window', () => {
  test('total, available, on hold, the next release in India time, the split and each entry’s reason', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await answerEarnings(page, { earnings: NEW_EARNINGS, statement: NEW_STATEMENT });
    await page.goto('/vendor/settlements');
    await expect(main(page).getByRole('heading', { level: 1, name: 'Earnings', exact: true })).toBeVisible();

    await expect(
      main(page).getByText(
        'You earn when an order is delivered. We take 8% of the goods value, and the rest is yours after a 7-day replacement window.',
        { exact: true },
      ),
    ).toBeVisible();

    // The figures.
    const total = figure(page, 'Everything you have earned, after fees and refunds.');
    await expect(total).toContainText('Total earnings');
    await expect(total).toContainText(formatMoney(BALANCE.lifetime.net));
    const available = figure(page, 'Ready to pay out to your bank.');
    await expect(available).toContainText('Available');
    await expect(available).toContainText(formatMoney(BALANCE.available));
    const held = figure(page, 'Earned, held until the 7-day replacement window closes.');
    await expect(held).toContainText('On hold');
    await expect(held).toContainText(formatMoney(BALANCE.held));
    const next = figure(page, 'When the next held earnings become available.');
    await expect(next).toContainText('Next release');
    await expect(next).toContainText('9 Dec 2026, 12:15 am');

    // The split, in a fixed order whatever order the server listed it in.
    const split = main(page).getByRole('list', { name: 'Why earnings are on hold' });
    await expect(
      main(page).getByText(
        'Retail earnings are released 15 minutes after the 7-day replacement window closes, and stay on hold while a replacement request is in progress.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(split.getByRole('listitem')).toHaveText([
      `Replacement window open${formatMoney(140000)}`,
      `Replacement request in progress${formatMoney(60000)}`,
      `Hold period${formatMoney(50000)}`,
    ]);

    // Each held entry says why, and until when.
    await expect(row(page, 'HOLD-W1')).toContainText('On hold until 9 Dec 2026, 12:15 am — replacement window open');
    await expect(row(page, 'HOLD-R1')).toContainText('On hold — replacement request in progress');
    await expect(row(page, 'HOLD-P1')).toContainText('On hold until 10 Dec 2026, 12:00 pm');
    await expect(row(page, 'HOLD-A1')).toContainText('Available');
    await expect(row(page, 'HOLD-A1')).not.toContainText('On hold');

    await expect(main(page).getByText(/return window/i)).toHaveCount(0);
    page.expectClean();
  });

  test('nothing due yet: the next release is a dash, and an empty reason is left out', async ({ page, signIn }) => {
    await signIn('vendor');
    await answerEarnings(page, {
      earnings: {
        ...NEW_EARNINGS,
        hold: {
          total: 60000,
          nextReleaseAt: null,
          byReason: [
            { reason: 'REPLACEMENT_REQUEST', amount: 60000, entries: 1, nextReleaseAt: null },
            { reason: 'REPLACEMENT_WINDOW', amount: 0, entries: 0, nextReleaseAt: null },
          ],
        },
      },
      statement: [NEW_STATEMENT[1]],
    });
    await page.goto('/vendor/settlements');

    await expect(figure(page, 'When the next held earnings become available.')).toContainText('—');
    const split = main(page).getByRole('list', { name: 'Why earnings are on hold' });
    await expect(split.getByRole('listitem')).toHaveText([`Replacement request in progress${formatMoney(60000)}`]);
    await expect(row(page, 'HOLD-R1')).toContainText('On hold — replacement request in progress');
    page.expectClean();
  });

  test('an older server: the figures it always sent, and no split, next release or reasons', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await answerEarnings(page, { earnings: OLD_EARNINGS, statement: OLD_STATEMENT });
    await page.goto('/vendor/settlements');
    await expect(main(page).getByRole('heading', { level: 1, name: 'Earnings', exact: true })).toBeVisible();

    await expect(figure(page, 'Everything you have earned, after fees and refunds.')).toContainText(
      formatMoney(BALANCE.lifetime.net),
    );
    await expect(figure(page, 'Ready to pay out to your bank.')).toContainText(formatMoney(BALANCE.available));
    // The hold days are all an older server states.
    await expect(figure(page, 'Earned, held until the 3-day replacement window closes.')).toContainText(
      formatMoney(BALANCE.held),
    );
    await expect(main(page).getByText('Next release', { exact: true })).toHaveCount(0);
    await expect(main(page).getByRole('list', { name: 'Why earnings are on hold' })).toHaveCount(0);

    await expect(row(page, 'HOLD-O1')).toContainText('On hold');
    await expect(row(page, 'HOLD-O1')).not.toContainText('On hold until');
    await expect(row(page, 'HOLD-O1')).not.toContainText('replacement');
    await expect(main(page).getByText(/return window/i)).toHaveCount(0);
    page.expectClean();
  });
});
