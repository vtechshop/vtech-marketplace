import axios from 'axios';
import { API_BASE_URL } from '@/config/env';
import { ENDPOINTS } from './endpoints';

/**
 * The single configured axios instance for the whole app.
 *
 * Two responsibilities live here so no feature has to think about them:
 *
 *   1. Attaching the access token to every request.
 *   2. Recovering from an expired access token transparently — one refresh
 *      call, with concurrent requests queued behind it rather than each firing
 *      its own refresh.
 *
 * Token storage: the access token is held in a module-scoped variable, i.e. in
 * memory. It is deliberately NOT in localStorage, which any injected script can
 * read. Losing it on refresh is fine: the httpOnly refresh cookie restores the
 * session on boot, and that cookie is unreadable from JavaScript.
 */

let accessToken = null;
let onSessionExpired = null;
let renewalTimer = null;

/**
 * When this access token stops being accepted.
 *
 * The `exp` claim is READ, never trusted: it decides only when to ask for a new
 * token, and the server verifies the signature on every request regardless. A
 * tampered `exp` can make this renew too early or too late — neither grants
 * anything, because nothing here decides what a token is allowed to do.
 */
function expiresAt(token) {
  try {
    const [, claims] = String(token).split('.');
    const json = atob(claims.replace(/-/g, '+').replace(/_/g, '/'));
    const { exp } = JSON.parse(json);
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    // Not a JWT this code can read: fall back to renewing on a 401, as before.
    return null;
  }
}

/**
 * Renew the session a minute before the access token lapses.
 *
 * Without this, expiry is discovered by FAILING: the first request after the
 * fifteen minutes — usually the notification poll — earns a 401, the
 * interceptor refreshes, and the request is retried. It recovers, but it puts a
 * 401 in the console of every signed-in person every quarter of an hour, and
 * that noise is what buries the 401s that mean something.
 *
 * A failed renewal is NOT treated as the end of the session here: the token may
 * simply have been rotated by another tab. The next request settles it — a real
 * expiry still earns its 401 and still signs the person out, through the
 * interceptor below.
 */
function scheduleRenewal(token) {
  clearTimeout(renewalTimer);
  renewalTimer = null;
  if (!token) return;

  const expiry = expiresAt(token);
  if (!expiry) return;

  const wait = expiry - Date.now() - 60_000;
  renewalTimer = setTimeout(() => refreshSession().catch(() => {}), Math.max(wait, 5_000));
}

export function setAccessToken(token) {
  accessToken = token ?? null;
  scheduleRenewal(accessToken);
}

export function getAccessToken() {
  return accessToken;
}

/** Registered by AuthProvider so a failed refresh can clear React state. */
export function setSessionExpiredHandler(handler) {
  onSessionExpired = handler;
}

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  // Required for the httpOnly refresh cookie to be sent cross-origin
  // (Vercel -> Render). Pairs with `credentials: true` in the backend CORS.
  withCredentials: true,
  timeout: 30_000,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

/**
 * Normalised error shape, so no component ever has to dig through
 * `error.response.data` or guess whether a field exists.
 */
export class ApiRequestError extends Error {
  constructor(message, { status, code, errors = [], requestId } = {}) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.errors = errors;
    this.requestId = requestId;
  }

  /** Field-keyed messages, ready to drop into form state. */
  get fieldErrors() {
    return this.errors.reduce((acc, item) => {
      const field = item.field?.replace(/^body\./, '');
      if (field) acc[field] = item.message;
      return acc;
    }, {});
  }
}

function toApiRequestError(error) {
  if (error.code === 'ECONNABORTED') {
    return new ApiRequestError('The request timed out. Please try again.', { code: 'TIMEOUT' });
  }

  if (!error.response) {
    return new ApiRequestError(
      'Cannot reach the server. Check your connection and that the API is running.',
      { code: 'NETWORK_ERROR' },
    );
  }

  const { status, data } = error.response;
  return new ApiRequestError(data?.message ?? 'Something went wrong', {
    status,
    code: data?.code,
    errors: data?.errors ?? [],
    requestId: data?.requestId,
  });
}

// --- Single-flight refresh -------------------------------------------------
// Without this, five concurrent 401s would fire five refresh calls; with
// rotation enabled on the backend, four of them would be rejected as token
// reuse and log the user out. The queue is not optional here.
//
// EVERY refresh in the app goes through this one function — the boot-time
// session restore included (`features/auth/auth.api.js`). It used to post to
// the endpoint itself, so a 401 arriving while the restore was in flight
// started a SECOND refresh against the same single-use cookie.
let refreshPromise = null;

export function refreshSession() {
  refreshPromise ??= apiClient
    .post(ENDPOINTS.auth.refresh)
    .then((response) => {
      const payload = response.data?.data ?? {};
      setAccessToken(payload.accessToken ?? null);
      return payload;
    })
    .finally(() => {
      refreshPromise = null;
    });

  return refreshPromise;
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const status = error.response?.status;

    const isAuthEndpoint =
      original?.url === ENDPOINTS.auth.refresh ||
      original?.url === ENDPOINTS.auth.login ||
      original?.url === ENDPOINTS.auth.register;

    if (status === 401 && original && !original._retried && !isAuthEndpoint) {
      original._retried = true;

      try {
        // refreshSession answers the whole session payload; the retry needs its token.
        const { accessToken: token } = await refreshSession();
        if (token) {
          original.headers.Authorization = `Bearer ${token}`;
          return apiClient(original);
        }
      } catch {
        // Refresh failed: the session is genuinely over.
      }

      setAccessToken(null);
      onSessionExpired?.();
    }

    return Promise.reject(toApiRequestError(error));
  },
);

/** Unwraps the `{ success, message, data }` envelope down to `data`. */
export async function request(config) {
  const response = await apiClient(config);
  return response.data?.data ?? response.data;
}

export const api = {
  get: (url, config) => request({ ...config, method: 'GET', url }),
  post: (url, data, config) => request({ ...config, method: 'POST', url, data }),
  put: (url, data, config) => request({ ...config, method: 'PUT', url, data }),
  patch: (url, data, config) => request({ ...config, method: 'PATCH', url, data }),
  delete: (url, config) => request({ ...config, method: 'DELETE', url }),
};

export default apiClient;
