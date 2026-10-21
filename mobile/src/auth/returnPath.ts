/**
 * ==========================================================================
 *  WHERE SOMEBODY GOES BACK TO AFTER SIGNING IN
 * ==========================================================================
 *
 * The website's pair: `ProtectedRoute` hands the sign-in page the LOCATION the
 * visitor was turned away from, and both the sign-in page (`Login.jsx`) and
 * the guest route (`GuestRoute.jsx`) send a signed-in visitor back to it. The
 * three functions here are that pair for the app.
 *
 * A return address is a PATH INSIDE THE APP and nothing else. It grants
 * nothing — the screen that opens asks the server like any other visit — but
 * an address that could leave the app with a session attached would be an open
 * redirect, so anything that is not plainly an in-app path is refused.
 */

type Params = Record<string, string | string[] | undefined>;

/** expo-router's own bookkeeping, and the sign-in screen's own parameters. */
const NOT_THE_SCREENS = new Set(['next', 'screen', 'params']);

/**
 * The address of the screen somebody is on, to come back to.
 *
 *   pathname   the real path — `/order/66f1…`, never the file `/order/[id]`
 *   params     everything the router knows about the screen: the values that
 *              are IN the path and the ones after the `?`
 *   segments   the FILES the path matched — `['order', '[id]']`
 *
 * `segments` is what tells the two kinds of parameter apart. A key that is a
 * `[name]` (or `[...name]`) segment is already in the path and is not repeated;
 * every other key is a query value and is kept, whatever its value is — a
 * search for the word "products" on `/b2b/products` is still a search.
 *
 * A fragment arrives from the router under the key `#` and is put back as one.
 */
export function returnPath(pathname: string, params: Params = {}, segments: readonly string[] = []): string {
  const path = isAppPath(pathname) ? pathname : '/';

  const inPath = new Set<string>();
  for (const segment of segments) {
    const dynamic = /^\[(?:\.\.\.)?(.+)\]$/.exec(segment);
    if (dynamic) inPath.add(dynamic[1]);
  }

  const query: string[] = [];
  let fragment = '';
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== 'string' || value === '') continue;
    if (key === '#') {
      fragment = `#${encodeURIComponent(value)}`;
      continue;
    }
    if (NOT_THE_SCREENS.has(key) || inPath.has(key)) continue;
    query.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }

  return `${path}${query.length > 0 ? `?${query.join('&')}` : ''}${fragment}`;
}

/**
 * A return address that is safe to follow, or null.
 *
 * Safe means: a string that starts with exactly one `/`. Not `//host` (which a
 * browser, and some parsers, read as another site), not a backslash variant of
 * it, not anything with a scheme, and nothing carrying control characters.
 */
export function safeNext(next: unknown): string | null {
  if (typeof next !== 'string' || next.length === 0 || next.length > 2000) return null;
  if (!isAppPath(next)) return null;
  return next;
}

/**
 * Where a signed-in visitor on a sign-in screen is sent.
 *
 * ONE answer, used by BOTH the sign-in screen (after a successful sign-in) and
 * the navigation gate (which moves any signed-in visitor off the sign-in
 * screens). They can both act on the same sign-in, in either order; because
 * they ask this one function, they agree — whichever goes second sends the
 * visitor to the place the first already did, not to Home over the top of it.
 */
export function destinationAfterSignIn(next: unknown): string {
  return safeNext(next) ?? '/(tabs)';
}

function isAppPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  // A backslash is a slash to some URL parsers; a control character has no business here.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return false;
  // `/x://y` is still a path, but nothing this app links to looks like it.
  if (/^\/[^/?#]*:\/\//.test(value)) return false;
  return true;
}
