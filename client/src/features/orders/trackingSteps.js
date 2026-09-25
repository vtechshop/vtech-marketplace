/**
 * ==========================================================================
 *  WHERE AN ORDER IS, READ FROM THE ORDER ITSELF
 * ==========================================================================
 *
 * The customer's tracking view is a picture of the order's EXISTING status —
 * `order.status` and `order.timeline` (the server's `statusHistory`), exactly as
 * the customer order API returns them. Nothing here decides, changes or
 * predicts a status; there is one source of truth, and the seller's and the
 * administrator's actions are what move it.
 *
 * THE PATH
 * --------
 * `TRACK` is the forward path of the server's order state machine
 * (server/src/domain/order.stateMachine.js), in its order, using its exact
 * status values. Three steps are OPTIONAL, because not every order takes them:
 *
 *   PAYMENT_VERIFIED  only an online payment passes through it; cash on
 *                     delivery goes from PAYMENT_PENDING straight to CONFIRMED
 *   BUYER_CONFIRMED   declared by the state machine after DELIVERED, but
 *   COMPLETED         nothing in the retail flow moves an order there yet
 *
 * An optional step is shown only when this order has actually reached it, so
 * the view never promises a stage the order will not pass through.
 *
 * OFF THE PATH
 * ------------
 * CANCELLED, REFUND_REQUESTED, RETURNED, REFUNDED and DISPUTED are branches off
 * the forward path. When the order is in one of them, the steps it completed
 * before branching are shown as done, the branch status is shown as where the
 * order is now, and the forward steps it has not reached are left out — the
 * order is no longer heading towards them.
 *
 * TIMESTAMPS
 * ----------
 * A step's time is the time recorded in the order's own history for that
 * status (the latest one, if it was entered more than once). A step with no
 * recorded entry has no time. None is ever estimated.
 *
 * Plain JavaScript with no app imports, so it can be exercised directly.
 */

export const TRACK = Object.freeze([
  { status: 'PENDING' },
  { status: 'PAYMENT_PENDING' },
  { status: 'PAYMENT_VERIFIED', optional: true },
  { status: 'CONFIRMED' },
  { status: 'PROCESSING' },
  { status: 'PACKED' },
  { status: 'READY_TO_SHIP' },
  { status: 'SHIPPED' },
  { status: 'IN_TRANSIT' },
  { status: 'DELIVERED' },
  { status: 'BUYER_CONFIRMED', optional: true },
  { status: 'COMPLETED', optional: true },
]);

export const OFF_TRACK = Object.freeze([
  'CANCELLED',
  'REFUND_REQUESTED',
  'RETURNED',
  'REFUNDED',
  'DISPUTED',
]);

const trackIndex = (status) => TRACK.findIndex((step) => step.status === status);

/**
 * The steps to draw for an order.
 *
 * Each step: `{ status, state, at, note }`, where `state` is `complete`,
 * `current` or `upcoming`, and `at` / `note` come from the order's history (or
 * are null). An off-track current status is appended with `offTrack: true`.
 */
export function trackingSteps({ status, timeline = [] }) {
  // The latest recorded entry for each status.
  const recorded = new Map();
  for (const event of timeline ?? []) {
    if (event?.status) recorded.set(event.status, event);
  }

  const current = trackIndex(status);
  const offTrack = current === -1;

  // How far along the forward path the order got. Off the path, that is the
  // furthest forward status its own history records.
  let reached = current;
  if (offTrack) {
    reached = -1;
    for (const event of timeline ?? []) {
      reached = Math.max(reached, trackIndex(event?.status));
    }
  }

  const steps = [];
  TRACK.forEach((step, index) => {
    const event = recorded.get(step.status) ?? null;
    if (step.optional && !event && step.status !== status) return;

    let state;
    if (index < reached) state = 'complete';
    else if (index === reached) state = offTrack ? 'complete' : 'current';
    else state = 'upcoming';

    // Off the path, the forward steps not reached are not where it is going.
    if (offTrack && state === 'upcoming') return;

    steps.push({ status: step.status, state, at: event?.at ?? null, note: event?.note ?? null });
  });

  if (offTrack) {
    const event = recorded.get(status) ?? null;
    steps.push({ status, state: 'current', offTrack: true, at: event?.at ?? null, note: event?.note ?? null });
  }

  return steps;
}

export default trackingSteps;
