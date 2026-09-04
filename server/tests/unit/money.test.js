import { describe, it, expect } from 'vitest';
import {
  toMinor,
  fromMinor,
  formatMoney,
  addMoney,
  subtractMoney,
  multiplyByQuantity,
  applyRate,
  percentToBasisPoints,
  basisPointsToPercent,
  allocate,
  assertMinor,
  ROUNDING,
} from '../../src/utils/money.js';

describe('money: the float problem this module exists to prevent', () => {
  it('demonstrates why floats are banned for money', () => {
    // The bug we are designing against.
    expect(0.1 + 0.2).not.toBe(0.3);
    // The same amounts in paise are exact.
    expect(addMoney(toMinor('0.10'), toMinor('0.20'))).toBe(toMinor('0.30'));
  });

  it('sums a long list of awkward amounts without drift', () => {
    const amounts = Array.from({ length: 1000 }, () => toMinor('0.07'));
    expect(addMoney(...amounts)).toBe(7000); // exactly ₹70.00
  });
});

describe('toMinor', () => {
  it('parses decimal strings to paise', () => {
    expect(toMinor('210.50')).toBe(21050);
    expect(toMinor('0.01')).toBe(1);
    expect(toMinor('1999')).toBe(199900);
    expect(toMinor('.5')).toBe(50);
  });

  it('accepts grouped input from a form field', () => {
    expect(toMinor('1,99,999.99')).toBe(19999999);
  });

  it('handles negative amounts for refunds', () => {
    expect(toMinor('-45.25')).toBe(-4525);
  });

  it('accepts numbers without letting the float reach the multiplication', () => {
    expect(toMinor(210.5)).toBe(21050);
    // 8.7 * 100 is 869.9999... in IEEE-754; the string path avoids that.
    expect(toMinor(8.7)).toBe(870);
    expect(toMinor(1.005)).toBe(100); // toFixed(2) rounds to 1.00
  });

  it('rejects values it cannot represent exactly', () => {
    expect(() => toMinor('10.999')).toThrow(RangeError);
    expect(() => toMinor('abc')).toThrow(TypeError);
    expect(() => toMinor('')).toThrow(TypeError);
    expect(() => toMinor(Number.NaN)).toThrow(TypeError);
  });
});

describe('fromMinor / formatMoney', () => {
  it('renders paise as a major-unit string, never a float', () => {
    expect(fromMinor(21050)).toBe('210.50');
    expect(fromMinor(1)).toBe('0.01');
    expect(fromMinor(0)).toBe('0.00');
    expect(fromMinor(-4525)).toBe('-45.25');
    expect(typeof fromMinor(21050)).toBe('string');
  });

  it('round-trips exactly', () => {
    for (const value of ['0.01', '1.00', '210.50', '99999.99', '-45.25']) {
      expect(fromMinor(toMinor(value))).toBe(value === '1.00' ? '1.00' : value);
    }
  });

  it('formats with the Indian grouping convention', () => {
    expect(formatMoney(19999999)).toBe('₹1,99,999.99');
    expect(formatMoney(-4525)).toBe('-₹45.25');
  });
});

describe('assertMinor', () => {
  it('rejects the decimals this system must never store', () => {
    expect(() => assertMinor(210.5)).toThrow(TypeError);
    expect(() => assertMinor('21050')).toThrow(TypeError);
    expect(() => assertMinor(Number.MAX_SAFE_INTEGER + 2)).toThrow();
    expect(assertMinor(21050)).toBe(21050);
  });
});

describe('arithmetic', () => {
  it('adds, subtracts and multiplies by quantity', () => {
    expect(addMoney(21050, 4000)).toBe(25050);
    expect(subtractMoney(25050, 4000)).toBe(21050);
    expect(multiplyByQuantity(toMinor('180.00'), 500)).toBe(9_000_000); // ₹90,000
  });

  it('refuses a fractional quantity', () => {
    expect(() => multiplyByQuantity(1000, 2.5)).toThrow(TypeError);
    expect(() => multiplyByQuantity(1000, -1)).toThrow(TypeError);
  });
});

describe('applyRate — commission and tax', () => {
  it('applies a basis-point rate, per §45', () => {
    // 8% B2C commission on ₹210.50
    expect(applyRate(21050, 800)).toBe(1684);
    // 3% B2B commission on the same amount
    expect(applyRate(21050, 300)).toBe(632); // 631.5 rounds half-up
  });

  it('rejects a percentage float, which is the mistake it guards against', () => {
    expect(() => applyRate(21050, 0.08)).toThrow(TypeError);
    expect(() => applyRate(21050, 2.5)).toThrow(TypeError);
  });

  it('honours the requested rounding mode', () => {
    expect(applyRate(21050, 300, { rounding: ROUNDING.FLOOR })).toBe(631);
    expect(applyRate(21050, 300, { rounding: ROUNDING.CEIL })).toBe(632);
    expect(applyRate(21050, 300, { rounding: ROUNDING.HALF_UP })).toBe(632);
    expect(applyRate(21050, 300, { rounding: ROUNDING.HALF_EVEN })).toBe(632);
  });

  it('rounds negative amounts by magnitude, so refunds mirror charges', () => {
    expect(applyRate(-21050, 300)).toBe(-632);
    expect(applyRate(21050, 300)).toBe(632);
  });

  it('converts percentages to basis points for rule authoring', () => {
    expect(percentToBasisPoints(8)).toBe(800);
    expect(percentToBasisPoints(2.5)).toBe(250);
    expect(basisPointsToPercent(800)).toBe(8);
    expect(() => percentToBasisPoints(1.005)).toThrow(RangeError);
  });
});

describe('allocate — settlement splits must reconcile exactly', () => {
  it('never loses or invents a paisa', () => {
    expect(allocate(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(allocate(10000, [1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(10000);
  });

  it('splits by weight', () => {
    const parts = allocate(100000, [70, 30]);
    expect(parts).toEqual([70000, 30000]);
  });

  it('reconciles on awkward weights', () => {
    for (const total of [1, 7, 99, 12345, 999999]) {
      const parts = allocate(total, [3, 5, 7, 11]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
    }
  });

  it('handles negative totals for refund splits', () => {
    const parts = allocate(-10000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(-10000);
  });

  it('rejects degenerate weights', () => {
    expect(() => allocate(100, [])).toThrow(TypeError);
    expect(() => allocate(100, [0, 0])).toThrow(RangeError);
    expect(() => allocate(100, [-1, 2])).toThrow(TypeError);
  });
});

describe('a realistic settlement, end to end', () => {
  it('computes a B2B payout with no drift (§45)', () => {
    // 500 units at the ₹180 tier
    const lineTotal = multiplyByQuantity(toMinor('180.00'), 500);
    expect(lineTotal).toBe(9_000_000);

    const shipping = toMinor('2500.00');
    const gross = addMoney(lineTotal, shipping);

    const commission = applyRate(gross, 300); // 3% B2B
    const payable = subtractMoney(gross, commission);

    expect(formatMoney(gross)).toBe('₹92,500.00');
    expect(formatMoney(commission)).toBe('₹2,775.00');
    expect(formatMoney(payable)).toBe('₹89,725.00');
    // The three must reconcile exactly.
    expect(addMoney(payable, commission)).toBe(gross);
  });
});
