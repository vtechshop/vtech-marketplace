import { apiUrl, env } from '../config/env';
import { sessionStore } from '../auth/session';

/**
 * ==========================================================================
 *  THE MOBILE API CLIENT  (Phase P5)
 * ==========================================================================
 *
 * One place that talks to the backend. Everything else calls through it, which
 * is what makes the rules below true everywhere rather than in the paths
 * somebody remembered.
 *
 * WHAT IT GUARANTEES
 * ------------------
 *   - one base URL, from `config/env.ts`
 *   - a timeout on every request, so a dead network fails in seconds
 *   - one refresh in flight at a time, and never a refresh loop
 *   - errors normalised into one shape the UI can render
 *   - no token, credential or request body in any log
 *   - a mutation is retried ONLY when the caller says it is safe
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It makes no business decisions. It does not know whether an order can be
 * cancelled, whether stock is available, or whether a payout may proceed. The
 * server owns all of that (Phase P3) and this client only carries the question
 * and the answer.
 */

/** The server's envelope: `{ success, message, data, meta }`. */
export interface ApiEnvelope<T> {
  success: boolean;
  message: string;
  data: T;
  meta?: {
    pagination?: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNextPage: boolean;
      hasPrevPage: boolean;
    };
    [key: string]: unknown;
  };
  errors?: { field: string; message: string; code?: string }[];
  code?: string;
  requestId?: string;
}

/**
 * One error shape for the whole app.
 *
 * A screen should never have to tell an HTTP failure from a JSON parse failure
 * from a dropped connection — it needs to know whether to show a message, a
 * retry button, or send the user to sign in.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors: { field: string; message: string }[];
  readonly requestId?: string;
  readonly isNetworkError: boolean;

  constructor(init: {
    message: string;
    status: number;
    code?: string;
    fieldErrors?: { field: string; message: string }[];
    requestId?: string;
    isNetworkError?: boolean;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code ?? 'UNKNOWN';
    this.fieldErrors = init.fieldErrors ?? [];
    this.requestId = init.requestId;
    this.isNetworkError = init.isNetworkError ?? false;
  }

  /** The session is gone; the caller should send the user to sign in. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  /** Signed in, but not allowed. Never resolved by retrying or re-authing. */
  get isForbidden(): boolean {
    return this.status === 403;
  }

  /** Validation. `fieldErrors` names the offending inputs. */
  get isValidation(): boolean {
    return this.status === 422;
  }

  /** Worth offering a retry button for. */
  get isRetryable(): boolean {
    return this.isNetworkError || this.status === 0 || this.status >= 500;
  }
}

/* ========================================================================== *
 * Access token — memory only. See auth/session.ts for why.
 * ========================================================================== */

let accessToken: string | null = null;
let onSessionLost: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

/** Called when the session cannot be recovered, so the app can navigate. */
export function setSessionLostHandler(handler: (() => void) | null): void {
  onSessionLost = handler;
}

/* ========================================================================== *
 * Refresh — single flight
 * ========================================================================== */


/**
 * Exchange the stored refresh token for a new session.
 *
 * SINGLE FLIGHT. Five screens mounting at once produce five 401s; without this
 * they produce five refreshes, four of which present an already-rotated token.
 * The server treats a replayed refresh token as theft and revokes every
 * session — so a naive client would sign itself out on every cold start.
 *
 * Sends `X-Client: mobile`, which is what makes the server read the token from
 * the body and return the rotated one there. See server/src/modules/auth/
 * nativeClient.js.
 */
/**
 * WHAT AN ATTEMPT TO RENEW THE SESSION CAME TO. Three different things, and
 * they must not be confused:
 *
 *   renewed      the server issued a new access token (and rotated the refresh
 *                token). Carry on.
 *
 *   rejected     the server looked at the refresh token and REFUSED it —
 *                expired, revoked, already used, the account suspended — or
 *                there was none to send. The session is over: the stored token
 *                is deleted and the app signs out. Nothing below softens this.
 *
 *   unavailable  the server never gave an answer ABOUT THE TOKEN: it was down
 *                or restarting (5xx), it was rate limiting (429), it timed out
 *                (408), or it could not be reached at all. That says nothing
 *                about whether the session is good. The stored token is KEPT,
 *                nobody is signed out, and the request that needed the session
 *                fails with an error that says "try again" — the next request
 *                asks once more. On the website the same failure leaves the
 *                session cookie in place, and a reload recovers.
 *
 * "Unavailable" is decided by a short list of statuses, on purpose. Anything
 * else the server says about a refresh token — 400, 401, 403, 404, 422 — is
 * its verdict on the token, and is treated as a refusal.
 */
type RefreshOutcome =
  | { kind: 'renewed'; accessToken: string; user: unknown }
  | { kind: 'rejected' }
  | { kind: 'unavailable'; error: ApiError };

/** A status that means "not now", not "no". */
const isTemporary = (status: number) => status >= 500 || status === 429 || status === 408;

