import { destinationAfterSignIn, returnPath } from './returnPath';

/**
 * ==========================================================================
 *  THE NAVIGATION GATE'S DECISION
 * ==========================================================================
 *
 * What the gate in `app/_layout.tsx` does, as a function of what it knows —
 * kept apart from the component so the decision can be tested without a
 * navigator. It is the website's `ProtectedRoute` and `GuestRoute`:
 *
 *   signed out, on a screen that belongs to an account
 *       -> the sign-in screen, carrying the address to come back to
 *   signed in, on a sign-in screen
 *       -> the address that was being carried, or Home
 *
 * This is where a visitor is SENT. It is not what keeps anybody out: every
 * protected screen asks the server, which decides.
 */

/** Everything that belongs to an account. The workspaces are here too. */
export const PROTECTED_GROUPS = new Set([
  'account',
  'checkout',
  // A multi-seller checkout's own screen — its orders and the one payment.
  'checkouts',
  'notifications',
  'order',
  'vendor',
  'b2b',
  'affiliate',
  'admin',
  // "Ask AI": for signed-in shoppers; it reads their own orders.
  'assistant',
]);

type Params = Record<string, string | string[] | undefined>;

export type GateDecision =
  | { kind: 'stay' }
  | { kind: 'sign-in'; next: string }
  | { kind: 'leave-sign-in'; to: string };

export function decideGate({
  isRestoring,
  isAuthenticated,
  segments,
  pathname,
  params,
}: {
  isRestoring: boolean;
  isAuthenticated: boolean;
  segments: readonly string[];
  pathname: string;
  params: Params;
}): GateDecision {
  // Until the stored session has been read, nobody is known to be signed out.
  if (isRestoring) return { kind: 'stay' };

  const group = segments[0];

  if (!isAuthenticated && typeof group === 'string' && PROTECTED_GROUPS.has(group)) {
    return { kind: 'sign-in', next: returnPath(pathname, params, segments) };
  }

  if (isAuthenticated && group === '(auth)') {
    // The same answer the sign-in screen gives after a sign-in, so the two
    // cannot send one visitor to two places.
    return { kind: 'leave-sign-in', to: destinationAfterSignIn(params.next) };
  }

  return { kind: 'stay' };
}
