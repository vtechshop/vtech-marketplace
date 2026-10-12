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

let refreshInFlight: Promise<string | null> | null = null;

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
async function refreshSession(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const refreshToken = await sessionStore.getRefreshToken();
    if (!refreshToken) return null;

    try {
      const response = await fetch(apiUrl('/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Client': 'mobile' },
        body: JSON.stringify({ refreshToken }),
      });

      if (!response.ok) {
        // An invalid or already-rotated token is unrecoverable. Clearing it is
        // what stops the app retrying a dead session on every launch.
        await sessionStore.clear();
        return null;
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
      return accessToken;
    } catch {
      // A network failure is NOT an invalid session. Keep the token so the
      // next attempt on a working connection can still recover — clearing it
      // here would sign people out every time they walked into a lift.
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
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

    const renewed = await refreshSession();
    if (renewed) return execute<T>(path, options, true);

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
      const renewed = await refreshSession();
      if (renewed) {
        clearTimeout(timeout);
        return requestEnvelope<T>(path, { ...options, anonymous: false }, true);
      }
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
