/**
 * ==========================================================================
 *  THE NATIVE-CLIENT SEAM  (Phase P25)
 * ==========================================================================
 *
 * WHY THIS EXISTS
 * ---------------
 * The refresh token has always travelled as an httpOnly cookie. That is the
 * right answer for a browser: no script on the page can read it, so an XSS
 * cannot steal a 30-day credential.
 *
 * A native app has no browser, and the property that makes the cookie safe on
 * the web is unavailable to it:
 *
 *   - React Native's fetch delegates cookies to the platform HTTP stack
 *     (OkHttp on Android, NSURLSession on iOS). Whether a cookie persists
 *     across an app restart depends on the platform, the build type and
 *     whether the store was cleared — none of which the JS layer can inspect.
 *   - The JS layer cannot READ the cookie, so it cannot move the session into
 *     the Keychain / Keystore, which is where a native app's long-lived
 *     credential belongs.
 *   - It cannot reliably CLEAR it either, which is what account switching and
 *     "sign out on this device" actually require.
 *
 * So a native client has to hold the refresh token itself and store it in
 * secure platform storage. That is the standard native pattern, and it is not
 * a weakening: httpOnly protects against a threat (page script) that does not
 * exist in a native app, and expo-secure-store gives a stronger guarantee than
 * a cookie jar does.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS CHANGES, AND WHAT IT DELIBERATELY DOES NOT
 * ---------------------------------------------------------------------------
 * A request opts in with `X-Client: mobile`. For those requests only:
 *
 *   - `/auth/login`, `/auth/register` and `/auth/refresh` ALSO return
 *     `refreshToken` in the response body
 *   - `/auth/refresh` and `/auth/logout` accept the token from the request
 *     BODY as well as from the cookie
 *
 * Without the header the behaviour is byte-identical to before: the token is
 * set as a cookie, never returned in a body, and read only from the cookie.
 * The web client sends no such header and is unaffected — which is the
 * backward-compatibility proof Phase P17 asks for, and it is asserted by test.
 *
 * NOTHING ELSE CHANGES. `authService.refresh()` already took a raw token
 * string and hashed it; the cookie was only ever the controller's transport
 * choice. No rotation rule, no reuse detection, no expiry and no revocation
 * path is touched — a native session is the same session, arriving by a
 * different door.
 *
 * ---------------------------------------------------------------------------
 * WHY A HEADER RATHER THAN ALWAYS RETURNING IT
 * ---------------------------------------------------------------------------
 * Returning the refresh token in every login response would hand it to page
 * script on the web, undoing the httpOnly protection for the client that
 * actually needs it. The header makes the caller declare that it cannot use a
 * cookie, and confines the change to callers that say so.
 *
 * A browser XSS could of course set the header itself — but script that can
 * issue requests as the user can already use the session directly, so this
 * grants it nothing it did not have. The cookie's protection for ordinary web
 * traffic is untouched.
 */

/** The opt-in header. One value, so there is nothing to parse or misread. */
export const NATIVE_CLIENT_HEADER = 'x-client';
export const NATIVE_CLIENT_VALUE = 'mobile';

/**
 * Does this request come from a client that must carry its own refresh token?
 *
 * @param {import('express').Request} req
 */
export function isNativeClient(req) {
  return req.get(NATIVE_CLIENT_HEADER)?.toLowerCase().trim() === NATIVE_CLIENT_VALUE;
}

/**
 * The refresh token for this request, from wherever it legitimately arrived.
 *
 * The BODY is only consulted for a declared native client. A browser request
 * cannot smuggle a token past the cookie by putting one in the body, which
 * keeps exactly one credential path per client type.
 *
 * @param {import('express').Request} req
 * @param {string} cookieName
 */
export function readRefreshToken(req, cookieName) {
  if (isNativeClient(req)) {
    const supplied = req.body?.refreshToken;
    if (typeof supplied === 'string' && supplied.length > 0) return supplied;
  }
  return req.cookies?.[cookieName];
}

/**
 * The session payload for a response.
 *
 * Adds `refreshToken` for a native client and nothing at all for anybody else,
 * so the web response shape is unchanged down to the key set.
 *
 * @param {import('express').Request} req
 * @param {{ user: object, accessToken: string, refreshToken: string }} session
 */
export function sessionPayload(req, { user, accessToken, refreshToken }) {
  const payload = { user: user.toPublicJSON(), accessToken };
  if (isNativeClient(req)) payload.refreshToken = refreshToken;
  return payload;
}

export default { isNativeClient, readRefreshToken, sessionPayload };
