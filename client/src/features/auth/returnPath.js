/**
 * Where to go after signing in.
 *
 * ProtectedRoute stashes the page a signed-out visitor was turned away from
 * (`state.from`) and, when a session had just ended there, whose session it was
 * (`state.fromUserId`). Going back to that page is right for the same person
 * and wrong for anybody else: after A's session expires on A's order, B signing
 * in on the same tab starts at B's own dashboard, not on A's order URL.
 *
 * Used by both the sign-in page and GuestRoute, which can each be the one that
 * navigates first.
 */
export function returnPath(state, user, fallback = '/dashboard') {
  const from = state?.from?.pathname;
  if (!from) return fallback;
  const owner = state?.fromUserId ?? null;
  return !owner || owner === user?.id ? from : fallback;
}

export default returnPath;