const sessionUnavailable = (status: number, isNetworkError = false) =>
  new ApiError({
    status,
    isNetworkError,
    code: isNetworkError ? 'NETWORK_ERROR' : 'SESSION_REFRESH_UNAVAILABLE',
    message: isNetworkError
      ? 'No connection. Check your network and try again.'
      : status === 429
        ? 'Too many requests just now. Please wait a moment and try again.'
        : 'We could not confirm your session just now. Please try again.',
  });

let refreshInFlight: Promise<RefreshOutcome> | null = null;

async function renewSession(): Promise<RefreshOutcome> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async (): Promise<RefreshOutcome> => {
    // The same limit every other request has. Without one, a network that
    // connects and then never answers left this "in flight" for good: launch
    // sat on "Restoring your session…" and every later 401 waited on it too.
    // Running out of time is a network failure — the token is kept.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

    try {
      // INSIDE the `try`, so that `finally` below always runs. Read outside it,
      // an attempt with nothing stored returned early and left this marked as
      // "in flight" for good — and every later attempt was handed that same
      // finished answer without asking the server anything.
      const refreshToken = await sessionStore.getRefreshToken();
      if (!refreshToken) return { kind: 'rejected' };

      const response = await fetch(apiUrl('/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client': 'mobile' },
        body: JSON.stringify({ refreshToken }),
        signal: controller.signal,
      });

      if (!response.ok) {
        // The server is not answering questions right now. That is not an
        // answer about this token: it is kept, to be tried again.
        if (isTemporary(response.status)) {
          return { kind: 'unavailable', error: sessionUnavailable(response.status) };
        }

        // An invalid or already-rotated token is unrecoverable. Clearing it is
        // what stops the app retrying a dead session on every launch.
        await sessionStore.clear();
        return { kind: 'rejected' };
      }

      const payload = (await response.json()) as ApiEnvelope<{
        accessToken: string;
        refreshToken?: string;
        user: unknown;
      }>;

      if (payload.data?.refreshToken) {
        await sessionStore.setRefreshToken(payload.data.refreshToken);
      }

      accessToken = payload.data.accessToken;
      // The refresh answer carries the account as the server holds it now —
      // the same `toPublicJSON()` that GET /auth/me returns, read from the
      // database in the same request. Launch uses it instead of asking again.
      return { kind: 'renewed', accessToken, user: payload.data?.user ?? null };
    } catch {
      // A network failure is NOT an invalid session. Keep the token so the
      // next attempt on a working connection can still recover — clearing it
      // here would sign people out every time they walked into a lift.
      return { kind: 'unavailable', error: sessionUnavailable(0, true) };
    } finally {
      clearTimeout(timeout);
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

/**
 * The access token, or `null` when there is none to be had right now — for the
 * launch-time restore. `null` covers both "refused" (the stored token is gone)
 * and "unavailable" (it is still there); the caller tells them apart by
 * looking at the store, as it always has.
 */
async function refreshSession(): Promise<string | null> {
  const outcome = await renewSession();
  return outcome.kind === 'renewed' ? outcome.accessToken : null;
}

/**
 * The launch-time restore, in ONE round trip: the access token, and the
 * account the server sent back with it.
 *
 * `null` means the same as `refreshSession`'s `null`. `user` is whatever the
 * server put in the answer — the caller checks it, and falls back to GET
 * /auth/me when it is missing (an older server) or not an account.
 */
async function restoreSession(): Promise<{ accessToken: string; user: unknown } | null> {
  const outcome = await renewSession();
  return outcome.kind === 'renewed' ? { accessToken: outcome.accessToken, user: outcome.user } : null;
}

/* ========================================================================== *
 * Request
 * ========================================================================== */

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  params?: Record<string, string | number | boolean | undefined | null>;
  /** Milliseconds. */
  timeout?: number;
  /** Skip the Authorization header — login, register, public catalogue. */
  anonymous?: boolean;
  signal?: AbortSignal;
  /** Multipart upload; the caller supplies the FormData. */
  formData?: FormData;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function buildUrl(path: string, params?: RequestOptions['params']): string {
  const url = apiUrl(path);
  if (!params) return url;

  const query = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&');

  return query ? `${url}?${query}` : url;
}

/**
 * Turn any failure into an ApiError.
 *
 * The server's own error envelope is preferred when there is one. A response
 * that is not JSON at all — a proxy's HTML error page, a 502 from the platform
 * — must not surface as "Unexpected token < in JSON", which tells a user
 * nothing and a developer almost nothing.
 */
async function toApiError(response: Response): Promise<ApiError> {
  let payload: ApiEnvelope<unknown> | null = null;
  try {
    payload = (await response.json()) as ApiEnvelope<unknown>;
  } catch {
    payload = null;
  }

  return new ApiError({
    status: response.status,
    message:
      payload?.message ??
      (response.status >= 500
        ? 'Something went wrong on our side. Please try again.'
        : 'That request could not be completed.'),
    code: payload?.code,
    fieldErrors: payload?.errors?.map((e) => ({ field: e.field, message: e.message })),
    requestId: payload?.requestId,
  });
}

async function execute<T>(path: string, options: RequestOptions, isRetry: boolean): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeout ?? DEFAULT_TIMEOUT_MS);

  // A caller-supplied signal (a screen unmounting) must also abort.
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    // Declares that this client holds its own refresh token.
    'X-Client': 'mobile',
  };

  if (!options.anonymous && accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  let body: string | FormData | undefined;
  if (options.formData) {
    // Content-Type is deliberately NOT set: fetch must add the multipart
    // boundary itself, and setting it by hand produces an unparseable body.
    body = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path, options.params), {
      method: options.method ?? 'GET',
      headers,
      body,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);

    const aborted = (error as Error)?.name === 'AbortError';
    throw new ApiError({
      status: 0,
      isNetworkError: true,
      code: aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: aborted
        ? 'That took too long. Check your connection and try again.'
        : 'No connection. Check your network and try again.',
    });
  } finally {
    clearTimeout(timeout);
  }

  /**
   * 401 → refresh once, then replay.
   *
   * `isRetry` is the loop guard: a second 401 after a successful refresh means
   * the session is genuinely finished, not that the token was stale. Without
   * it a revoked account refreshes and retries for ever.
   */
  if (response.status === 401 && !isRetry && !options.anonymous) {
    const failure = await toApiError(response);

    // NOT EVERY 401 IS A STALE SESSION. "Change password" answers 401
    // INVALID_CREDENTIALS when the CURRENT password typed into the form is
    // wrong — the session is fine. Refreshing and replaying that would send the
    // wrong password a second time, and count twice against the account.
    if (failure.code === 'INVALID_CREDENTIALS') throw failure;

    const outcome = await renewSession();
    if (outcome.kind === 'renewed') return execute<T>(path, options, true);

    // The server could not be asked. The session is NOT given up: the stored
    // token stays, nobody is signed out, and this request fails as "try again".
    if (outcome.kind === 'unavailable') throw outcome.error;

    accessToken = null;
    onSessionLost?.();
    throw failure;
  }

  if (!response.ok) throw await toApiError(response);

  if (response.status === 204) return undefined as T;

  const payload = (await response.json()) as ApiEnvelope<T>;
  return payload.data;
}

