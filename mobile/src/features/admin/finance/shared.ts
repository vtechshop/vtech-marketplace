import { api, ApiError } from '../../../api/client';

/**
 * The few things every admin list in this area needs, in one place.
 *
 * NOTHING HERE COMPUTES MONEY OR DECIDES ANYTHING. A page of rows is unwrapped,
 * a key is made, a date is put into words.
 */

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
}

export interface Page<T> {
  items: T[];
  pagination: Pagination | null;
}

export type ListParams = Record<string, string | number | boolean | undefined | null>;

/** Unwraps the standard paginated envelope: `data` is the array, `meta` the counts. */
export async function fetchPage<T>(
  path: string,
  params: ListParams,
  signal?: AbortSignal,
): Promise<Page<T>> {
  const envelope = await api.envelope<T[]>(path, { params, signal });
  return {
    items: envelope.data ?? [],
    pagination: envelope.meta?.pagination ?? null,
  };
}

/** What a Mongo id looks like. The server checks again; this only spares a round trip. */
export const isObjectId = (value: string): boolean => /^[0-9a-fA-F]{24}$/.test(value);

/**
 * A key for one deliberate attempt at moving money.
 *
 * Made ONCE when a dialog opens and reused for every press inside it, so a
 * double tap or a retry after a lost response resolves to the same refund or
 * payout on the server rather than a second one. A key made per press would
 * defeat the mechanism it exists to feed.
 */
export function newIdempotencyKey(prefix: string): string {
  const unique = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random()
    .toString(36)
    .slice(2, 12)}`;
  return `${prefix}-${unique}`.slice(0, 128);
}

/**
 * The server's field errors, keyed by the field's own name.
 *
 * They arrive as `body.reservePrice`; a form knows the field as `reservePrice`.
 */
export function fieldErrorsOf(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const map: Record<string, string> = {};
  for (const entry of error.fieldErrors) {
    const name = entry.field.replace(/^(body|query|params)\./, '');
    if (!(name in map)) map[name] = entry.message;
  }
  return map;
}

/** The message of whatever went wrong, for an alert. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'That request could not be completed.';
}

/** Whether offering "Try again" could help. Never for a refusal. */
export function canRetry(error: unknown): boolean {
  return error instanceof ApiError ? error.isRetryable : false;
}

function valid(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A date and a time, as the website's `toLocaleString()` shows one. */
export function dateTime(value: string | Date | null | undefined): string {
  const date = valid(value);
  if (!date) return '—';
  try {
    return date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

/** A date alone. */
export function dateOnly(value: string | Date | null | undefined): string {
  const date = valid(value);
  if (!date) return '—';
  try {
    return date.toLocaleDateString('en-IN', { dateStyle: 'medium' });
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** "3m ago". Falls back to a date beyond a week — `notificationDisplay.js`. */
export function relativeTime(value: string | Date | null | undefined): string {
  const date = valid(value);
  if (!date) return '';

  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d ago`;
  return dateOnly(date);
}

/**
 * Rupees typed into a field, as the integer paise the server takes.
 *
 * Rounded here because every money schema rejects a decimal outright. `null`
 * for anything that is not a number, so the caller says so instead of sending
 * a zero nobody typed.
 */
export function rupeesToPaise(input: string): number | null {
  const paise = Math.round(Number(input) * 100);
  return Number.isFinite(paise) ? paise : null;
}
