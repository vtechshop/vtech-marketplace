import { PERMISSIONS } from './permissions.js';

/**
 * ==========================================================================
 *  SYSTEM ACTORS — server-side actors that are not users
 * ==========================================================================
 *
 * A system actor is a frozen object defined HERE and recognised by IDENTITY
 * (`isSystemActor` checks it is one of these exact objects). It cannot be
 * built from a request, a token or a JSON body: an object that merely looks
 * like one — same fields, same values — is not one. It has no user id, cannot
 * sign in, and holds exactly the permissions listed on it, checked the same
 * way a user's are.
 *
 * Audit rows record it as `actor: null` (the convention for system events)
 * with `actorRoles: ['SYSTEM:<name>']`, so "who did this" is never ambiguous.
 */

/** Product AI auto-approval (Phase 3.5): may approve and publish, and nothing else. */
export const AI_AUTO_APPROVE_ACTOR = Object.freeze({
  kind: 'SYSTEM',
  name: 'AI_AUTO_APPROVE',
  label: 'AI auto-approval',
  permissions: Object.freeze([PERMISSIONS.PRODUCT_APPROVE]),
});

const SYSTEM_ACTORS = new Set([AI_AUTO_APPROVE_ACTOR]);

/** Whether this is one of the defined system actors — by identity, never by shape. */
export function isSystemActor(actor) {
  return SYSTEM_ACTORS.has(actor);
}

/** Whether a system actor holds a permission. False for anything that is not a system actor. */
export function systemActorCan(actor, permission) {
  return isSystemActor(actor) && actor.permissions.includes(permission);
}

/** How a system actor appears in an audit row's `actorRoles`. */
export function systemActorRole(actor) {
  return `SYSTEM:${actor.name}`;
}
