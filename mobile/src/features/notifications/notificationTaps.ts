import { api, ApiError } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { resolveNotificationLink } from './push';
import { toAppRoute } from './notificationRoutes';

/**
 * ==========================================================================
 *  A NOTIFICATION TAP — HANDLED ONCE, AND ONLY FOR ITS OWN ACCOUNT
 * ==========================================================================
 *
 * A push carries no destination any more: generic words on the lock screen
 * and a notification id (Security Fix 2). The app turns the id into a place to
 * go by ASKING THE SERVER, as whoever is signed in at that moment:
 *
 *   POST /customer/notifications/:id/read
 *
 * That endpoint answers only the notification's own recipient (anybody else
 * gets 404, and learns nothing), marks it read as a tap should, and returns
 * the link the server built when the notification was made. So:
 *
 *   - B can never be taken to A's order by tapping A's push, or by a tap of
 *     A's that was waiting while the phone was signed out — the server says
 *     "not yours" and the tap goes nowhere;
 *   - A's tap, made while signed out, still works once A signs in.
 *
 * ONCE. A tap reaches the app up to twice — the live listener, and "the last
 * response" that a cold start reads — and the last response stays readable
 * for as long as the process lives. Every tap is claimed by its notification's
 * identifier, and the claim is never released, so no tap is ever routed twice:
 * not on a re-render, not after a sign-out, not when a different account
 * signs in.
 */

export interface TapPayload {
  /** The OS notification identifier — what "once" is counted by. */
  identifier: string;
  data: unknown;
}

const claimed = new Set<string>();
let pending: string | null = null;

/** The notification id in a push, if it carries one. */
export function notificationIdOf(data: unknown): string | null {
  const id = (data as { notificationId?: unknown } | null | undefined)?.notificationId;
  return typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) ? id : null;
}

/**
 * Claim a tap. Returns its notification id the FIRST time this tap is seen,
 * and null every time after — and for a tap with nothing to open.
 */
export function claimTap(tap: TapPayload): string | null {
  if (!tap.identifier || claimed.has(tap.identifier)) return null;
  claimed.add(tap.identifier);
  return notificationIdOf(tap.data);
}

/** A tap made while signed out, waiting for somebody to sign in. */
export function holdTap(notificationId: string): void {
  pending = notificationId;
}

/** Take the waiting tap, if any. It is gone afterwards, whatever happens. */
export function takeHeldTap(): string | null {
  const id = pending;
  pending = null;
  return id;
}

/** Drop a waiting tap — the session it belonged to has ended. */
export function dropHeldTap(): void {
  pending = null;
}

export type TapOutcome =
  | { kind: 'open'; route: string }
  | { kind: 'inbox' }
  | { kind: 'ignore' };

/**
 * Where should a tap on this notification go, for the account signed in now?
 *
 * `open`   — it is theirs, and has a screen in this app.
 * `inbox`  — it is theirs (or could not be checked, e.g. offline) but there is
 *            no screen to go to; their own notification list is safe.
 * `ignore` — it is not theirs. Go nowhere.
 */
export async function resolveTap(notificationId: string): Promise<TapOutcome> {
  try {
    const result = await api.post<{ notification?: { link?: string | null } }>(
      ENDPOINTS.customer.notifications.read(notificationId),
    );
    const route = toAppRoute(resolveNotificationLink(result.notification?.link ?? null));
    return route ? { kind: 'open', route } : { kind: 'inbox' };
  } catch (error) {
    // 404 is the server saying "not this account's". Anything else — no
    // connection, a server error — is not an answer either way, and the
    // signed-in person's own inbox reveals nothing that is not theirs.
    if (error instanceof ApiError && error.status === 404) return { kind: 'ignore' };
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return { kind: 'ignore' };
    return { kind: 'inbox' };
  }
}

/** Test seam: forget every claim and the waiting tap. */
export function __resetTapsForTests(): void {
  claimed.clear();
  pending = null;
}
