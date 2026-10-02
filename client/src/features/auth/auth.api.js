import apiClient, { api, setAccessToken, refreshSession } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Thin wrappers over the auth endpoints.
 *
 * Each returns already-unwrapped data and takes care of storing the access
 * token, so AuthContext deals with React state only.
 */

async function withTokenCapture(promise) {
  const response = await promise;
  const payload = response.data?.data ?? {};

  if (payload.accessToken) setAccessToken(payload.accessToken);
  return payload;
}

export function register(credentials) {
  return withTokenCapture(apiClient.post(ENDPOINTS.auth.register, credentials));
}

export function login(credentials) {
  return withTokenCapture(apiClient.post(ENDPOINTS.auth.login, credentials));
}

/**
 * Restores a session on a full page load.
 *
 * The access token lives in memory and is gone after a reload; the httpOnly
 * refresh cookie survives, so this is what makes "stay signed in" work without
 * ever exposing a long-lived token to JavaScript.
 */
export function restoreSession() {
  /**
   * Through the client's single-flight refresh, not a post of its own: the
   * refresh cookie is single-use, and a 401 arriving while this restore was in
   * flight used to start a second, competing refresh against the same cookie.
   * It also stores the token, so `withTokenCapture` is not needed here.
   */
  return refreshSession();
}

/**
 * Forget this browser's session WITHOUT asking the server to end it.
 *
 * For the one case where the server already has: a password change revokes
 * every session, this one included. Calling `logout()` then would send a token
 * the server has just invalidated, be refused, and report a session expiry that
 * is not news to anybody.
 */
export function forgetSession() {
  setAccessToken(null);
}

export async function logout() {
  try {
    await apiClient.post(ENDPOINTS.auth.logout);
  } finally {
    // Clear locally even if the network call failed — the user asked to leave.
    setAccessToken(null);
  }
}

export function getCurrentUser() {
  return api.get(ENDPOINTS.users.me);
}

export function changePassword(payload) {
  return api.patch(ENDPOINTS.auth.changePassword, payload);
}

/**
 * Ask for a reset link.
 *
 * Resolves the same way whether or not the address has an account — that is
 * the server's enumeration protection, and the UI must not try to be more
 * informative than it. There is nothing useful in the response to read.
 */
export function forgotPassword(payload) {
  return api.post(ENDPOINTS.auth.forgotPassword, payload);
}

/** Redeem a reset link. No session is returned; the user signs in afterwards. */
export function resetPassword(payload) {
  return api.post(ENDPOINTS.auth.resetPassword, payload);
}
