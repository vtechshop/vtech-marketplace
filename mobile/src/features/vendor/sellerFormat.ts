import type { ApiError } from '../../api/client';

/**
 * ==========================================================================
 *  SELLER CONSOLE — the small shared pieces
 * ==========================================================================
 *
 * Dates, the rupees-to-paise boundary, an attempt key and the server's field
 * errors, for the seller's RFQ, fulfilment, dispute and payout screens. Each is
 * the phone's copy of something the website already has, named beside it.
 *
 * NOTHING HERE COMPUTES MONEY. `toMinor` converts what a person typed into the
 * integer paise the API takes, once, at the boundary; every total on every
 * screen is the server's.
 */

/** A page of a list, as every seller list here reads it from the envelope. */
export interface Page<T> {
  items: T[];
  page: number;
  hasNextPage: boolean;
  /** The server's count of ALL of them, not of this page. */
  total: number;
}

/* ========================================================================== *
 * Money at the boundary — `client/src/lib/money.js`
 * ========================================================================== */

/** What a person typed, in rupees, as paise. Null when it is not an amount. */
export function toMinor(input: string | null | undefined): number | null {
  if (input === null || input === undefined || input === '') return null;

  const cleaned = String(input).trim().replace(/,/g, '').replace(/\s/g, '');
  const match = /^(-)?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!match || (!match[2] && !match[3])) return null;

  const [, sign, whole = '', fraction = ''] = match;
  if (fraction.length > 2) return null;

  const value = Number(`${whole || '0'}${fraction.padEnd(2, '0')}`);
  if (!Number.isSafeInteger(value)) return null;

  return sign === '-' ? -value : value;
}

/** Paise as the plain text a price field starts with: 24950 → "249.50". */
export const rupees = (minor: number | null | undefined): string =>
  minor !== null && minor !== undefined ? (minor / 100).toFixed(2) : '';

/** Basis points as a percentage: 800 → "8%". */
export function formatRate(basisPoints: number | null | undefined): string {
  if (basisPoints === null || basisPoints === undefined) return '—';
  const percent = basisPoints / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2)}%`;
}

/* ========================================================================== *
 * Dates — said the way the website says them
 * ========================================================================== */

const valid = (value: string | Date | null | undefined): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** "12 Oct 2026". */
export function shortDate(value: string | Date | null | undefined): string {
  const date = valid(value);
  return date ? date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

/** "12 Oct 2026, 4:05 pm". */
export function dateTime(value: string | Date | null | undefined): string {
  const date = valid(value);
  return date
    ? date.toLocaleString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';
}

/** "just now", "5 min ago", "3 hr ago", "2 days ago", then the date. */
export function relativeTime(value: string | Date | null | undefined): string {
  const date = valid(value);
  if (!date) return '';

  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;

  return shortDate(date);
}

const pad = (value: number) => String(value).padStart(2, '0');

/** A date as the `YYYY-MM-DD` a date field holds, in the phone's own calendar. */
export function toDateField(value: string | Date | null | undefined): string {
  const date = valid(value);
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : '';
}

/**
 * `YYYY-MM-DD` as the END of that day here — what "valid until the 20th" means.
 * Null when the text is not a real calendar date.
 */
export function endOfDay(field: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(field.trim());
  if (!match) return null;

  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day, 23, 59, 59);
  // 31 February rolls over into March; that is not the date that was typed.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;

  return date;
}

/** Today plus a number of days, as a date field. */
export function daysFromToday(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return toDateField(date);
}

/* ========================================================================== *
 * One attempt, one key — `settlementDisplay.js` `newIdempotencyKey`
 * ========================================================================== */

/**
 * A fresh key for one attempt at something that must not happen twice.
 *
 * Made ONCE when a confirmation or a form opens and reused for every press
 * inside it, so a double tap or a retry on a bad connection resolves to the
 * same request on the server. A key made per press would defeat the mechanism.
 *
 * `crypto.randomUUID` where the runtime has it; otherwise the clock and three
 * random segments, which is unique enough for a per-attempt token.
 */
export function newIdempotencyKey(prefix: string): string {
  const runtime = globalThis as { crypto?: { randomUUID?: () => string } };
  const segment = () => Math.random().toString(36).slice(2, 10);
  const unique =
    typeof runtime.crypto?.randomUUID === 'function'
      ? runtime.crypto.randomUUID()
      : `${Date.now().toString(36)}-${segment()}-${segment()}-${segment()}`;

  return `${prefix}-${unique}`.slice(0, 128);
}

/* ========================================================================== *
 * The server's field errors
 * ========================================================================== */

const bare = (field: string) => field.replace(/^body\./, '');

/** The server's message for one field, whether or not it prefixed it `body.`. */
export function fieldError(error: ApiError | null | undefined, field: string): string | undefined {
  return error?.fieldErrors?.find((entry) => bare(entry.field) === field)?.message;
}

/**
 * Everything the server refused, in its own words.
 *
 * The message, then any field errors the form did not put beside a field —
 * so a refusal about something the form has no input for is still read.
 */
export function errorLines(error: ApiError | null | undefined, shown: string[] = []): string[] {
  if (!error) return [];
  const rest = (error.fieldErrors ?? [])
    .filter((entry) => !shown.includes(bare(entry.field)))
    .map((entry) => entry.message);
  // The envelope's message for a validation failure is generic; the fields say what.
  return [...new Set([error.message, ...rest])].filter(Boolean);
}

/** An `http(s)` link a seller typed, or null. Nothing else is ever opened. */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  return /^https?:\/\//i.test(value.trim()) ? value.trim() : null;
}
