/**
 * Money.
 *
 * THE RULE: every monetary value in this system — price, MRP, discount, tax,
 * shipping, commission, settlement, refund, payout — is stored and computed as
 * an INTEGER NUMBER OF MINOR UNITS. For INR that is paise. Never rupees, never
 * a float, never a string, at any layer.
 *
 * Why this is not negotiable
 * --------------------------
 * IEEE-754 cannot represent 0.1 exactly. `0.1 + 0.2 === 0.30000000000000004`.
 * A commission percentage applied to a float price compounds that error across
 * every order, and settlement drifts by paise, then rupees. The error cannot be
 * corrected retroactively without re-deriving every historical record, because
 * the wrong value is what got paid out.
 *
 * Storage type
 * ------------
 * Plain `Number`, validated as an integer — not Mongoose's Int32, whose ceiling
 * is 2,147,483,647 paise (about ₹21.4 million). A single bulk wholesale order
 * can exceed that. A JS double represents integers exactly up to 2^53, i.e.
 * ~₹90,071,992,547,409 — far beyond any order this platform will see.
 *
 * Rates
 * -----
 * Commission and tax rates are stored as INTEGER BASIS POINTS, never percent
 * floats. 8% = 800 bp. 2.5% = 250 bp. This keeps rate arithmetic exact too.
 */

/** Supported currencies. `minorUnits` is how many minor units make one major. */
export const CURRENCIES = Object.freeze({
  INR: Object.freeze({ code: 'INR', minorUnits: 100, symbol: '₹', decimals: 2 }),
});

export const DEFAULT_CURRENCY = 'INR';

/** One hundred percent, expressed in basis points. */
export const BASIS_POINTS_SCALE = 10_000;

export const ROUNDING = Object.freeze({
  HALF_UP: 'HALF_UP',
  HALF_EVEN: 'HALF_EVEN',
  FLOOR: 'FLOOR',
  CEIL: 'CEIL',
});

function currencyOf(code) {
  const currency = CURRENCIES[code];
  if (!currency) throw new TypeError(`Unsupported currency: ${code}`);
  return currency;
}

