/**
 * ==========================================================================
 *  ORDER EVENTS — a facade over the one domain event bus.
 * ==========================================================================
 *
 * This file used to own the subscriber registry. Phase L moved that to
 * `domain/events.js`, because notifications react to roughly forty facts that
 * are not orders — a seller approved, a quotation accepted, a campaign out of
 * budget — and a second registry would mean two `emit` semantics, two failure
 * policies, and a subscriber that has to know which bus its event lives on.
 *
 * WHY THE FILE STILL EXISTS
 * -------------------------
 * Phases E, F, G, H and K import `ORDER_EVENTS`, `on` and `emit` from here.
 * Deleting it would mean editing five stable services to change nothing but an
 * import path — a diff with real regression risk and no behavioural benefit.
 *
 * So the names stay put and resolve to the same registry. There is exactly one
 * bus; this is one of the two doors into it.
 *
 * The three rules that make the seam safe — emit after commit, a subscriber
 * cannot break the emitter, handlers must be idempotent AND derivable — are
 * documented in `domain/events.js` and are unchanged.
 */

export {
  ORDER_EVENTS,
  ORDER_EVENT_VALUES,
  on,
  emit,
  __clearSubscribers,
} from './events.js';

export { default } from './events.js';
