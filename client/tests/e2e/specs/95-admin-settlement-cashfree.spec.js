import { test, expect, settled } from '../fixtures.mjs';
import { formatMoney } from '../../../src/lib/money.js';

/**
 * ==========================================================================
 *  THE ADMIN SETTLEMENT PAGE: CASHFREE EASY SPLIT, REVENUE, AND HISTORY
 * ==========================================================================
 *
 * Three kinds of money, kept apart:
 *
 *   1. Cashfree Easy Split settlements: totals and a per-vendor list. Never
 *      shown as on hold, payable, paying out or paid.
 *   2. Platform revenue: 0% product commission, annual platform fees and
 *      advertising. Affiliate commission is said NOT to be revenue.
 *   3. "Legacy / Historical Settlements": the old ledger, still all there.
 *
 * The administrator signs in for real. Only the Cashfree settlements and the
 * revenue reads are answered here, so the figures are exact; the historical
 * ledger is the real API's.
 */

const main = (page) => page.locator('#main-content');

const SALES = [
  {
    id: 'g1',
    orderId: 'o1',
    orderNumber: 'CF-2001',
    provider: 'cashfree',
    settledBy: 'CASHFREE_EASY_SPLIT',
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
    seller: { id: 's1', businessName: 'Asha Spices' },
  },
  {
    id: 'g2',
    orderId: 'o2',
    orderNumber: 'CF-2002',
    provider: 'cashfree',
    settledBy: 'CASHFREE_EASY_SPLIT',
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
    pendingRefundAmount: 0,
    netSettled: 49000,
    status: 'PARTIALLY_REFUNDED',
    refunds: [],
    capturedAt: '2026-12-21T06:30:00.000Z',
    seller: { id: 's2', businessName: 'Bharat Mills' },
  },
];

const TOTALS = {
  records: 2,
  sellers: 2,
  goods: 150000,
  discount: 5000,
  tax: 27000,
  delivery: 4000,
  collected: 176000,
  affiliateDeduction: 3000,
  grossSettled: 173000,
  refundedAmount: 10000,
  pendingRefundAmount: 0,
  gatewayFee: 2280,
  feesUnreported: 1,
  netSettled: 160720,
};

const REVENUE = {
  currency: 'INR',
  productCommission: { rateBasisPoints: 0, legacyEarned: 12345 },
  platformFees: { currency: 'INR', collected: 1000000, refunded: 0, net: 1000000, payments: 2, refunds: 0 },
  advertising: { sponsoredPlacements: { collected: 250000, refunded: 50000, net: 200000, bookings: 3 } },
  affiliateCommission: { deductedFromVendorShares: 3000, countsAsRevenue: false },
};

const GATEWAY = (url) => url.pathname === '/api/v1/admin/settlements/gateway';
const page1 = (total) => ({ page: 1, limit: 20, total, totalPages: 1, hasNextPage: false, hasPrevPage: false });

async function answer(page, { sales = SALES, totals = TOTALS } = {}) {
  await page.route(GATEWAY, (route) => {
    const status = new URL(route.request().url()).searchParams.get('status');
    const items = status ? sales.filter((sale) => sale.status === status) : sales;
    return route.fulfill({ json: { success: true, message: 'ok', data: items, meta: { totals, pagination: page1(items.length) } } });
  });
  await page.route(
    (url) => url.pathname === '/api/v1/admin/settlements/revenue',
    (route) => route.fulfill({ json: { success: true, message: 'ok', data: REVENUE } }),
  );
}

test('three sections: Cashfree settlements, platform revenue, and legacy history', async ({ page, signIn }) => {
  await signIn('admin');
  await answer(page);
  await page.goto('/admin/settlements');
  await settled(page);
  await expect(main(page).getByRole('heading', { level: 1, name: 'Settlement' })).toBeVisible();

  // 1 · Cashfree Easy Split
  const cashfree = page.getByTestId('admin-cashfree-settlements');
  await expect(cashfree.getByRole('heading', { name: 'Cashfree Easy Split settlements' })).toBeVisible();
  await expect(cashfree).toContainText('The platform does not hold or pay out this money');
  for (const [label, amount] of [
    ['Total settled by Cashfree', 176000],
    ['Vendor share', 173000],
    ['Affiliate commission', 3000],
    ['Refunds', 10000],
    ['Cashfree charges', 2280],
    ['Net', 160720],
  ]) {
    await expect(cashfree.locator('dt', { hasText: new RegExp(`^${label}$`) }).first().locator('..')).toContainText(formatMoney(amount));
  }
  await expect(cashfree).toContainText('not reported yet for 1 sale(s)');

  const first = cashfree.getByRole('listitem').filter({ hasText: 'CF-2001' });
  await expect(first).toContainText('Asha Spices');
  await expect(first).toContainText('Settled');
  await expect(first).toContainText(`−${formatMoney(2280)}`);
  const second = cashfree.getByRole('listitem').filter({ hasText: 'CF-2002' });
  await expect(second).toContainText('Bharat Mills');
  await expect(second).toContainText('Partly refunded');
  await expect(second).toContainText('Not reported yet');
  // None of the old payout wording on Cashfree sales.
  for (const word of [/on hold/i, /payable/i, /paying out/i]) await expect(cashfree.getByText(word)).toHaveCount(0);

  // The status filter goes to the server.
  const filtered = page.waitForRequest((r) => GATEWAY(new URL(r.url())) && new URL(r.url()).searchParams.get('status') === 'REFUNDED');
  await cashfree.getByLabel('Status').selectOption('REFUNDED');
  await filtered;
  await expect(cashfree.getByText('Nothing matches')).toBeVisible();

  // 2 · Platform revenue
  const revenue = page.getByTestId('admin-platform-revenue');
  await expect(revenue.locator('dt', { hasText: /^Product commission$/ }).locator('..')).toContainText('0%');
  await expect(revenue.locator('dt', { hasText: /^Annual platform fees$/ }).locator('..')).toContainText(formatMoney(1000000));
  await expect(revenue.locator('dt', { hasText: /^Advertising \/ sponsor revenue$/ }).locator('..')).toContainText(formatMoney(200000));
  await expect(revenue).toContainText('is not platform revenue');
  await expect(revenue.getByRole('link', { name: 'Platform fee' })).toHaveAttribute('href', '/admin/platform-fee');

  // 3 · Legacy / Historical, with the old ledger still there.
  const legacy = page.getByTestId('admin-legacy-settlements');
  await expect(legacy.getByRole('heading', { name: 'Legacy / Historical Settlements' })).toBeVisible();
  await expect(legacy).toContainText(
    'These records belong to older payment flows and do not apply to Cashfree Easy Split sales.',
  );
  for (const label of ['On hold', 'Payable', 'Paying out', 'Paid', 'Product commission']) {
    await expect(legacy.locator('dt', { hasText: new RegExp(`^${label}$`) }).first()).toBeVisible();
  }
  await expect(legacy.getByRole('heading', { name: 'Seller balances' })).toBeVisible();

  await expect(page.getByTestId('admin-affiliate-payouts')).toContainText('not platform revenue');
  page.expectClean();
});

test('the money pages beside it still open', async ({ page, signIn }) => {
  await signIn('admin');
  for (const [path, heading] of [
    ['/admin/platform-fee', /platform fee/i],
    ['/admin/payments', /payments/i],
    ['/admin/payouts', /payouts/i],
    ['/admin/reconciliation', /reconciliation/i],
  ]) {
    await page.goto(path);
    await settled(page);
    await expect(main(page).getByRole('heading', { level: 1, name: heading }), path).toBeVisible();
  }
});
