import { formatIndianDateTime } from '@/features/replacements/replacementDisplay';

/**
 * Seller earnings on hold — presentation.
 *
 * Retail earnings stay HELD until the customer's 7-day replacement window has
 * fully closed (plus a short safety margin), and for as long as a replacement
 * request is in progress. The SERVER decides all of that and says why each
 * amount is held (`hold.byReason`, `entry.holdReason`) and when it is expected
 * to be released (`hold.nextReleaseAt`, `entry.expectedReleaseAt`). This module
 * only names and formats what it sent; nothing here computes a date or a sum.
 *
 * Every new field is OPTIONAL: an older server sends none of them, and the
 * page then shows only the figures it always showed.
 *
 * The wording is shared with the mobile app
 * (mobile/src/features/vendor/holdDisplay.ts) and
 * mobile/__tests__/holdParity.test.ts fails if the two drift: change both
 * together. Dates are India time — `formatIndianDateTime`, the replacement
 * screens' own helper.
 */

/** The reasons the server gives, in the order the page lists them. */
export const HOLD_REASONS = Object.freeze(['REPLACEMENT_WINDOW', 'REPLACEMENT_REQUEST', 'HOLD_PERIOD']);

export const HOLD_REASON_LABELS = Object.freeze({
  REPLACEMENT_WINDOW: 'Replacement window open',
  REPLACEMENT_REQUEST: 'Replacement request in progress',
  HOLD_PERIOD: 'Hold period',
});

/** What a HELD statement entry says under its badges. `{date}` is India time. */
export const HOLD_ENTRY_TEXT = Object.freeze({
  REPLACEMENT_WINDOW: 'On hold until {date} — replacement window open',
  REPLACEMENT_WINDOW_UNDATED: 'On hold — replacement window open',
  REPLACEMENT_REQUEST: 'On hold — replacement request in progress',
  HOLD_PERIOD: 'On hold until {date}',
});

/** The fixed sentences of the earnings page. */
export const HOLD_COPY = Object.freeze({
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
});

/** `{name}` placeholders filled in. */
export const fillTemplate = (template, values = {}) =>
  template.replace(/\{(\w+)\}/g, (match, key) =>
    values[key] === undefined || values[key] === null ? match : String(values[key]),
  );

/** The replacement window's length — the server's, or the hold period an older server states. */
export const windowDays = (terms) => terms?.replacementWindowDays ?? terms?.holdDays;

export const introText = (terms, rate) => fillTemplate(HOLD_COPY.INTRO, { rate, days: windowDays(terms) });

export const heldDescription = (terms) => fillTemplate(HOLD_COPY.HELD_DESCRIPTION, { days: windowDays(terms) });

/** Shown above the split; null when the server says nothing about holds. */
export function splitDescription(terms) {
  const days = windowDays(terms);
  if (days === null || days === undefined) return null;
  const minutes = terms?.releaseMarginMinutes;
  return minutes === null || minutes === undefined
    ? fillTemplate(HOLD_COPY.SPLIT_DESCRIPTION_NO_MARGIN, { days })
    : fillTemplate(HOLD_COPY.SPLIT_DESCRIPTION, { minutes, days });
}

/** "9 Dec 2026, 12:15 am", or "—" when nothing is due. */
export const nextReleaseText = (hold) =>
  formatIndianDateTime(hold?.nextReleaseAt) || HOLD_COPY.NEXT_RELEASE_NONE;

export const holdReasonLabel = (reason) => HOLD_REASON_LABELS[reason] ?? reason ?? '';

/**
 * The held amount by reason: only the reasons the server listed with something
 * in them, known reasons first in their fixed order.
 */
export function holdSplit(hold) {
  const rows = Array.isArray(hold?.byReason) ? hold.byReason : [];
  const rank = (reason) => {
    const index = HOLD_REASONS.indexOf(reason);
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
 * (not held, no reason given, or a reason this page does not know).
 */
export function statementHoldText(entry) {
  if (!entry || entry.state !== 'HELD' || !entry.holdReason) return null;
  const date = formatIndianDateTime(entry.expectedReleaseAt);

  switch (entry.holdReason) {
    case 'REPLACEMENT_REQUEST':
      return HOLD_ENTRY_TEXT.REPLACEMENT_REQUEST;
    case 'REPLACEMENT_WINDOW':
      return date
        ? fillTemplate(HOLD_ENTRY_TEXT.REPLACEMENT_WINDOW, { date })
        : HOLD_ENTRY_TEXT.REPLACEMENT_WINDOW_UNDATED;
    case 'HOLD_PERIOD':
      return date ? fillTemplate(HOLD_ENTRY_TEXT.HOLD_PERIOD, { date }) : null;
    default:
      return null;
  }
}
