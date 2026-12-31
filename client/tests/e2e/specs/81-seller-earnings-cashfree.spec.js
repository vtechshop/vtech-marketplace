import { test, expect } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  A SELLER'S EARNINGS PAGE DESCRIBES CASHFREE EASY SPLIT, NOT A HOLD
 * ==========================================================================
 *
 * Product sales carry a 0% commission, and Cashfree Easy Split settles each
 * seller's share straight to the seller; the platform does not hold it. The
 * earnings page therefore shows:
 *
 *   what Cashfree settled, sale by sale — goods, discount, tax, delivery,
 *   affiliate commission, Cashfree's charges (or "Not reported yet"), refunds
 *   and the net — with its totals;
 *   "Get paid": bank details and the Cashfree Easy Split registration;
 *   sales NOT settled by Cashfree in their own section, only when there are any;
 *
 * and none of the old hold-and-payout wording ("On hold", "Next release",
 * "Paying out", "Ready to pay out to your bank", the replacement window).
 *
 * The seller signs in through the real form against the real API. Only the
 * balance, the statement, the payouts and the Cashfree settlements are answered
 * here, so the figures are exact and do not depend on the seeded data.
 */

const main = (page) => page.locator('#main-content');
const figure = (page, description) => main(page).getByText(description, { exact: true }).locator('..');
const row = (page, orderNumber) => main(page).getByRole('listitem').filter({ hasText: orderNumber });

const TERMS = { minimumPayoutAmount: 10000, payoutRequestsOpen: true };
const ZERO = { currency: 'INR', held: 0, payable: 0, available: 0, recoverable: 0, processing: 0, lifetime: { gross: 0, fees: 0, reversed: 0, paid: 0, net: 0 } };
const LEGACY = { currency: 'INR', held: 250000, payable: 120000, available: 120000, recoverable: 0, processing: 30000, lifetime: { gross: 900000, fees: 0, reversed: 8000, paid: 400000, net: 892000 } };

const SALES = [
  {
    id: 'g1',
    orderId: 'o1',
    orderNumber: 'CF-1001',
    provider: 'cashfree',
    settledBy: 'cashfree',
    currency: 'INR',
    goods: 100000,
    discount: 5000,
    tax: 18000,
    delivery: 4000,
    affiliateDeduction: 3000,
    productCommission: 0,
    grossSettled: 114000,
    gatewayFee: 2280,
    refundedAmount: 0,
    pendingRefundAmount: 0,
    netSettled: 111720,
    status: 'CAPTURED',
    refunds: [],
    capturedAt: '2026-12-20T06:30:00.000Z',
  },
  {
    id: 'g2',
    orderId: 'o2',
    orderNumber: 'CF-1002',
    provider: 'cashfree',
    settledBy: 'cashfree',
    currency: 'INR',
    goods: 50000,
    discount: 0,
    tax: 9000,
    delivery: 0,
    affiliateDeduction: 0,
    productCommission: 0,
    grossSettled: 59000,
    gatewayFee: null,
    refundedAmount: 10000,
    pendingRefundAmount: 5000,
    netSettled: 49000,
    status: 'PARTIALLY_REFUNDED',
    refunds: [],
    capturedAt: '2026-12-21T06:30:00.000Z',
  },
];
const TOTALS = {
  goods: 150000,
  tax: 27000,
  delivery: 4000,
  affiliateDeduction: 3000,
  grossSettled: 173000,
  refundedAmount: 10000,
  gatewayFee: 2280,
  netSettled: 160720,
};

const GATEWAY = (url) => url.pathname === '/api/v1/vendor/settlements/gateway';
const page1 = (total) => ({ page: 1, limit: 20, total, totalPages: 1, hasNextPage: false, hasPrevPage: false });
const list = (data, extra = {}) => ({ json: { success: true, message: 'ok', data, meta: { pagination: page1(data.length), ...extra } } });

async function answer(page, { balance = ZERO, statement = [], payouts = [], sales = SALES, totals = TOTALS, gatewayStatus = 200 } = {}) {
  await page.route(
    (url) => url.pathname === '/api/v1/vendor/settlements/balance',
    (route) => route.fulfill({ json: { success: true, message: 'ok', data: { balance, terms: TERMS, destination: null } } }),
  );
  await page.route((url) => url.pathname === '/api/v1/vendor/settlements/history', (route) => route.fulfill(list(statement)));
  await page.route((url) => url.pathname === '/api/v1/vendor/payouts', (route) => route.fulfill(list(payouts)));
  await page.route(
    GATEWAY,
    (route) =>
      gatewayStatus === 200
        ? route.fulfill({ json: { success: true, message: 'ok', data: sales, meta: { totals, pagination: page1(sales.length) } } })
        : route.fulfill({ status: gatewayStatus, json: { success: false, message: 'Settlements are unavailable right now.' } }),
  );
}

const OLD_WORDING = [/on hold/i, /next release/i, /paying out/i, /ready to pay out/i, /replacement window/i, /why earnings/i];

async function expectNoHoldWording(page) {
  for (const pattern of OLD_WORDING) await expect(main(page).getByText(pattern)).toHaveCount(0);
}

