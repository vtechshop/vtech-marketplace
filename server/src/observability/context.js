/**
 * ==========================================================================
 *  REQUEST CONTEXT (Phase 7)
 * ==========================================================================
 *
 * The correlation problem this solves, concretely.
 *
 * `app.js` has assigned every request an id since Phase N9. It reaches the
 * access log, the error envelope and the audit trail — everywhere `req` is in
 * scope. But the log lines that matter most during an incident are written
 * where `req` is NOT in scope:
 *
 *     payment.service.js:289   'Payment provider failed to open an attempt'
 *     payout.service.js:525    'Payout provider threw'
 *     notificationDelivery.js  'Email provider threw'
 *     settlement.service.js    'Settlement release failed'
 *
 * A customer reports a failed checkout and quotes the request id from the error
 * they saw. Grep for it and you find the 500 — and none of the four lines above,
 * because a service does not receive the request that caused it. Reconstructing
 * the link means matching timestamps by eye across a log drain.
 *
 * THE ALTERNATIVE THAT WAS REJECTED
 * ---------------------------------
 * Thread `req` (or a context argument) through every service signature. That
 * works, and it means editing the signature of every function between the
 * controller and the failure — order.service, payment.service, inventory,
 * settlement, the event subscribers — to carry a value none of them use. It is
 * a large diff across business logic to add an observability feature, which is
 * precisely what this phase is not allowed to do.
 *
 * `AsyncLocalStorage` is Node's built-in answer: the store follows the async
 * call chain, so a service reads the current request's id without being told
 * about it and without a single signature changing. It is stable since Node 16
 * and this project requires 20+.
 *
 * WHAT IT COSTS
 * -------------
 * A small, real overhead per async hop, and one genuine sharp edge: work that
 * OUTLIVES the request — a promise nobody awaited, a subscriber fired by an
 * event emitter — may run inside or outside the store depending on where it was
 * scheduled. That is not a bug to be fixed here; it is why `requestId` is
 * OPTIONAL in every consumer below. A log line with no correlation id is
 * normal for background work and must never be an error in itself.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** @typedef {{ requestId?: string, userId?: string, method?: string, path?: string }} RequestContext */

const storage = new AsyncLocalStorage();

/**
 * Run `fn` with `context` bound to the current async chain.
 *
 * Everything `fn` awaits, and everything those awaits await, reads the same
 * context — until something schedules work that escapes the chain.
 */
export function runWithContext(context, fn) {
  return storage.run({ ...context }, fn);
}

/** The context for the current async chain, or `undefined` outside a request. */
export function getContext() {
  return storage.getStore();
}

/** The current correlation id, or `undefined`. Never throws, never invents one. */
export function getRequestId() {
  return storage.getStore()?.requestId;
}

/**
 * Add a field to the CURRENT context, in place.
 *
 * Used by `authenticate()` to record who the request turned out to be — the
 * user is not known when the context is created, because authentication has not
 * run yet. Mutating the existing store rather than re-running with a new one
 * means the caller does not have to wrap the rest of the request in a callback.
 *
 * A no-op outside a request, so a service may call it unconditionally.
 */
export function setContextValue(key, value) {
  const store = storage.getStore();
  if (store) store[key] = value;
}

/**
 * Escape hatch for background work that KNOWS which request caused it.
 *
 * Nothing uses it yet. It exists so that when a queue worker is written, the
 * correlation id can be carried on the job row and re-bound here, rather than
 * the worker inventing a second correlation mechanism.
 */
export const asyncLocalStorage = storage;

export default { runWithContext, getContext, getRequestId, setContextValue };
