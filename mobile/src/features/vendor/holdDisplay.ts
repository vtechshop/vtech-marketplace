import { istDateTime } from '../replacements/replacementDisplay';
import type { HoldReason, HoldSummary, SettlementTerms, StatementEntry } from './sellerPayouts';

/**
 * ==========================================================================
 *  SELLER EARNINGS ON HOLD — the words, `features/settlement/holdDisplay.js`
 * ==========================================================================
 *
 * Retail earnings stay HELD until the customer's 7-day replacement window has
 * fully closed (plus a short safety margin), and for as long as a replacement
 * request is in progress. The SERVER decides all of that and says why each
 * amount is held (`hold.byReason`, `entry.holdReason`) and when it is expected
 * to be released (`hold.nextReleaseAt`, `entry.expectedReleaseAt`). This file
 * only names and formats what it sent; nothing here computes a date or a sum.
 *
 * Every new field is OPTIONAL: an older server sends none of them, and the
 * screen then shows only the figures it always showed.
 *
 * The words are the website's own — `client/src/features/settlement/
 * holdDisplay.js` — and `__tests__/holdParity.test.ts` fails if the two drift.
 * Dates are India time (`istDateTime`, the replacement screens' own helper).
 */

/** The reasons the server gives, in the order the screen lists them. */
export const HOLD_REASONS: readonly HoldReason[] = ['REPLACEMENT_WINDOW', 'REPLACEMENT_REQUEST', 'HOLD_PERIOD'];

export const HOLD_REASON_LABELS: Record<HoldReason, string> = {
  REPLACEMENT_WINDOW: 'Replacement window open',
  REPLACEMENT_REQUEST: 'Replacement request in progress',
  HOLD_PERIOD: 'Hold period',
};

/** What a HELD statement entry says under its badges. `{date}` is India time. */
export const HOLD_ENTRY_TEXT = {
  REPLACEMENT_WINDOW: 'On hold until {date} — replacement window open',
  REPLACEMENT_WINDOW_UNDATED: 'On hold — replacement window open',
  REPLACEMENT_REQUEST: 'On hold — replacement request in progress',
  HOLD_PERIOD: 'On hold until {date}',
} as const;

/** The fixed sentences of the earnings screen. */
export const HOLD_COPY = {
  INTRO:
    'You earn when an order is delivered. We take {rate} of the goods value, and the rest is yours after a {days}-day replacement window.',
  TOTAL_LABEL: 'Total earnings',
  TOTAL_DESCRIPTION: 'Everything you have earned, after fees and refunds.',
  AVAILABLE_LABEL: 'Available',
  AVAILABLE_DESCRIPTION: 'Ready to pay out to your bank.',
  HELD_LABEL: 'On hold',
  HELD_DESCRIPTION: 'Earned, held until the {days}-day replacement window closes.',
  NEXT_RELEASE_LABEL: 'Next release',
  NEXT_RELEASE_DESCRIPTION: 'When the next held earnings become available.',
  NEXT_RELEASE_NONE: '—',
  SPLIT_TITLE: 'Why earnings are on hold',
  SPLIT_DESCRIPTION:
    'Retail earnings are released {minutes} minutes after the {days}-day replacement window closes, and stay on hold while a replacement request is in progress.',
  SPLIT_DESCRIPTION_NO_MARGIN:
    'Retail earnings are released after the {days}-day replacement window closes, and stay on hold while a replacement request is in progress.',
} as const;

type Terms = Partial<SettlementTerms> | null | undefined;

/** `{name}` placeholders filled in. */
export const fillTemplate = (template: string, values: Record<string, string | number | null | undefined> = {}): string =>
  template.replace(/\{(\w+)\}/g, (match, key: string) =>
    values[key] === undefined || values[key] === null ? match : String(values[key]),
  );

/** The replacement window's length — the server's, or the hold period an older server states. */
export const windowDays = (terms: Terms): number | undefined => terms?.replacementWindowDays ?? terms?.holdDays;

export const introText = (terms: Terms, rate: string): string =>
  fillTemplate(HOLD_COPY.INTRO, { rate, days: windowDays(terms) });

export const heldDescription = (terms: Terms): string =>
  fillTemplate(HOLD_COPY.HELD_DESCRIPTION, { days: windowDays(terms) });

/** Shown above the split; null when the server says nothing about holds. */
export function splitDescription(terms: Terms): string | null {
  const days = windowDays(terms);
  if (days === null || days === undefined) return null;
  const minutes = terms?.releaseMarginMinutes;
  return minutes === null || minutes === undefined
    ? fillTemplate(HOLD_COPY.SPLIT_DESCRIPTION_NO_MARGIN, { days })
    : fillTemplate(HOLD_COPY.SPLIT_DESCRIPTION, { minutes, days });
}

/** "9 Dec 2026, 12:15 am", or "—" when nothing is due. */
export const nextReleaseText = (hold: Partial<HoldSummary> | null | undefined): string =>
  istDateTime(hold?.nextReleaseAt) ?? HOLD_COPY.NEXT_RELEASE_NONE;

export const holdReasonLabel = (reason: string | null | undefined): string =>
  (reason && HOLD_REASON_LABELS[reason as HoldReason]) || (reason ?? '');

export interface HoldSplitRow {
  reason: string;
  label: string;
  amount: number;
  entries: number;
  nextReleaseAt: string | null;
}

/**
 * The held amount by reason: only the reasons the server listed with something
 * in them, known reasons first in their fixed order.
 */
export function holdSplit(hold: Partial<HoldSummary> | null | undefined): HoldSplitRow[] {
  const rows = Array.isArray(hold?.byReason) ? hold.byReason : [];
  const rank = (reason: string) => {
    const index = HOLD_REASONS.indexOf(reason as HoldReason);
    return index < 0 ? HOLD_REASONS.length : index;
  };
  return rows
    .filter((row) => row && row.reason && (Number(row.amount) !== 0 || Number(row.entries) > 0))
    .map((row) => ({
      reason: row.reason,
      label: holdReasonLabel(row.reason),
      amount: row.amount,
      entries: row.entries ?? 0,
      nextReleaseAt: row.nextReleaseAt ?? null,
    }))
    .sort((a, b) => rank(a.reason) - rank(b.reason));
}

/**
 * What a statement entry says about its hold, or null for the existing display
 * (not held, no reason given, or a reason this screen does not know).
 */
export function statementHoldText(
  entry: Pick<StatementEntry, 'state' | 'holdReason' | 'expectedReleaseAt'> | null | undefined,
): string | null {
  if (!entry || entry.state !== 'HELD' || !entry.holdReason) return null;
  const date = istDateTime(entry.expectedReleaseAt);

  switch (entry.holdReason) {
    case 'REPLACEMENT_REQUEST':
      return HOLD_ENTRY_TEXT.REPLACEMENT_REQUEST;
    case 'REPLACEMENT_WINDOW':
      return date ? fillTemplate(HOLD_ENTRY_TEXT.REPLACEMENT_WINDOW, { date }) : HOLD_ENTRY_TEXT.REPLACEMENT_WINDOW_UNDATED;
    case 'HOLD_PERIOD':
      return date ? fillTemplate(HOLD_ENTRY_TEXT.HOLD_PERIOD, { date }) : null;
    default:
      return null;
  }
}
