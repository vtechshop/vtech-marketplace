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
