import { describe, it, expect } from 'vitest';
import {
  SPLIT_REFUSAL,
  allocateRefund,
  computeSplitPlan,
  providerSplits,
} from '../../src/services/easySplit/splitPlan.js';

/**
 * CASHFREE EASY SPLIT PLAN — the arithmetic, alone.
 *
 * Every figure is integer paise. The plan must reconcile EXACTLY:
 *   Σ vendor amounts + platform (affiliate) = payment amount = grand total,
 * with a product commission of 0.
 */

const S1 = '6500000000000000000000a1';
const S2 = '6500000000000000000000a2';
const S3 = '6500000000000000000000a3';
const vendorIds = new Map([
  [S1, `vtv_${S1}`],
  [S2, `vtv_${S2}`],
  [S3, `vtv_${S3}`],
]);

const line = (seller, lineSubtotal, taxAmount = 0, quantity = 1) => ({ seller, quantity, lineSubtotal, taxAmount });

function orderOf(items, { delivery = [], discountTotal = 0, deliveryBySeller } = {}) {
  const subtotal = items.reduce((sum, item) => sum + item.lineSubtotal, 0);
  const taxTotal = items.reduce((sum, item) => sum + item.taxAmount, 0);
  const deliveryTotal = delivery.reduce((sum, entry) => sum + entry.amount, 0);
  return {
    _id: 'order-1',
    items,
    deliveryBySeller: deliveryBySeller ?? (delivery.length ? delivery : undefined),
    totals: {
      subtotal,
      taxTotal,
      deliveryTotal,
      discountTotal,
      grandTotal: subtotal + taxTotal + deliveryTotal - discountTotal,
    },
  };
}

const plan = (order, affiliate = null, ids = vendorIds) =>
  computeSplitPlan({ order, amount: order.totals.grandTotal, vendorIds: ids, affiliate });

const reconciles = (result) =>
  result.vendors.reduce((sum, vendor) => sum + vendor.amount, 0) + result.platformAmount === result.total;

