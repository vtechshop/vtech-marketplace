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
let onIdentityChanged = null;
let renewalTimer = null;

/**
 * WHOSE SESSION A RESPONSE BELONGS TO
 * -----------------------------------
 * `sessionEpoch` moves on every time the session ends or changes hands
 * (sign-out, expiry, a different account). Every request is stamped with the
 * epoch it was sent in, and a response that comes back in a later epoch is
 * refused before any caller sees it. So a slow request sent as A — an order
 * list, the notification poll — can never land in the cache after B signs in.
 *
 * `sessionUserId` is who the app currently shows as signed in. A refresh that
 * answers with somebody else (the shared refresh cookie was replaced in another
 * tab) is an account change, never a silent one: see `refreshSession`.
 */
let sessionEpoch = 0;
let sessionUserId = null;

/** A response that arrived after the session it was requested in had ended. */
export const SESSION_CHANGED = 'SESSION_CHANGED';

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

/**
 * Registered by AuthProvider: a refresh answered for a DIFFERENT account. The
 * provider clears everything the previous account left and says so on screen.
 */
export function setIdentityChangedHandler(handler) {
  onIdentityChanged = handler;
}

/** Who the app shows as signed in, so a refresh can notice a different account. */
export function setSessionUser(userId) {
  sessionUserId = userId ?? null;
}

/**
 * End the current epoch: every request still in flight is answered with
 * SESSION_CHANGED instead of its data. Called whenever the session ends or
 * changes hands — never on an ordinary token renewal.
 */
export function bumpSessionEpoch() {
  sessionEpoch += 1;
  return sessionEpoch;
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
  // Kept on a retry: a replayed request still belongs to the epoch it began in.
  config.sessionEpoch ??= sessionEpoch;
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

function staleSessionError() {
  return new ApiRequestError('Your session changed before this finished loading.', {
    code: SESSION_CHANGED,
  });
}

const isStale = (config) => config?.sessionEpoch !== undefined && config.sessionEpoch !== sessionEpoch;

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

/**
 * One refresh at a time ACROSS TABS, not just within this one.
 *
 * Every tab shares the one single-use refresh cookie. Two tabs renewing at the
 * same moment send the same cookie, and the server's reuse detection either
 * refuses the slower one or, outside its short grace window, ends every
 * session. Holding a browser lock while the request is out makes the second
 * tab wait and then send the cookie the first one was given. Where the Web
 * Locks API is missing, this behaves exactly as before.
 */
function withRefreshLock(task) {
  const locks = globalThis.navigator?.locks;
  if (typeof locks?.request !== 'function') return task();
  return locks.request('vtech-auth-refresh', task);
}

export function refreshSession() {
  refreshPromise ??= withRefreshLock(() => apiClient.post(ENDPOINTS.auth.refresh))
    .then((response) => {
      const payload = response.data?.data ?? {};
      const nextUserId = payload.user?.id ?? null;

      /**
       * The cookie now belongs to somebody else — another tab signed in as a
       * different account. Never carry on as if nothing happened: end the old
       * epoch (so nothing in flight as the previous account lands anywhere),
       * take the new account's token, and let the provider clear the screen
       * and say who is signed in now. The request that asked for this refresh
       * was made as the previous account, so it is not replayed.
       */
      if (sessionUserId && nextUserId && nextUserId !== sessionUserId) {
        bumpSessionEpoch();
        setAccessToken(payload.accessToken ?? null);
        sessionUserId = nextUserId;
        onIdentityChanged?.(payload.user);
        throw staleSessionError();
      }

      setAccessToken(payload.accessToken ?? null);
      return payload;
    })
    .finally(() => {
      refreshPromise = null;
    });

  return refreshPromise;
}

apiClient.interceptors.response.use(
  (response) => (isStale(response.config) ? Promise.reject(staleSessionError()) : response),
  async (error) => {
    const original = error.config;
    const status = error.response?.status;

    // Answered after its session ended: nobody may see it, error or not.
    if (isStale(original)) return Promise.reject(staleSessionError());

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
      } catch (refreshError) {
        // A different account now holds the session: handled by the provider,
        // and this request (made as the previous account) is simply dropped.
        if (refreshError?.code === SESSION_CHANGED) return Promise.reject(refreshError);
        // Otherwise the refresh failed: the session is genuinely over.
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
