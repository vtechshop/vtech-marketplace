import { registerAffiliateSubscribers } from '../services/affiliate.subscribers.js';
import { registerSettlementSubscribers } from '../services/settlement.subscribers.js';
import { registerNotificationSubscribers } from '../services/notification.subscribers.js';
import { registerStoreSubscribers } from '../services/store.subscribers.js';

/**
 * ==========================================================================
 *  EVERY PROCESS THAT EMITS DOMAIN EVENTS REGISTERS THE SAME SUBSCRIBERS
 * ==========================================================================
 *
 * The event bus (`domain/events.js`) is in-process: `emit()` with nobody
 * subscribed returns `{ delivered: 0 }` and nothing else happens. The API
 * registers its subscribers when `app.js` loads. The housekeeping scripts the
 * Render crons run never load `app.js`, so for as long as they existed every
 * event they emitted was dropped in silence: an auction winner was never told
 * they had won or that payment was due, and a reversed commission never told
 * its affiliate. The admin "run housekeeping" button, running inside the API,
 * notified; the cron running the same function did not.
 *
 * One function, called from `app.js` and from every housekeeping runner
 * (`maintenance/housekeeping.js`), so a scheduled run, a cron run and a manual
 * run produce the same effects.
 *
 * ORDER IS LOAD-BEARING, and is the order `app.js` always used:
 *
 *   1. affiliate  — a paid order creates its commission;
 *   2. settlement — reacts to DELIVERED, CANCELLED and REFUNDED (not PAID: a
 *                   paid order is not an earned one);
 *   3. notifications LAST — handlers run in registration order, so the
 *                   commission or settlement entry already exists by the time
 *                   somebody is told about it.
 *
 * Idempotent: each register function returns early when already registered,
 * so calling this from several places never double-subscribes.
 */
export function registerDomainSubscribers() {
  registerAffiliateSubscribers();
  registerSettlementSubscribers();
  registerNotificationSubscribers();
  // SaaS S4b. Store handles for products that go on sale (stores switch on only).
  registerStoreSubscribers();
}

export default registerDomainSubscribers;
