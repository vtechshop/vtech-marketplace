import { describe, it, expect, vi, afterEach } from 'vitest';
import { computeSplitPlan, SPLIT_REFUSAL } from '../../src/services/easySplit/splitPlan.js';
import { combineCheckoutSplits } from '../../src/services/easySplitOrder.service.js';
import cashfree from '../../src/services/payment/providers/cashfree.provider.js';

/**
 * A MULTI-SELLER CHECKOUT'S ONE CASHFREE REQUEST — the arithmetic, alone.
 *
 * Each order of a checkout holds one seller's goods and gets its own plan;
 * `combineCheckoutSplits` turns those plans into the one `order_splits` list,
 * and must reconcile EXACTLY: Σ vendor amounts + Σ affiliate (platform) parts
 * = the group's amount, with no product commission and no vendor twice.
 */

const S1 = '6500000000000000000000b1';
const S2 = '6500000000000000000000b2';
const S3 = '6500000000000000000000b3';
const vendorIds = new Map([
  [S1, `vtv_${S1}`],
  [S2, `vtv_${S2}`],
  [S3, `vtv_${S3}`],
]);

/** One seller's order: its goods, its tax, its own delivery charge. */
function sellerOrder(seller, { goods, tax = 0, delivery = 0 }) {
  return {
    _id: `order-${seller}`,
    items: [{ seller, quantity: 1, lineSubtotal: goods, taxAmount: tax }],
    deliveryBySeller: [{ seller, amount: delivery }],
    totals: {
      subtotal: goods,
      taxTotal: tax,
      deliveryTotal: delivery,
      discountTotal: 0,
      grandTotal: goods + tax + delivery,
    },
  };
}

const affiliateAt = (rateBasisPoints, basisAmount) => ({
  affiliate: '6500000000000000000000ff',
  referral: '6500000000000000000000fe',
  rateBasisPoints,
  basisAmount,
  // HALF_UP, as commission.lockForPayment rounds.
  amount: Math.floor((basisAmount * rateBasisPoints + 5_000) / 10_000),
});

const planOf = (order, affiliate = null, ids = vendorIds) =>
  computeSplitPlan({ order, amount: order.totals.grandTotal, vendorIds: ids, affiliate });

const totalOf = (orders) => orders.reduce((sum, order) => sum + order.totals.grandTotal, 0);

const refused = (fn, code) => {
  let error;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error, 'expected a refusal').toBeDefined();
  expect(error.statusCode).toBe(409);
  expect(error.errors?.[0]?.message).toBe(code);
};

