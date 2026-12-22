/**
 * ==========================================================================
 *  THE 7-DAY REPLACEMENT WINDOW — one definition, computed on the server
 * ==========================================================================
 *
 * THE RULE
 * --------
 * A retail order line may be put up for replacement from the moment the order
 * is delivered until the END of the 7th calendar day after the delivery date,
 * where "calendar day" is a day in India Standard Time (Asia/Kolkata, UTC+05:30,
 * which has no daylight saving).
 *
 *   delivery date D   = the Asia/Kolkata calendar date of `fulfillment.deliveredAt`
 *   windowEndsAt      = 23:59:59.999 IST on D + 7
 *                     = 00:00:00.000 IST on D + 8, minus one millisecond
 *   eligible          ⇔ now <= windowEndsAt
 *
 * Example: delivered 2026-12-01 at 18:30 IST. Day 0 is 1 December; day 7 is
 * 8 December. Requests are accepted until 8 December 23:59:59.999 IST and
 * refused from 9 December 00:00 IST.
 *
 * WHAT IT NEVER READS
 * -------------------
 * Any date a client sends. `deliveredAt` is the order's own field, written only
 * by `fulfillmentService.confirmDelivery`, and `now` is the server's clock. An
 * order with no `deliveredAt` has no window at all.
 *
 * WHICH ORDERS HAVE ONE
 * ---------------------
 * Retail orders only: `isRetailOrder` below is THE definition, used by the
 * replacement service (NOT_RETAIL) and by settlement's release rule
 * (domain/sellerEarningsRelease.js), so the two can never disagree.
 *
 * Pure (it reads only a constants module), so the boundaries are unit-tested
 * exactly.
 */
import { CHANNELS } from '../constants/status.js';

/** Calendar days after the delivery date that are still inside the window. */
export const REPLACEMENT_WINDOW_DAYS = 7;

/**
 * Whether `order` is a retail order — the only kind with a replacement window.
 * Anything that is not explicitly B2B is retail, as it always has been.
 *
 * @param {{ channel?: string }|null|undefined} order
 */
export function isRetailOrder(order) {
  return order?.channel !== CHANNELS.B2B;
}

/** The time zone the calendar days are counted in. */
export const REPLACEMENT_WINDOW_TIME_ZONE = 'Asia/Kolkata';

const DAY_MS = 24 * 60 * 60 * 1000;
/** India Standard Time is a fixed UTC+05:30 — no daylight saving to handle. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

function toDate(value) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The last instant a replacement may be requested for an order delivered at
 * `deliveredAt`, or `null` when there is no delivery time.
 *
 * @param {Date|string|number|null|undefined} deliveredAt
 * @returns {Date|null}
 */
export function replacementWindowEndsAt(deliveredAt) {
  const delivered = toDate(deliveredAt);
  if (!delivered) return null;

  // Shift into IST "wall clock" milliseconds, find that day's midnight, and
  // shift back. Integer arithmetic on a fixed offset, so no locale data needed.
  const istWallClock = delivered.getTime() + IST_OFFSET_MS;
  const deliveryDayStartIst = Math.floor(istWallClock / DAY_MS) * DAY_MS;
  const firstClosedDayStartUtc =
    deliveryDayStartIst + (REPLACEMENT_WINDOW_DAYS + 1) * DAY_MS - IST_OFFSET_MS;

  return new Date(firstClosedDayStartUtc - 1);
}

/**
 * The window for one delivery, as the server sees it at `now`.
 *
 * @param {Date|string|number|null|undefined} deliveredAt
 * @param {Date} [now]  server time; callers never pass a client value
 * @returns {{ deliveredAt: Date|null, windowEndsAt: Date|null, open: boolean, expired: boolean }}
 */
export function replacementWindow(deliveredAt, now = new Date()) {
  const delivered = toDate(deliveredAt);
  const windowEndsAt = replacementWindowEndsAt(delivered);

  if (!delivered || !windowEndsAt) {
    return { deliveredAt: null, windowEndsAt: null, open: false, expired: false };
  }

  const open = now.getTime() <= windowEndsAt.getTime();
  return { deliveredAt: delivered, windowEndsAt, open, expired: !open };
}

export default {
  REPLACEMENT_WINDOW_DAYS,
  isRetailOrder,
  replacementWindowEndsAt,
  replacementWindow,
};
