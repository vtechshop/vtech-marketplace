/**
 * ==========================================================================
 *  WHEN A SELLER'S HELD EARNINGS MAY BE RELEASED — one rule, on the server
 * ==========================================================================
 *
 * THE RULE
 * --------
 * A retail order can be put up for replacement until the 7-day replacement
 * window closes (domain/replacementWindow.js). Money the seller earned on that
 * order therefore stays HELD until the window has FULLY closed, plus a short
 * safety margin:
 *
 *   windowReleaseAt = replacementWindowEndsAt(deliveredAt) + 1 ms + 15 minutes
 *                   = 00:15:00.000 IST on delivery date D + 8
 *
 *   effective release = the LATER of
 *       - the entry's own `releaseAt` (written-at + the admin `sellerHoldDays`), and
 *       - `windowReleaseAt` — retail orders with a delivery time only.
 *
 * So the 7-day minimum holds whatever `sellerHoldDays` is set to (0 included),
 * and a longer configured hold still wins. The margin keeps a request that was
 * accepted in the last instant of the window — and is still being written —
 * from racing a release that happens the same millisecond.
 *
 * WHAT IT DOES NOT APPLY TO
 * -------------------------
 *   - B2B (wholesale) orders: no replacement window, so the configured hold
 *     alone decides, exactly as before.
 *   - A retail order with no `fulfillment.deliveredAt`: no window can be
 *     computed, so the entry's own `releaseAt` decides, exactly as before.
 *   - An entry with no `releaseAt` at all: it has no scheduled release and this
 *     rule never invents one.
 *
 * WHAT IT NEVER READS
 * -------------------
 * Any date a client sends. `deliveredAt` is the order's own field (written only
 * by the server's delivery confirmation) and `now` is the server clock.
 *
 * WHAT IT NEVER DOES
 * ------------------
 * Change a ledger amount or date. Entries written before this rule existed may
 * carry an earlier `releaseAt`; the rule is applied when they are READ and
 * RELEASED, so they are protected without a migration or a write to them.
 *
 * Pure and dependency-free apart from the window rule, so every boundary is
 * unit-tested exactly (tests/unit/sellerEarningsRelease.test.js).
 */
import { replacementWindowEndsAt } from './replacementWindow.js';

/** Minutes after the replacement window closes before retail earnings may release. */
export const RELEASE_SAFETY_MARGIN_MINUTES = 15;

const MARGIN_MS = RELEASE_SAFETY_MARGIN_MINUTES * 60 * 1000;

/** Why a HELD entry is still held, as the seller dashboard reports it. */
export const HOLD_REASONS = Object.freeze({
  /** An ACTIVE replacement request on this order and seller. No date until it ends. */
  REPLACEMENT_REQUEST: 'REPLACEMENT_REQUEST',
  /** The 7-day replacement window (plus the safety margin) decides the date. */
  REPLACEMENT_WINDOW: 'REPLACEMENT_WINDOW',
  /** The configured hold period decides the date. */
  HOLD_PERIOD: 'HOLD_PERIOD',
});

/** The order the dashboard lists reasons in. */
export const HOLD_REASON_ORDER = Object.freeze([
  HOLD_REASONS.REPLACEMENT_REQUEST,
  HOLD_REASONS.REPLACEMENT_WINDOW,
  HOLD_REASONS.HOLD_PERIOD,
]);

function toDate(value) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The earliest instant earnings on a RETAIL order delivered at `deliveredAt`
 * may be released, or `null` when there is no delivery time.
 *
 * @param {Date|string|number|null|undefined} deliveredAt
 * @returns {Date|null}
 */
export function retailReleaseOpensAt(deliveredAt) {
  const windowEndsAt = replacementWindowEndsAt(deliveredAt);
  if (!windowEndsAt) return null;
  return new Date(windowEndsAt.getTime() + 1 + MARGIN_MS);
}

/**
 * The effective release of one entry, and which rule decided it.
 *
 * `decidedBy` is 'REPLACEMENT_WINDOW' when the window release is the later (or
 * equal) of the two — an entry written under this rule stores the window
 * release as its own `releaseAt`, and that is still the window deciding.
 *
 * @param {{ retail: boolean, deliveredAt?: Date|string|null, releaseAt?: Date|string|null }} input
 * @returns {{ releaseAt: Date|null, windowReleaseAt: Date|null,
 *             decidedBy: 'REPLACEMENT_WINDOW'|'HOLD_PERIOD'|null }}
 */
export function releaseSchedule({ retail, deliveredAt = null, releaseAt = null } = {}) {
  const scheduled = toDate(releaseAt);
  const windowReleaseAt = retail ? retailReleaseOpensAt(deliveredAt) : null;

  if (!scheduled) return { releaseAt: null, windowReleaseAt, decidedBy: null };

  if (windowReleaseAt && windowReleaseAt.getTime() >= scheduled.getTime()) {
    return {
      releaseAt: windowReleaseAt,
      windowReleaseAt,
      decidedBy: HOLD_REASONS.REPLACEMENT_WINDOW,
    };
  }
  return { releaseAt: scheduled, windowReleaseAt, decidedBy: HOLD_REASONS.HOLD_PERIOD };
}

/**
 * The instant an entry may be released: the later of its own `releaseAt` and,
 * for a delivered retail order, the window release. `null` when the entry has
 * no `releaseAt`.
 *
 * @returns {Date|null}
 */
export function effectiveReleaseAt(input) {
  return releaseSchedule(input).releaseAt;
}

/**
 * Whether an entry must stay HELD at `now` because of its dates. An entry with
 * no release date is always blocked (it was never scheduled for release).
 *
 * @param {Date} [now]  server time
 */
export function releaseBlocked(input, now = new Date()) {
  const at = effectiveReleaseAt(input);
  return !at || at.getTime() > now.getTime();
}

/**
 * Why a ledger entry is held, and when it is expected to release — read-time
 * only, nothing stored.
 *
 *   - not HELD                       → both null
 *   - an ACTIVE replacement request  → REPLACEMENT_REQUEST, no date
 *   - retail, window decides, future → REPLACEMENT_WINDOW, the window release
 *   - otherwise                      → HOLD_PERIOD, the effective release
 *
 * @param {{ held: boolean, activeRequest?: boolean, retail?: boolean,
 *           deliveredAt?: Date|null, releaseAt?: Date|null }} input
 * @param {Date} [now]
 * @returns {{ holdReason: string|null, expectedReleaseAt: Date|null }}
 */
export function holdStatus(
  { held, activeRequest = false, retail = false, deliveredAt = null, releaseAt = null },
  now = new Date(),
) {
  if (!held) return { holdReason: null, expectedReleaseAt: null };
  if (activeRequest)
    return { holdReason: HOLD_REASONS.REPLACEMENT_REQUEST, expectedReleaseAt: null };

  const schedule = releaseSchedule({ retail, deliveredAt, releaseAt });
  if (
    schedule.decidedBy === HOLD_REASONS.REPLACEMENT_WINDOW &&
    schedule.releaseAt.getTime() > now.getTime()
  ) {
    return { holdReason: HOLD_REASONS.REPLACEMENT_WINDOW, expectedReleaseAt: schedule.releaseAt };
  }
  return { holdReason: HOLD_REASONS.HOLD_PERIOD, expectedReleaseAt: schedule.releaseAt };
}

export default {
  RELEASE_SAFETY_MARGIN_MINUTES,
  HOLD_REASONS,
  HOLD_REASON_ORDER,
  retailReleaseOpensAt,
  releaseSchedule,
  effectiveReleaseAt,
  releaseBlocked,
  holdStatus,
};
