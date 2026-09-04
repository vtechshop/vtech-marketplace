/**
 * Money, browser side.
 *
 * Mirror of `server/src/utils/money.js`. Keep the two in sync.
 *
 * The API sends and receives INTEGER MINOR UNITS (paise). This module is the
 * only place the frontend converts between that and something a person reads.
 *
 * The rule, restated for the client
 * ---------------------------------
 * Never do arithmetic on a displayed value. Never send a decimal to the API.
 * A form collects '249.50', `toMinor` turns it into 24950, and that integer is
 * what travels. Totals, discounts, commission and tax are computed by the
 * SERVER — §68.42-43 put every critical calculation in the backend, and money
 * is the clearest case. Anything computed here is for display only and must not
 * be sent back as authoritative.
 */

const MINOR_UNITS = 100;
const DECIMALS = 2;
const SYMBOL = '₹';

export function assertMinor(value, label = 'amount') {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`${label} must be an integer number of paise, received: ${value}`);
  }
  return value;
}

/** Parse what a person typed into paise. Returns null for empty input. */
export function toMinor(input) {
  if (input === null || input === undefined || input === '') return null;

  const cleaned = String(input).trim().replace(/,/g, '').replace(/\s/g, '');
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (!match[2] && !match[3])) return null;

  const [, sign, whole = '', fraction = ''] = match;
  if (fraction.length > DECIMALS) return null;

  const value = Number(`${whole || '0'}${fraction.padEnd(DECIMALS, '0')}`);
  if (!Number.isSafeInteger(value)) return null;

  return sign === '-' ? -value : value;
}

/** Paise to a plain editable string: 24950 -> '249.50' */
export function fromMinor(minor) {
  if (minor === null || minor === undefined) return '';
  assertMinor(minor);

  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / MINOR_UNITS);
  const fraction = String(absolute % MINOR_UNITS).padStart(DECIMALS, '0');

  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

/** Display string with symbol and Indian grouping: 19999999 -> '₹1,99,999.99' */
export function formatMoney(minor, { showSymbol = true, showDecimals = true } = {}) {
  if (minor === null || minor === undefined) return '—';
  assertMinor(minor);

  const negative = minor < 0;
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / MINOR_UNITS);
  const fraction = String(absolute % MINOR_UNITS).padStart(DECIMALS, '0');

  const grouped = whole.toLocaleString('en-IN');
  const body = showDecimals ? `${grouped}.${fraction}` : grouped;

  return `${negative ? '-' : ''}${showSymbol ? SYMBOL : ''}${body}`;
}

/** Compact display for dashboard tiles: 12500000 -> '₹1.25L' */
export function formatCompact(minor) {
  if (minor === null || minor === undefined) return '—';
  assertMinor(minor);

  const rupees = Math.abs(minor) / MINOR_UNITS;
  const sign = minor < 0 ? '-' : '';

  if (rupees >= 10_000_000) return `${sign}${SYMBOL}${(rupees / 10_000_000).toFixed(2)}Cr`;
  if (rupees >= 100_000) return `${sign}${SYMBOL}${(rupees / 100_000).toFixed(2)}L`;
  if (rupees >= 1_000) return `${sign}${SYMBOL}${(rupees / 1_000).toFixed(1)}K`;
  return formatMoney(minor);
}

/** Basis points to a readable percentage: 800 -> '8%' */
export function formatRate(basisPoints) {
  if (basisPoints === null || basisPoints === undefined) return '—';
  const percent = basisPoints / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

export default { toMinor, fromMinor, formatMoney, formatCompact, formatRate, assertMinor };