/**
 * The raw envelope, for endpoints whose `meta` carries meaning — pagination,
 * and the sponsored placements that must stay OUT of the organic array.
 */
export async function requestEnvelope<T>(
  path: string,
  options: RequestOptions = {},
  isRetry = false,
): Promise<ApiEnvelope<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeout ?? DEFAULT_TIMEOUT_MS);

  // A caller-supplied signal (a list whose filter changed, a screen unmounting)
  // must also abort, as it does for every other request.
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const headers: Record<string, string> = { Accept: 'application/json', 'X-Client': 'mobile' };
  if (!options.anonymous && accessToken) headers.Authorization = `Bearer ${accessToken}`;

  try {
    const response = await fetch(buildUrl(path, options.params), {
      method: options.method ?? 'GET',
      headers,
      signal: controller.signal,
    });

    // The same loop guard as `execute`: refresh ONCE, replay ONCE. A second 401
    // after a successful refresh means the session is finished — without the
    // guard a list screen would refresh and retry for ever.
    if (response.status === 401 && !isRetry && !options.anonymous) {
      const outcome = await renewSession();
      if (outcome.kind === 'renewed') {
        clearTimeout(timeout);
        return requestEnvelope<T>(path, { ...options, anonymous: false }, true);
      }
      // As in `execute`: a server that could not be asked is not a refusal.
      if (outcome.kind === 'unavailable') throw outcome.error;

      accessToken = null;
      onSessionLost?.();
    }

    if (!response.ok) throw await toApiError(response);
    return (await response.json()) as ApiEnvelope<T>;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError({
      status: 0,
      isNetworkError: true,
      code: 'NETWORK_ERROR',
      message: 'No connection. Check your network and try again.',
    });
  } finally {
    clearTimeout(timeout);
  }
}

export const api = {
  get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    execute<T>(path, { ...options, method: 'GET' }, false),

  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    execute<T>(path, { ...options, method: 'POST', body }, false),

  put: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    execute<T>(path, { ...options, method: 'PUT', body }, false),

  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    execute<T>(path, { ...options, method: 'PATCH', body }, false),

  delete: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    execute<T>(path, { ...options, method: 'DELETE' }, false),

  envelope: requestEnvelope,

  /** Exposed for the auth flow and for tests. Never called by a screen. */
  refreshSession,
  restoreSession,
};

/**
 * Development-only logging.
 *
 * Method, path and status. Never a header, never a body, never a token — a
 * Metro log is visible to anyone watching the terminal, and release builds
 * must not log requests at all.
 */
export function logRequest(method: string, path: string, status: number): void {
  if (!env.isDevelopment) return;
  console.log(`[api] ${method} ${path} → ${status}`);
}

export default api;