const refusedWith = (fn, code) => {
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

describe('single vendor', () => {
  it('sends the whole payment to the one vendor, with no commission', () => {
    const order = orderOf([line(S1, 500_000)]);
    const result = plan(order);

    expect(result.vendors).toHaveLength(1);
    expect(result.vendors[0]).toMatchObject({
      seller: S1,
      cashfreeVendorId: `vtv_${S1}`,
      goods: 500_000,
      amount: 500_000,
    });
    expect(result.productCommission).toBe(0);
    expect(result.platformAmount).toBe(0);
    expect(result.total).toBe(500_000);
    expect(reconciles(result)).toBe(true);
    expect(providerSplits(result)).toEqual([{ vendorId: `vtv_${S1}`, amount: 500_000 }]);
  });
});

describe('two vendors (the ₹5,000 + ₹3,000 example)', () => {
  it('pays each vendor exactly their goods and the platform ₹0', () => {
    const order = orderOf([line(S1, 500_000), line(S2, 300_000)]);
    const result = plan(order);

    expect(result.total).toBe(800_000);
    expect(result.vendors.map((vendor) => [vendor.seller, vendor.amount])).toEqual([
      [S1, 500_000],
      [S2, 300_000],
    ]);
    expect(result.platformAmount).toBe(0);
    expect(result.productCommission).toBe(0);
    expect(reconciles(result)).toBe(true);
  });
});

describe('several vendors, several lines each', () => {
  it('groups lines by vendor and reconciles to the paise', () => {
    const order = orderOf([
      line(S1, 100_001, 18_000),
      line(S2, 250_000, 0),
      line(S1, 33_333, 6_000),
      line(S3, 7, 1),
    ]);
    const result = plan(order);

    expect(result.vendors.map((vendor) => vendor.seller)).toEqual([S1, S2, S3]);
    expect(result.vendors[0]).toMatchObject({ goods: 133_334, tax: 24_000, amount: 157_334 });
    expect(result.vendors[1]).toMatchObject({ goods: 250_000, tax: 0, amount: 250_000 });
    expect(result.vendors[2]).toMatchObject({ goods: 7, tax: 1, amount: 8 });
    expect(reconciles(result)).toBe(true);
  });
});

describe('delivery', () => {
  it("pays each vendor their own delivery charge from the checkout snapshot", () => {
    const order = orderOf([line(S1, 500_000), line(S2, 300_000)], {
      delivery: [
        { seller: S1, amount: 0 }, // waived: over the free-delivery threshold
        { seller: S2, amount: 4_900 },
      ],
    });
    const result = plan(order);

    expect(result.vendors[0]).toMatchObject({ delivery: 0, amount: 500_000 });
    expect(result.vendors[1]).toMatchObject({ delivery: 4_900, amount: 304_900 });
    expect(result.total).toBe(804_900);
    expect(reconciles(result)).toBe(true);
  });

  it('gives a one-vendor order without a snapshot its whole delivery charge', () => {
    const order = orderOf([line(S1, 100_000)]);
    order.totals.deliveryTotal = 5_000;
    order.totals.grandTotal = 105_000;
    const result = plan(order);
    expect(result.vendors[0]).toMatchObject({ delivery: 5_000, amount: 105_000 });
  });

  it('refuses a multi-vendor delivery charge it cannot attribute', () => {
    const order = orderOf([line(S1, 100_000), line(S2, 100_000)]);
    order.totals.deliveryTotal = 5_000;
    order.totals.grandTotal = 205_000;
    refusedWith(() => plan(order), SPLIT_REFUSAL.DELIVERY_UNALLOCATED);
  });

  it('refuses a snapshot that does not add up to the delivery total', () => {
    const order = orderOf([line(S1, 100_000), line(S2, 100_000)], {
      delivery: [{ seller: S1, amount: 1_000 }],
    });
    order.totals.deliveryTotal = 2_000;
    order.totals.grandTotal = 202_000;
    refusedWith(() => plan(order), SPLIT_REFUSAL.DELIVERY_UNALLOCATED);
  });

  it('refuses a snapshot naming a seller who has no lines', () => {
    const order = orderOf([line(S1, 100_000)], { delivery: [{ seller: S2, amount: 1_000 }] });
    refusedWith(() => plan(order), SPLIT_REFUSAL.DELIVERY_UNALLOCATED);
  });
});

describe('tax', () => {
  it("passes each vendor's own line tax to that vendor", () => {
    const order = orderOf([line(S1, 500_000, 90_000), line(S2, 300_000, 15_000)]);
    const result = plan(order);
    expect(result.vendors[0]).toMatchObject({ tax: 90_000, amount: 590_000 });
    expect(result.vendors[1]).toMatchObject({ tax: 15_000, amount: 315_000 });
    expect(result.total).toBe(905_000);
    expect(reconciles(result)).toBe(true);
  });
});

describe('affiliate commission', () => {
  const affiliate = (amount) => ({
    affiliate: '6500000000000000000000f1',
    rateBasisPoints: 500,
    basisAmount: 800_000,
    amount,
  });

  it('deducts it from the vendors by goods and keeps only it with the platform', () => {
    const order = orderOf([line(S1, 500_000, 90_000), line(S2, 300_000)], {
      delivery: [
        { seller: S1, amount: 0 },
        { seller: S2, amount: 4_900 },
      ],
    });
    // 5% of ₹8,000 goods = ₹400, split 5:3 by goods.
    const result = plan(order, affiliate(40_000));

    expect(result.vendors[0]).toMatchObject({ affiliateDeduction: 25_000, amount: 500_000 + 90_000 - 25_000 });
    expect(result.vendors[1]).toMatchObject({ affiliateDeduction: 15_000, amount: 300_000 + 4_900 - 15_000 });
    expect(result.platformAmount).toBe(40_000);
    expect(result.productCommission).toBe(0);
    expect(result.affiliate).toMatchObject({ amount: 40_000, rateBasisPoints: 500 });
    expect(reconciles(result)).toBe(true);
  });

  it('records no affiliate when there is none', () => {
    const result = plan(orderOf([line(S1, 100_000)]));
    expect(result.affiliate).toBeNull();
    expect(result.vendors[0].affiliateDeduction).toBe(0);
  });
});

describe('zero platform commission', () => {
  it('never carries a product commission, whatever the order', () => {
    const orders = [
      orderOf([line(S1, 1)]),
      orderOf([line(S1, 999_999, 179_999), line(S2, 1, 0), line(S3, 12_345, 2_222)]),
    ];
    for (const order of orders) {
      const result = plan(order);
      expect(result.productCommission).toBe(0);
      expect(result.platformAmount).toBe(0);
      expect(result.vendors.reduce((sum, vendor) => sum + vendor.amount, 0)).toBe(order.totals.grandTotal);
    }
  });
});

describe('ineligible vendor', () => {
  it('refuses the whole order when any vendor is not ACTIVE', () => {
    const order = orderOf([line(S1, 500_000), line(S2, 300_000)]);
    const onlyFirst = new Map([[S1, `vtv_${S1}`]]);
    refusedWith(() => plan(order, null, onlyFirst), SPLIT_REFUSAL.VENDOR_NOT_ACTIVE);
  });
});

describe('rounding', () => {
  it('hands out leftover paise deterministically and still reconciles', () => {
    // ₹1.00 of commission over three equal vendors: 34 + 33 + 33.
    const order = orderOf([line(S1, 10_000), line(S2, 10_000), line(S3, 10_000)]);
    const first = plan(order, { affiliate: 'a'.repeat(24), rateBasisPoints: 33, basisAmount: 30_000, amount: 100 });
    const second = plan(order, { affiliate: 'a'.repeat(24), rateBasisPoints: 33, basisAmount: 30_000, amount: 100 });

    expect(first.vendors.map((vendor) => vendor.affiliateDeduction)).toEqual([34, 33, 33]);
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(reconciles(first)).toBe(true);
  });

  it('allocates an order-level discount by goods and reconciles', () => {
    const order = orderOf([line(S1, 60_001), line(S2, 39_999)], { discountTotal: 10_001 });
    const result = plan(order);
    expect(result.vendors[0].discount + result.vendors[1].discount).toBe(10_001);
    expect(reconciles(result)).toBe(true);
  });

  it('refuses a payment amount that is not the order total', () => {
    const order = orderOf([line(S1, 100_000)]);
    refusedWith(
      () => computeSplitPlan({ order, amount: 99_999, vendorIds }),
      SPLIT_REFUSAL.NOT_RECONCILED,
    );
  });
});

describe('refund allocation', () => {
  const twoVendors = () =>
    plan(
      orderOf([line(S1, 500_000), line(S2, 300_000)], {
        delivery: [
          { seller: S1, amount: 0 },
          { seller: S2, amount: 4_900 },
        ],
      }),
      { affiliate: 'a'.repeat(24), rateBasisPoints: 500, basisAmount: 800_000, amount: 40_000 },
    );

  it('a full refund takes back exactly what each party received', () => {
    const result = twoVendors();
    const refund = allocateRefund(result, { amount: result.total });
    expect(refund.vendors.map((part) => part.amount)).toEqual(result.vendors.map((vendor) => vendor.amount));
    expect(refund.platformAmount).toBe(result.platformAmount);
  });

  it('partial refunds in any number of parts add up to each exact share', () => {
    const result = twoVendors();
    const priorRefunds = [];
    for (const amount of [1, 333_333, 99_999, result.total - 1 - 333_333 - 99_999]) {
      const refund = allocateRefund(result, { priorRefunds, amount });
      const vendorSum = refund.vendors.reduce((sum, part) => sum + part.amount, 0);
      expect(vendorSum + refund.platformAmount).toBe(amount);
      priorRefunds.push({ status: 'COMPLETED', amount, splits: refund.vendors, platformAmount: refund.platformAmount });
    }

    const takenFrom = (seller) =>
      priorRefunds.flatMap((entry) => entry.splits).filter((part) => part.seller === seller).reduce((s, p) => s + p.amount, 0);
    expect(takenFrom(S1)).toBe(result.vendors[0].amount);
    expect(takenFrom(S2)).toBe(result.vendors[1].amount);
    expect(priorRefunds.reduce((sum, entry) => sum + entry.platformAmount, 0)).toBe(result.platformAmount);
  });

  it('ignores failed refunds and counts pending ones', () => {
    const result = twoVendors();
    const failed = { status: 'FAILED', amount: 100_000, splits: [{ seller: S1, amount: 100_000 }], platformAmount: 0 };
    const pending = allocateRefund(result, { amount: 200_000 });
    const priorRefunds = [
      failed,
      { status: 'PENDING', amount: 200_000, splits: pending.vendors, platformAmount: pending.platformAmount },
    ];
    const rest = allocateRefund(result, { priorRefunds, amount: result.total - 200_000 });
    const s1Total =
      pending.vendors.find((part) => part.seller === S1).amount + rest.vendors.find((part) => part.seller === S1).amount;
    expect(s1Total).toBe(result.vendors[0].amount);
  });

  it('accounts for a refund made outside the platform (no allocation recorded)', () => {
    const result = twoVendors();
    const priorRefunds = [{ status: 'COMPLETED', amount: 100_000 }];
    const rest = allocateRefund(result, { priorRefunds, amount: result.total - 100_000 });
    const vendorSum = rest.vendors.reduce((sum, part) => sum + part.amount, 0);
    expect(vendorSum + rest.platformAmount).toBe(result.total - 100_000);
    rest.vendors.forEach((part, index) => expect(part.amount).toBeLessThanOrEqual(result.vendors[index].amount));
  });

  it('refuses a refund larger than what remains', () => {
    const result = twoVendors();
    expect(() =>
      allocateRefund(result, {
        priorRefunds: [{ status: 'COMPLETED', amount: result.total, splits: [], platformAmount: 0 }],
        amount: 1,
      }),
    ).toThrow();
  });

  it('leaves out vendors with a zero part', () => {
    const result = plan(orderOf([line(S1, 999_999), line(S2, 1)]));
    const refund = allocateRefund(result, { amount: 1 });
    expect(refund.vendors).toEqual([{ seller: S1, cashfreeVendorId: `vtv_${S1}`, amount: 1 }]);
  });
});