test.describe('the earnings page under Cashfree Easy Split', () => {
  test('Cashfree settlements: the model, the totals and each sale’s breakdown, with no hold or payout wording', async ({
    page,
    signIn,
  }) => {
    await signIn('vendor');
    await answer(page);
    await page.goto('/vendor/settlements');
    await expect(main(page).getByRole('heading', { level: 1, name: 'Earnings' })).toBeVisible();

    const intro = main(page).getByText(/^Buyers pay through Cashfree/);
    await expect(intro).toContainText('Cashfree Easy Split settles your share of each sale directly to your bank account');
    await expect(intro).toContainText('no commission on your product sales');
    await expect(intro).toContainText('does not hold this money');
    await expect(intro).toContainText('includes your delivery charge');
    await expect(intro).toContainText('Cashfree’s charges are borne by you');
    await expect(intro).toContainText('affiliate commission is deducted from your share');

    await expect(figure(page, 'Your share of every sale, as sent to Cashfree to settle to you.')).toContainText(formatMoney(173000));
    await expect(figure(page, 'Deducted from your share and paid to the referring affiliate.')).toContainText(formatMoney(3000));
    await expect(figure(page, 'Refunds to buyers, taken from your share by Cashfree.')).toContainText(formatMoney(10000));
    await expect(figure(page, 'After refunds and the Cashfree charges reported so far.')).toContainText(formatMoney(160720));

    const first = row(page, 'CF-1001');
    await expect(first).toContainText('Settled by Cashfree');
    await expect(first).toContainText(formatMoney(100000));
    await expect(first).toContainText(`−${formatMoney(5000)}`);
    await expect(first).toContainText(formatMoney(4000));
    await expect(first).toContainText(`−${formatMoney(3000)}`);
    await expect(first).toContainText(`−${formatMoney(2280)}`);
    await expect(first).toContainText(formatMoney(111720));

    const second = row(page, 'CF-1002');
    await expect(second).toContainText('Partly refunded');
    await expect(second).toContainText('Not reported yet');
    await expect(second).toContainText('Refund being processed');
    await expect(second).not.toContainText('Affiliate commission');

    // Bank details and the Cashfree registration stay; there is no ledger section.
    await expect(page.getByTestId('get-paid').getByRole('heading', { name: 'Get paid' })).toBeVisible();
    await expect(page.getByTestId('legacy-sales')).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /^Request / })).toHaveCount(0);
    await expectNoHoldWording(page);
  });

  test('sales not settled by Cashfree get their own section, in neutral words', async ({ page, signIn }) => {
    await signIn('vendor');
    await answer(page, {
      balance: LEGACY,
      statement: [
        { id: 'l1', type: 'SELLER_EARNING', state: 'HELD', direction: 'CREDIT', amount: 70000, signedAmount: 70000, orderNumber: 'OLD-1', createdAt: '2026-11-01T10:00:00.000Z' },
        { id: 'l2', type: 'SELLER_EARNING', state: 'PROCESSING', direction: 'CREDIT', amount: 30000, signedAmount: 30000, orderNumber: 'OLD-2', createdAt: '2026-11-02T10:00:00.000Z' },
      ],
    });
    await page.goto('/vendor/settlements');

    const legacy = page.getByTestId('legacy-sales');
    await expect(legacy.getByRole('heading', { name: 'Sales not settled by Cashfree' })).toBeVisible();
    await expect(legacy).toContainText('Cashfree Easy Split sales are not part of this balance.');
    await expect(figure(page, 'Can be sent to your bank account on request.')).toContainText(formatMoney(120000));
    await expect(figure(page, 'Recorded, and not yet available to withdraw.')).toContainText(formatMoney(250000));
    await expect(figure(page, 'Requested, and being transferred to your bank.')).toContainText(formatMoney(30000));
    await expect(figure(page, 'Everything withdrawn to your bank so far.')).toContainText(formatMoney(400000));
    await expect(row(page, 'OLD-1')).toContainText('Not yet available');
    await expect(row(page, 'OLD-2')).toContainText('Withdrawal in progress');
    await expect(legacy.getByRole('button', { name: `Request ${formatMoney(120000)}` })).toBeVisible();

    // The Cashfree settlements still lead the page.
    await expect(row(page, 'CF-1001')).toBeVisible();
    await expectNoHoldWording(page);
  });

  test('a failed Cashfree read is said and can be retried; an empty one says so', async ({ page, signIn }) => {
    await signIn('vendor');
    await answer(page, { gatewayStatus: 503 });
    await page.goto('/vendor/settlements');

    await expect(main(page).getByText('Could not load your Cashfree settlements')).toBeVisible();
    await expect(main(page).getByText('No Cashfree settlements yet')).toHaveCount(0);

    await page.unroute(GATEWAY);
    await page.route(
      GATEWAY,
      (route) => route.fulfill({ json: { success: true, message: 'ok', data: [], meta: { totals: { ...TOTALS, grossSettled: 0, netSettled: 0 }, pagination: page1(0) } } }),
    );
    await main(page).getByRole('button', { name: /^try again$/i }).click();
    await expect(main(page).getByText('Could not load your Cashfree settlements')).toHaveCount(0);
    await expect(main(page).getByText('No Cashfree settlements yet')).toBeVisible();
  });
});