/** Throws unless `value` is a safe integer — the guard behind every operation. */
export function assertMinor(value, label = 'amount') {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`${label} must be an integer number of minor units, received: ${value}`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} exceeds the safe integer range: ${value}`);
  }
  return value;
}

function applyRounding(value, mode) {
  switch (mode) {
    case ROUNDING.FLOOR:
      return Math.floor(value);
    case ROUNDING.CEIL:
      return Math.ceil(value);
    case ROUNDING.HALF_EVEN: {
      const floor = Math.floor(value);
      const diff = value - floor;
      if (diff > 0.5) return floor + 1;
      if (diff < 0.5) return floor;
      return floor % 2 === 0 ? floor : floor + 1;
    }
    case ROUNDING.HALF_UP:
    default:
      // Math.round is half-up for positives but half-DOWN in magnitude for
      // negatives (-2.5 -> -2). Refunds are negative, so normalise explicitly.
      return value < 0 ? -Math.round(-value) : Math.round(value);
  }
}

/**
 * Parse a human-entered major-unit amount into minor units.
 * Accepts a number or a string; a string is parsed digit-wise so the value
 * never passes through a float.
 *
 *   toMinor('210.50') -> 21050
 *   toMinor('1,999')  -> 199900
 */
export function toMinor(major, currencyCode = DEFAULT_CURRENCY) {
  const { decimals } = currencyOf(currencyCode);

  if (typeof major === 'number') {
    if (!Number.isFinite(major)) throw new TypeError(`Invalid amount: ${major}`);
    // Round-trip through a fixed-decimal string so the float never reaches the
    // multiplication directly.
    return toMinor(major.toFixed(decimals), currencyCode);
  }

  if (typeof major !== 'string') throw new TypeError(`Invalid amount: ${major}`);

  const cleaned = major.trim().replace(/,/g, '').replace(/\s/g, '');
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (!match[2] && !match[3])) throw new TypeError(`Invalid amount: ${major}`);

  const [, sign, whole = '', fraction = ''] = match;
  const paddedFraction = fraction.padEnd(decimals, '0');

  if (paddedFraction.length > decimals) {
    throw new RangeError(
      `${major} has more than ${decimals} decimal places, which ${currencyCode} cannot represent`,
    );
  }

  const digits = `${whole || '0'}${paddedFraction}`;
  const value = Number(digits);
  assertMinor(value, 'amount');
  return sign === '-' ? -value : value;
}

/**
 * Render minor units as a plain major-unit string. Returns a STRING, never a
 * float, so the value cannot silently re-enter float arithmetic.
 *
 *   fromMinor(21050) -> '210.50'
 */
export function fromMinor(minor, currencyCode = DEFAULT_CURRENCY) {
  assertMinor(minor);
  const { decimals, minorUnits } = currencyOf(currencyCode);

  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / minorUnits);
  const fraction = absolute % minorUnits;

  const body = decimals === 0 ? `${whole}` : `${whole}.${String(fraction).padStart(decimals, '0')}`;
  return negative ? `-${body}` : body;
}

/** Display string with symbol and locale grouping. Presentation only. */
export function formatMoney(minor, currencyCode = DEFAULT_CURRENCY) {
  assertMinor(minor);
  const { symbol, decimals, minorUnits } = currencyOf(currencyCode);

  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / minorUnits);
  const fraction = absolute % minorUnits;

  const grouped = whole.toLocaleString('en-IN');
  const body =
    decimals === 0 ? grouped : `${grouped}.${String(fraction).padStart(decimals, '0')}`;

  return `${negative ? '-' : ''}${symbol}${body}`;
}

export function addMoney(...amounts) {
  return amounts.reduce((total, amount) => {
    assertMinor(amount);
    return assertMinor(total + amount, 'sum');
  }, 0);
}

export function subtractMoney(minuend, subtrahend) {
  assertMinor(minuend);
  assertMinor(subtrahend);
  return assertMinor(minuend - subtrahend, 'difference');
}

/** Line total. Quantity must be a non-negative integer. */
export function multiplyByQuantity(unitPriceMinor, quantity) {
  assertMinor(unitPriceMinor, 'unitPrice');
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new TypeError(`quantity must be a non-negative integer, received: ${quantity}`);
  }
  return assertMinor(unitPriceMinor * quantity, 'line total');
}

/**
 * Apply a rate expressed in BASIS POINTS. This is how commission and tax are
 * computed — never `amount * 0.08`.
 *
 *   applyRate(21050, 800) -> 1684   // 8% of ₹210.50 = ₹16.84
 */
export function applyRate(amountMinor, rateBasisPoints, { rounding = ROUNDING.HALF_UP } = {}) {
  assertMinor(amountMinor);
  if (!Number.isInteger(rateBasisPoints)) {
    throw new TypeError(`rate must be integer basis points, received: ${rateBasisPoints}`);
  }
  const exact = (amountMinor * rateBasisPoints) / BASIS_POINTS_SCALE;
  return assertMinor(applyRounding(exact, rounding), 'rate result');
}

/** Percent helper for humans writing rules: percentToBasisPoints(2.5) -> 250 */
export function percentToBasisPoints(percent) {
  if (typeof percent !== 'number' || !Number.isFinite(percent)) {
    throw new TypeError(`Invalid percent: ${percent}`);
  }
  const bp = Math.round(percent * 100);
  if (Math.abs(bp - percent * 100) > 1e-6) {
    throw new RangeError(`${percent}% cannot be represented exactly in basis points`);
  }
  return bp;
}

export function basisPointsToPercent(bp) {
  if (!Number.isInteger(bp)) throw new TypeError(`Invalid basis points: ${bp}`);
  return bp / 100;
}

/**
 * Split an amount across weights so the parts sum EXACTLY to the original.
 *
 * Rounding each share independently loses or invents paise. This distributes
 * the remainder one minor unit at a time to the largest fractional parts, which
 * is what keeps a settlement breakdown reconciling against its total.
 *
 *   allocate(10000, [1, 1, 1]) -> [3334, 3333, 3333]
 */
export function allocate(amountMinor, weights) {
  assertMinor(amountMinor);
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new TypeError('weights must be a non-empty array');
  }
  if (weights.some((weight) => typeof weight !== 'number' || weight < 0 || !Number.isFinite(weight))) {
    throw new TypeError('weights must be non-negative finite numbers');
  }

  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight === 0) throw new RangeError('weights must not sum to zero');

  const sign = amountMinor < 0 ? -1 : 1;
  const absolute = Math.abs(amountMinor);

  const exact = weights.map((weight) => (absolute * weight) / totalWeight);
  const floors = exact.map((value) => Math.floor(value));
  let remainder = absolute - floors.reduce((sum, value) => sum + value, 0);

  // Hand the leftover units to the largest fractional remainders first.
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

  const result = [...floors];
  for (let i = 0; remainder > 0; i += 1, remainder -= 1) {
    result[order[i % order.length].index] += 1;
  }

  return result.map((value) => value * sign);
}

/**
 * Reusable Mongoose field definition for a money column.
 *
 *   price: moneyField({ required: true })
 *
 * The integer validator is the enforcement point: a float can never be
 * persisted, even by a service that forgot the convention.
 */
export function moneyField({ required = false, min = 0, default: defaultValue } = {}) {
  const field = {
    type: Number,
    required,
    validate: {
      validator: Number.isInteger,
      message: '{PATH} must be an integer number of minor units (paise), not a decimal',
    },
  };
  if (min !== null && min !== undefined) field.min = min;
  if (defaultValue !== undefined) field.default = defaultValue;
  return field;
}

/** Reusable Mongoose field for a rate stored in basis points. */
export function basisPointsField({ required = false, default: defaultValue } = {}) {
  const field = {
    type: Number,
    required,
    min: 0,
    max: BASIS_POINTS_SCALE,
    validate: {
      validator: Number.isInteger,
      message: '{PATH} must be integer basis points (800 = 8%), not a percentage',
    },
  };
  if (defaultValue !== undefined) field.default = defaultValue;
  return field;
}

export default {
  CURRENCIES,
  DEFAULT_CURRENCY,
  BASIS_POINTS_SCALE,
  ROUNDING,
  assertMinor,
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
  moneyField,
  basisPointsField,
};
