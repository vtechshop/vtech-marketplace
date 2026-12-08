/**
 * Money a person TYPES — `client/src/lib/money.js` `toMinor`, `fromMinor` and
 * `formatRate`, which the shared display module (`lib/money.ts`) has no need of.
 *
 * Rupees in the field, integer paise on the wire. Nothing here does arithmetic
 * on an amount: it parses what was typed, or prints what the server sent.
 */

const DECIMALS = 2;

/** Parse what a person typed into paise. Null for empty or unparseable input. */
export function toMinor(input: string | null | undefined): number | null {
  if (input === null || input === undefined || input === '') return null;

  const cleaned = String(input).trim().replace(/,/g, '').replace(/\s/g, '');
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (!match[2] && !match[3])) return null;

  const [, sign, whole = '', fraction = ''] = match;
  // A third decimal place is not money. Refused rather than rounded.
  if (fraction.length > DECIMALS) return null;

  const value = Number(`${whole || '0'}${fraction.padEnd(DECIMALS, '0')}`);
  if (!Number.isSafeInteger(value)) return null;

  return sign === '-' ? -value : value;
}

/** Paise to a plain editable string: 24950 -> '249.50'. Empty for no amount. */
export function fromMinor(minor: number | null | undefined): string {
  if (minor === null || minor === undefined || !Number.isInteger(minor)) return '';

  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(DECIMALS, '0');

  return `${minor < 0 ? '-' : ''}${whole}.${fraction}`;
}

/** Basis points as a percentage: 1800 -> '18%', 550 -> '5.50%'. */
export function formatRate(basisPoints: number | null | undefined): string {
  if (basisPoints === null || basisPoints === undefined) return '—';
  const percent = basisPoints / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}
