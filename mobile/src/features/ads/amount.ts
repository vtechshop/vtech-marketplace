import type { ApiError } from '../../api/client';

/**
 * ==========================================================================
 *  TYPED RUPEES → INTEGER PAISE  (`client/src/lib/money.js` `toMinor`)
 * ==========================================================================
 *
 * The one boundary where a person's "1000.50" becomes the integer the API
 * accepts. `budget`, `bidAmount` and a placement bid are all
 * `z.number().int().min(1)` on the server, so a decimal must never leave the
 * phone — and a float multiplication (`1000.5 * 100`) is exactly how one would.
 * The digits are parsed as a string and joined, never multiplied.
 *
 * `null` means "not a clean amount" — a FORMATTING answer, not a pricing rule.
 * Whether the amount is high enough is the server's to decide.
 */
const DECIMALS = 2;

export function toMinor(input: string | null | undefined): number | null {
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

/** Paise to a plain editable string: 24950 -> '249.50'. */
export function fromMinor(minor: number | null | undefined): string {
  if (minor === null || minor === undefined || !Number.isInteger(minor)) return '';

  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(DECIMALS, '0');

  return `${minor < 0 ? '-' : ''}${whole}.${fraction}`;
}

/**
 * The server's message for one field of a refused request.
 *
 * Validation errors name the field as the schema saw it, which may carry the
 * part of the request it came from (`body.budget`).
 */
export function fieldError(error: ApiError | null | undefined, field: string): string | undefined {
  return error?.fieldErrors?.find((entry) => entry.field.replace(/^body\./, '') === field)?.message;
}
