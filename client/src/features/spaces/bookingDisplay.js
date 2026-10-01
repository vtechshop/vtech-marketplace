/**
 * How a won placement reads to the vendor who won it.
 *
 * A plain module rather than a component file: exporting a non-component
 * alongside components breaks React Fast Refresh. Same arrangement as
 * `features/notifications/notificationDisplay.js`.
 *
 * TWO AXES, NEVER ONE
 * -------------------
 * A booking has a PAYMENT state (`paymentStatus`) and a PLACEMENT state
 * (`displayStatus`), and they move independently: a placement whose payment
 * window lapsed is CANCELLED while its payment is still PENDING. Reading the
 * payment axis alone is how a cancelled placement came to offer "Pay now".
 *
 * Everything here is the server's own answer, restated. Nothing is worked out
 * that the server did not send, and nothing here decides what may be paid: the
 * payment endpoint refuses a released placement whatever a page shows.
 */

/** The placement axis, in the words a vendor would use. */
const PLACEMENT = Object.freeze({
  SCHEDULED: { label: 'Upcoming', tone: 'brand' },
  LIVE: { label: 'Live', tone: 'success' },
  ENDED: { label: 'Ended', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
});

/** The payment axis. */
const PAYMENT = Object.freeze({
  PENDING: { label: 'Payment due', tone: 'warning' },
  PAID: { label: 'Paid', tone: 'success' },
  FAILED: { label: 'Payment failed', tone: 'danger' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
});

/** A placement that is over, one way or the other. Nothing more can be paid on it. */
export function isReleased(booking) {
  return booking?.displayStatus === 'CANCELLED' || booking?.displayStatus === 'ENDED';
}

/**
 * Whether the booking itself still asks for payment.
 *
 * The same two conditions the server checks before it will settle one: payment
 * outstanding, and the placement not released. The payment WINDOW is a third,
 * held on the auction — see `paymentWindow`.
 */
export function awaitsPayment(booking) {
  return booking?.paymentStatus === 'PENDING' && !isReleased(booking);
}

export function placementBadge(booking) {
  return PLACEMENT[booking?.displayStatus] ?? { label: booking?.displayStatus ?? 'Unknown', tone: 'neutral' };
}

/**
 * The payment badge.
 *
 * "Payment due" on a placement that can no longer be paid for would be an
 * instruction nobody can follow, so an unpaid released placement says what is
 * true of it instead: it was not paid.
 */
export function paymentBadge(booking) {
  if (booking?.paymentStatus === 'PENDING' && isReleased(booking)) {
    return { label: 'Not paid', tone: 'neutral' };
  }
  return PAYMENT[booking?.paymentStatus] ?? { label: booking?.paymentStatus ?? 'Unknown', tone: 'neutral' };
}

/**
 * The payment window, from the auction's own `paymentDeadlineAt`.
 *
 * The deadline is the server's and is never estimated: with no auction, or an
 * auction that names no deadline for this vendor, the answer is `unknown` and
 * the page says nothing about time rather than inventing a date.
 */
export function paymentWindow(auction, now = Date.now()) {
  const deadline = auction?.paymentDeadlineAt ? new Date(auction.paymentDeadlineAt) : null;
  if (!deadline || Number.isNaN(deadline.getTime())) return { state: 'unknown', deadline: null };
  return { state: deadline.getTime() > now ? 'open' : 'closed', deadline };
}

/** "2 days 3 hours", "5 hours 12 minutes", "8 minutes" — how long is left. */
export function remainingLabel(deadline, now = Date.now()) {
  const minutes = Math.floor((new Date(deadline).getTime() - now) / 60_000);
  if (!(minutes > 0)) return 'less than a minute';

  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  if (days > 0) return hours > 0 ? `${plural(days, 'day')} ${plural(hours, 'hour')}` : plural(days, 'day');
  if (hours > 0) {
    const rest = minutes % 60;
    return rest > 0 ? `${plural(hours, 'hour')} ${plural(rest, 'minute')}` : plural(hours, 'hour');
  }
  return plural(minutes, 'minute');
}

export function dateTimeLabel(value) {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return '—';
  }
}

/** The month a placement runs for: "November 2026", or the raw period if the date is unusable. */
export function monthLabel(period, periodStart) {
  if (periodStart) {
    try {
      return new Date(periodStart).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        month: 'long',
        year: 'numeric',
      });
    } catch {
      /* fall through */
    }
  }
  return period ?? '—';
}
