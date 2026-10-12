import type { Booking, VendorAuction } from './useSpaces';

/**
 * ==========================================================================
 *  HOW AUCTIONS AND WON PLACEMENTS READ — `features/spaces/bookingDisplay.js`
 * ==========================================================================
 *
 * The website's words and tones, so an auction or a placement says the same
 * thing on the phone as on the seller's dashboard.
 *
 * TWO AXES, NEVER ONE
 * -------------------
 * A booking has a PAYMENT state (`paymentStatus`) and a PLACEMENT state
 * (`displayStatus`), and they move independently: a placement whose payment
 * window lapsed is CANCELLED while its payment is still PENDING. Reading the
 * payment axis alone is how a cancelled placement would come to offer "Pay now".
 *
 * Everything here is the server's own answer, restated. Nothing decides what
 * may be bid on or paid: the server refuses a closed auction and a released
 * placement whatever a screen shows.
 */

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger' | 'info';

interface Label {
  label: string;
  tone: Tone;
}

/* ------------------------------ Auctions --------------------------------- */

/** The auctions list's wording and tones. */
export const AUCTION_STATUS: Record<string, Label> = {
  SCHEDULED: { label: 'Not open yet', tone: 'neutral' },
  OPEN: { label: 'Open for bidding', tone: 'brand' },
  CLOSED: { label: 'Bidding closed', tone: 'neutral' },
  AWARDED: { label: 'Awarded', tone: 'success' },
  UNSOLD: { label: 'Unsold', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
};

/** The auction page's tones — the same words, coloured for a single auction. */
export const AUCTION_DETAIL_TONES: Record<string, Tone> = {
  OPEN: 'success',
  CLOSED: 'warning',
  AWARDED: 'brand',
  UNSOLD: 'neutral',
  CANCELLED: 'danger',
  SCHEDULED: 'neutral',
};

export const BID_STATUS: Record<string, Label> = {
  PLACED: { label: 'Leading', tone: 'brand' },
  OUTBID: { label: 'Outbid', tone: 'warning' },
  WON: { label: 'Won', tone: 'success' },
  LOST: { label: 'Lost', tone: 'neutral' },
  EXPIRED_UNPAID: { label: 'Expired — not paid in time', tone: 'danger' },
};

export const PLACEMENT_LABELS: Record<string, string> = {
  HOME: 'Home page',
  CATEGORY: 'Category page',
};

export const auctionStatus = (status: string): Label =>
  AUCTION_STATUS[status] ?? { label: status, tone: 'neutral' };

export const bidStatus = (status: string): Label => BID_STATUS[status] ?? { label: status, tone: 'neutral' };

/**
 * Where this seller stands, from the API's own flags about THIS caller —
 * `youAreHighestBidder`, `youWon` — and this seller's own bid history. Never a
 * judgement about anybody else: the winner is the server's decision, read here.
 */
export function standingOf(auction: VendorAuction, myHighest: number | null): Label | null {
  const hasBid = myHighest != null;

  if (auction.status === 'OPEN') {
    if (auction.youAreHighestBidder) return { label: "You're leading", tone: 'success' };
    if (hasBid) return { label: "You've been outbid", tone: 'warning' };
    return null;
  }
  if (auction.youWon) return { label: 'You won this month', tone: 'success' };
  if (!hasBid) return null;
  if (auction.status === 'CLOSED') return { label: 'Bidding closed — result pending', tone: 'neutral' };
  return { label: 'You did not win', tone: 'neutral' };
}

/**
 * The closed-and-lost explanation. No winning amount for a seller who lost:
 * the API returns `winningAmount` only to the winner, deliberately.
 */
export function outcomeOf(
  auction: VendorAuction,
  myHighest: number | null,
): { title: string; body: string } | null {
  if (myHighest == null || auction.youWon) return null;

  if (auction.status === 'UNSOLD') {
    return {
      title: 'Auction closed — no bid reached the reserve',
      body: 'This month was not sold, so there is no placement to pay for.',
    };
  }
  if (auction.status === 'AWARDED') {
    return {
      title: 'Auction closed — you did not win',
      body: 'Another bid was higher when bidding closed. The placement goes to the winning bidder only.',
    };
  }
  if (auction.status === 'CANCELLED') {
    return {
      title: 'Auction cancelled',
      body: 'This auction was cancelled, so no placement was awarded.',
    };
  }
  return null;
}

/* ------------------------------ Bookings --------------------------------- */

const PLACEMENT: Record<string, Label> = {
  SCHEDULED: { label: 'Upcoming', tone: 'brand' },
  LIVE: { label: 'Live', tone: 'success' },
  ENDED: { label: 'Ended', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'danger' },
};

const PAYMENT: Record<string, Label> = {
  PENDING: { label: 'Payment due', tone: 'warning' },
  PAID: { label: 'Paid', tone: 'success' },
  FAILED: { label: 'Payment failed', tone: 'danger' },
  REFUNDED: { label: 'Refunded', tone: 'neutral' },
};

export const APPROVAL: Record<string, Label> = {
  DRAFT: { label: 'Draft', tone: 'neutral' },
  SUBMITTED: { label: 'In review', tone: 'info' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Changes requested', tone: 'danger' },
};

/** A placement that is over, one way or the other. Nothing more can be paid on it. */
export function isReleased(booking: Booking): boolean {
  return booking.displayStatus === 'CANCELLED' || booking.displayStatus === 'ENDED';
}

/**
 * Whether the booking itself still asks for payment: payment outstanding, and
 * the placement not released. The payment WINDOW is a third condition, held on
 * the auction — see `paymentWindow`.
 */
export function awaitsPayment(booking: Booking): boolean {
  return booking.paymentStatus === 'PENDING' && !isReleased(booking);
}

export function placementBadge(booking: Booking): Label {
  return PLACEMENT[booking.displayStatus] ?? { label: booking.displayStatus ?? 'Unknown', tone: 'neutral' };
}

/**
 * "Payment due" on a placement that can no longer be paid for would be an
 * instruction nobody can follow, so an unpaid released placement says what is
 * true of it instead: it was not paid.
 */
export function paymentBadge(booking: Booking): Label {
  if (booking.paymentStatus === 'PENDING' && isReleased(booking)) {
    return { label: 'Not paid', tone: 'neutral' };
  }
  return PAYMENT[booking.paymentStatus] ?? { label: booking.paymentStatus ?? 'Unknown', tone: 'neutral' };
}

/**
 * The payment window, from the auction's own `paymentDeadlineAt`.
 *
 * The deadline is the server's and is never estimated: with no auction, or an
 * auction that names no deadline for this seller, the answer is `unknown` and
 * the screen says nothing about time rather than inventing a date.
 */
export function paymentWindow(
  auction: VendorAuction | null | undefined,
  now: number = Date.now(),
): { state: 'unknown' | 'open' | 'closed'; deadline: Date | null } {
  const deadline = auction?.paymentDeadlineAt ? new Date(auction.paymentDeadlineAt) : null;
  if (!deadline || Number.isNaN(deadline.getTime())) return { state: 'unknown', deadline: null };
  return { state: deadline.getTime() > now ? 'open' : 'closed', deadline };
}

/** "2 days 3 hours", "5 hours 12 minutes", "8 minutes" — how long is left. */
export function remainingLabel(deadline: Date | string, now: number = Date.now()): string {
  const minutes = Math.floor((new Date(deadline).getTime() - now) / 60_000);
  if (!(minutes > 0)) return 'less than a minute';

  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

  if (days > 0) return hours > 0 ? `${plural(days, 'day')} ${plural(hours, 'hour')}` : plural(days, 'day');
  if (hours > 0) {
    const rest = minutes % 60;
    return rest > 0 ? `${plural(hours, 'hour')} ${plural(rest, 'minute')}` : plural(hours, 'hour');
  }
  return plural(minutes, 'minute');
}

/* -------------------------------- Dates ---------------------------------- */

/** A moment, in Indian time, as the website shows it. */
export function dateTimeLabel(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return date.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 16);
  }
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * The month a placement runs for: `2026-11` -> "November 2026".
 *
 * Read from the period itself, which is the month in the marketplace's own
 * terms, so the name cannot shift by a day's worth of time zone.
 */
export function monthLabel(period: string | null | undefined): string {
  const [year, month] = String(period ?? '')
    .split('-')
    .map(Number);
  if (!year || !month || month < 1 || month > 12) return period ?? '—';
  return `${MONTHS[month - 1]} ${year}`;
}