describe('combining a checkout’s plans', () => {
  it('sends each vendor its own order’s whole amount, and nothing to the platform without an affiliate', () => {
    const orders = [
      sellerOrder(S1, { goods: 45_800, tax: 8_244, delivery: 4_000 }),
      sellerOrder(S2, { goods: 22_900, tax: 4_122, delivery: 2_500 }),
      sellerOrder(S3, { goods: 99_900, tax: 17_982, delivery: 0 }),
    ];
    const { splits, summary } = combineCheckoutSplits(orders.map((order) => planOf(order)), totalOf(orders));

    expect(splits).toEqual(orders.map((order) => ({ vendorId: `vtv_${order.items[0].seller}`, amount: order.totals.grandTotal })));
    expect(summary).toMatchObject({
      settledBy: 'CASHFREE_EASY_SPLIT',
      productCommission: 0,
      platformAmount: 0,
      total: totalOf(orders),
    });
    expect(summary.vendors.map((vendor) => vendor.cashfreeVendorId)).toEqual([`vtv_${S1}`, `vtv_${S2}`, `vtv_${S3}`]);
  });

  it('reconciles to the paisa across three vendors with an affiliate, at awkward amounts', () => {
    for (const [goods1, goods2, goods3, rate] of [
      [33_333, 66_667, 10_001, 750],
      [1, 2, 3, 333],
      [99_999, 1_005, 50_005, 1_250],
    ]) {
      const orders = [
        sellerOrder(S1, { goods: goods1, tax: Math.round(goods1 * 0.05), delivery: 999 }),
        sellerOrder(S2, { goods: goods2, tax: Math.round(goods2 * 0.12), delivery: 1 }),
        sellerOrder(S3, { goods: goods3, tax: Math.round(goods3 * 0.18), delivery: 0 }),
      ];
      const plans = orders.map((order) => planOf(order, affiliateAt(rate, order.totals.subtotal)));
      const total = totalOf(orders);
      const { splits, summary } = combineCheckoutSplits(plans, total);

      const vendorTotal = splits.reduce((sum, split) => sum + split.amount, 0);
      const affiliateTotal = plans.reduce((sum, plan) => sum + (plan.affiliate?.amount ?? 0), 0);
      expect(summary.platformAmount).toBe(affiliateTotal);
      expect(vendorTotal + summary.platformAmount).toBe(total);
      expect(summary.productCommission).toBe(0);
      splits.forEach((split, index) => {
        expect(split.amount).toBe(orders[index].totals.grandTotal - (plans[index].affiliate?.amount ?? 0));
        expect(Number.isInteger(split.amount)).toBe(true);
      });
    }
  });

  it('gives the same fingerprint for the same plans, and a different one when a figure changes', () => {
    const orders = [sellerOrder(S1, { goods: 10_000 }), sellerOrder(S2, { goods: 20_000 })];
    const a = combineCheckoutSplits(orders.map((order) => planOf(order)), totalOf(orders));
    const b = combineCheckoutSplits(orders.map((order) => planOf(order)), totalOf(orders));
    expect(a.summary.fingerprint).toBe(b.summary.fingerprint);

    const changed = [sellerOrder(S1, { goods: 10_001 }), sellerOrder(S2, { goods: 20_000 })];
    const c = combineCheckoutSplits(changed.map((order) => planOf(order)), totalOf(changed));
    expect(c.summary.fingerprint).not.toBe(a.summary.fingerprint);
  });

  it('refuses a vendor who appears in two orders of one checkout', () => {
    const orders = [sellerOrder(S1, { goods: 10_000 }), sellerOrder(S1, { goods: 20_000 })];
    refused(
      () => combineCheckoutSplits(orders.map((order) => planOf(order)), totalOf(orders)),
      SPLIT_REFUSAL.NOT_RECONCILED,
    );
  });

  it('refuses plans that do not add up to what the gateway is asked for', () => {
    const orders = [sellerOrder(S1, { goods: 10_000 }), sellerOrder(S2, { goods: 20_000 })];
    const plans = orders.map((order) => planOf(order));
    refused(() => combineCheckoutSplits(plans, totalOf(orders) + 1), SPLIT_REFUSAL.NOT_RECONCILED);
    refused(() => combineCheckoutSplits(plans, totalOf(orders) - 1), SPLIT_REFUSAL.NOT_RECONCILED);
  });

  it('refuses a plan that does not split to its own total', () => {
    const order = sellerOrder(S1, { goods: 10_000 });
    const plan = planOf(order);
    const tampered = { ...plan, vendors: [{ ...plan.vendors[0], amount: plan.vendors[0].amount - 1 }] };
    refused(() => combineCheckoutSplits([tampered], order.totals.grandTotal), SPLIT_REFUSAL.NOT_RECONCILED);
  });

  it('never carries a product commission', () => {
    const order = sellerOrder(S1, { goods: 10_000 });
    const plan = { ...planOf(order), productCommission: 1 };
    expect(() => combineCheckoutSplits([plan], order.totals.grandTotal)).toThrow(/product commission/);
  });

  it('needs at least one plan', () => {
    expect(() => combineCheckoutSplits([], 0)).toThrow();
  });
});

/* ========================================================================== *
 * Where Cashfree sends the buyer back
 * ========================================================================== */

const PAYMENT_ID = '65f0c0ffee0c0ffee0c0ffb1';
const ORDER_ID = `vt_${PAYMENT_ID}`;
const payment = { _id: PAYMENT_ID, order: '65f0c0ffee0c0ffee0c0ffb2', customer: '65f0c0ffee0c0ffee0c0ffb3', amount: 800_000, currency: 'INR' };
const customer = { firstName: 'Asha', lastName: 'Rao', email: 'asha@example.test', phone: '9876543210' };

afterEach(() => vi.restoreAllMocks());

describe('the Cashfree return path', () => {
  const opened = () =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ order_id: ORDER_ID, order_amount: 8000, payment_session_id: 'session_x' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));

  it('uses the explicit path when one is given (a checkout’s own payment page)', async () => {
    const fetch = opened();
    await cashfree.createPayment({
      payment,
      order: { _id: 'chk1', orderNumber: 'CHK-1', returnPath: '/checkouts/65f0c0ffee0c0ffee0c0ffb9/pay' },
      customer,
    });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.order_meta.return_url).toBe('http://localhost:5173/checkouts/65f0c0ffee0c0ffee0c0ffb9/pay');
  });

  it('keeps the order’s own payment page when no path is given', async () => {
    const fetch = opened();
    await cashfree.createPayment({ payment, order: { _id: 'ord1', orderNumber: 'ORD-1' }, customer });
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.order_meta.return_url).toBe('http://localhost:5173/orders/ord1/pay');
  });

  it('refuses anything but a plain path on this site, before calling Cashfree', async () => {
    const fetch = opened();
    for (const returnPath of ['//evil.example/pay', 'https://evil.example', '/checkouts/1/pay?x=1', '/a/../b', 'checkouts/1', '/a#b', 7]) {
      // eslint-disable-next-line no-await-in-loop
      await expect(
        cashfree.createPayment({ payment, order: { _id: 'chk1', returnPath }, customer }),
      ).rejects.toThrow(/plain path/);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
