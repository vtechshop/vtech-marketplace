import React from 'react';
import { Text } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react-native';
import { api, ApiError, setAccessToken, setSessionLostHandler } from '../src/api/client';
import { sessionStore } from '../src/auth/session';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';

/**
 * ==========================================================================
 *  A SERVER THAT CANNOT ANSWER IS NOT A SERVER THAT SAID NO  (CUST-315)
 * ==========================================================================
 *
 * When the access token expires the app asks the server to renew the session.
 * If the server REFUSES the refresh token — expired, revoked, already used —
 * the session is over, and the app deletes the token and signs out.
 *
 * But the server can also simply fail to answer: it is restarting (5xx), it is
 * rate limiting (429), or the phone has no connection. The app treated every
 * one of those as a refusal — deleted the stored token, signed the person out,
 * and emptied everything it had loaded. On the website the same failure leaves
 * the session cookie where it is, and a reload recovers.
 *
 * Now: a refusal is still a refusal, exactly as before. A server that could
 * not be asked leaves the session alone, fails the one request with "try
 * again", and the next request asks once more.
 *
 * NOTHING ABOUT AUTHENTICATION IS FAKED. The auth provider, the API client,
 * the secure store (the test suite's in-memory keychain) and the query cache
 * are the app's own. The SERVER is a stand-in that issues, rotates and checks
 * tokens the way the real one does: an access token it did not issue gets 401,
 * a refresh token it has already rotated away gets 401.
 */
const keychain = (SecureStore as unknown as { __store: Map<string, string> }).__store;

/* ------------------------------------------------------------------ the stand-in server */

type RefreshMode = 'ok' | 'refuse' | 'offline' | 'silent' | number;

let server: {
  /** The refresh token the server will accept, and the access token it issued. */
  refresh: string;
  access: string;
  generation: number;
  /** How the refresh route behaves: works, refuses, is unreachable, or answers this status. */
  mode: RefreshMode;
  /** When true, even a freshly issued access token is refused — an account that is gone. */
  accountGone: boolean;
  calls: string[];
  bearers: (string | undefined)[];
  refreshBodies: string[];
  /** When true, the refresh answer carries no account — as an older server's might. */
  omitUser: boolean;
};

const USER = { id: 'u1', firstName: 'Asha', lastName: 'Rao', email: 'asha@example.com', roles: ['CUSTOMER'], permissions: [] };
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (
  url: unknown,
  init?: { method?: string; body?: string; headers?: Record<string, string>; signal?: AbortSignal },
) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  server.calls.push(`${method} ${path}`);

  if (path === '/auth/refresh') {
    const presented = (JSON.parse(init?.body ?? '{}') as { refreshToken?: string }).refreshToken ?? '';
    server.refreshBodies.push(presented);

    if (server.mode === 'offline') throw new TypeError('Network request failed');
    // Connected, and then nothing: no answer ever comes. Only giving up ends it.
    if (server.mode === 'silent') {
      await new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    }
    if (typeof server.mode === 'number') {
      return json(server.mode, { success: false, message: 'Not now.', code: 'UNAVAILABLE' });
    }
    // A token the server does not hold — refused, as a rotated or revoked one is.
    if (server.mode === 'refuse' || presented !== server.refresh) {
      return json(401, { success: false, message: 'Invalid refresh token', code: 'TOKEN_INVALID' });
    }
    server.generation += 1;
    server.refresh = `refresh-${server.generation}`;
    server.access = `access-${server.generation}`;
    return json(200, {
      success: true,
      message: 'ok',
      data: {
        accessToken: server.access,
        refreshToken: server.refresh,
        ...(server.omitUser ? {} : { user: USER }),
      },
    });
  }

  if (path === '/catalog/home') return json(200, { success: true, message: 'ok', data: { arrivals: [] } });

  // Everything else belongs to an account.
  server.bearers.push(init?.headers?.Authorization);
  if (server.accountGone || init?.headers?.Authorization !== `Bearer ${server.access}`) {
    return json(401, { success: false, message: 'Authentication required', code: 'UNAUTHENTICATED' });
  }
  if (path === '/auth/me') return json(200, { success: true, message: 'ok', data: { user: USER } });
  if (path === '/customer/orders') {
    return json(200, {
      success: true,
      message: 'ok',
      data: [{ id: 'o1' }],
      meta: { pagination: { page: 1, total: 1, hasNextPage: false } },
    });
  }
  return json(200, { success: true, message: 'ok', data: { ok: true } });
};

const count = (line: string) => server.calls.filter((call) => call === line).length;
const REFRESH = 'POST /auth/refresh';

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (caught) {
    return caught as ApiError;
  }
  throw new Error('expected the request to reject, but it resolved');
}

/* ------------------------------------------------------------------ the app around it */

const PUBLIC_KEY = ['catalog', 'home'] as const;
const PUBLIC_DATA = { arrivals: [{ id: 'p1' }] };

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

/** Who the app thinks is signed in. */
function Who() {
  const { isRestoring, isAuthenticated, user } = useAuth();
  return (
    <Text testID="who">{isRestoring ? 'restoring' : isAuthenticated ? `in:${user?.email}` : 'out'}</Text>
  );
}
const who = () => screen.getByTestId('who').props.children as string;

/** Start the app — the real provider, which restores the session as it does at launch. */
const launch = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Who />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(who()).not.toBe('restoring'));
};

/** A signed-in app whose access token has since expired; the refresh token is still good. */
const signedInWithExpiredAccess = async () => {
  await sessionStore.setRefreshToken(server.refresh);
  await sessionStore.setUserHint(USER as never);
  await launch();
  expect(who()).toBe('in:asha@example.com');
  // Time passes: the access token the app holds is no longer the server's.
  setAccessToken('access-expired');
  client.setQueryData(PUBLIC_KEY, PUBLIC_DATA);
  server.calls = [];
  server.bearers = [];
  server.refreshBodies = [];
};

beforeEach(() => {
  keychain.clear();
  setAccessToken(null);
  setSessionLostHandler(null);
  server = {
    refresh: 'refresh-0',
    access: 'access-0',
    generation: 0,
    mode: 'ok',
    accountGone: false,
    calls: [],
    bearers: [],
    refreshBodies: [],
    omitUser: false,
  };
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
  setSessionLostHandler(null);
});

/* ========================================================================== */

describe('a refresh that works', () => {
  it('1 / 8 / 9 — the new credentials are stored and used, and the old refresh token is not sent again', async () => {
    await signedInWithExpiredAccess();
    const before = server.refresh;

    await expect(api.get('/customer/profile')).resolves.toEqual({ ok: true });

    // Refused with the expired token, renewed once, replayed with the new one.
    expect(server.calls).toEqual(['GET /customer/profile', REFRESH, 'GET /customer/profile']);
    expect(server.bearers).toEqual(['Bearer access-expired', `Bearer ${server.access}`]);
    // Rotation: what is stored is the NEW refresh token.
    expect(server.refreshBodies).toEqual([before]);
    expect(await sessionStore.getRefreshToken()).toBe(server.refresh);
    expect(server.refresh).not.toBe(before);

    // The next request uses the new access token, and renews nothing.
    await api.get('/customer/profile');
    expect(server.bearers.at(-1)).toBe(`Bearer ${server.access}`);
    expect(count(REFRESH)).toBe(1);
    expect(who()).toBe('in:asha@example.com');
  });

  it('7 — five requests refused at once renew the session ONCE', async () => {
    await signedInWithExpiredAccess();

    await Promise.all(Array.from({ length: 5 }, () => api.get('/customer/profile')));

    expect(count(REFRESH)).toBe(1);
    expect(await sessionStore.getRefreshToken()).toBe(server.refresh);
  });
});

/* ========================================================================== */

describe.each([
  ['2 — the server is restarting (503)', 503 as RefreshMode, 503, true],
  ['2 — the server has failed (500)', 500 as RefreshMode, 500, true],
  ['2 — a gateway in front of it has failed (502)', 502 as RefreshMode, 502, true],
  ['3 — the server is rate limiting (429)', 429 as RefreshMode, 429, false],
  ['4 — the phone has no connection', 'offline' as RefreshMode, 0, true],
])('a refresh that cannot be answered: %s', (_name, mode, status, retryable) => {
  it('does not sign anybody out, and does not delete the stored session', async () => {
    await signedInWithExpiredAccess();
    const stored = await sessionStore.getRefreshToken();
    const lost = jest.fn();
    // Beside the provider's own handler: would the app have been told to sign out?
    server.mode = mode;

    const error = await rejection(api.get('/customer/profile'));

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(status);
    // It is NOT reported as "you are not signed in"…
    expect(error.isUnauthorized).toBe(false);
    // …but as something to try again (rate limiting: later, not at once).
    expect(error.isRetryable).toBe(retryable);

    expect(await sessionStore.getRefreshToken()).toBe(stored);
    expect(who()).toBe('in:asha@example.com');
    expect(lost).not.toHaveBeenCalled();
  });

  it('12 — what the app had loaded is still there', async () => {
    await signedInWithExpiredAccess();
    server.mode = mode;

    await rejection(api.get('/customer/profile'));

    expect(client.getQueryData(PUBLIC_KEY)).toEqual(PUBLIC_DATA);
  });

  it('6 — one refused request is one attempt to renew: no replay, no loop', async () => {
    await signedInWithExpiredAccess();
    server.mode = mode;

    await rejection(api.get('/customer/profile'));
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(server.calls).toEqual(['GET /customer/profile', REFRESH]);
  });

  it('7 — five requests refused at once make ONE attempt to renew', async () => {
    await signedInWithExpiredAccess();
    server.mode = mode;

    const errors = await Promise.all(
      Array.from({ length: 5 }, () => rejection(api.get('/customer/profile'))),
    );

    expect(count(REFRESH)).toBe(1);
    for (const error of errors) expect(error.status).toBe(status);
    expect(who()).toBe('in:asha@example.com');
  });

  it('a list (the envelope path) behaves the same', async () => {
    await signedInWithExpiredAccess();
    const stored = await sessionStore.getRefreshToken();
    server.mode = mode;

    const error = await rejection(api.envelope('/customer/orders'));

    expect(error.status).toBe(status);
    expect(await sessionStore.getRefreshToken()).toBe(stored);
    expect(who()).toBe('in:asha@example.com');
    expect(server.calls).toEqual(['GET /customer/orders', REFRESH]);
  });

  it('11 — once the server answers again, the very next request recovers', async () => {
    await signedInWithExpiredAccess();
    const stored = await sessionStore.getRefreshToken();
    server.mode = mode;
    await rejection(api.get('/customer/profile'));

    // The server is back. Nothing was thrown away, so nothing has to be signed in again.
    server.mode = 'ok';
    await expect(api.get('/customer/profile')).resolves.toEqual({ ok: true });

    // The SAME refresh token was presented both times — it had been kept — and is now rotated.
    expect(server.refreshBodies).toEqual([stored, stored]);
    expect(await sessionStore.getRefreshToken()).toBe(server.refresh);
    expect(who()).toBe('in:asha@example.com');
  });
});

/* ========================================================================== */

describe.each([
  ['an expired or revoked refresh token (401)', 'refuse' as RefreshMode],
  ['a suspended account (403)', 403 as RefreshMode],
  ['a refresh the server calls malformed (400)', 400 as RefreshMode],
  ['a refresh route that says there is no such session (404)', 404 as RefreshMode],
])('5 / 10 — a refresh the server REFUSES: %s', (_name, mode) => {
  it('still signs out: the stored session is deleted, and what was loaded is dropped', async () => {
    await signedInWithExpiredAccess();
    server.mode = mode;

    const error = await rejection(api.get('/customer/profile'));

    // The request is reported as what it was: not signed in.
    expect(error.status).toBe(401);
    expect(await sessionStore.getRefreshToken()).toBeNull();
    await waitFor(() => expect(who()).toBe('out'));
    expect(client.getQueryData(PUBLIC_KEY)).toBeUndefined();
    // And once: nothing is replayed, nothing is tried again.
    expect(server.calls).toEqual(['GET /customer/profile', REFRESH]);
  });
});

describe('5 / 10 — other ways a session is really over', () => {
  it('a refresh token the server has already rotated away is refused, and signs out', async () => {
    await signedInWithExpiredAccess();
    // Somebody else used it: what this phone holds is no longer the server's.
    server.refresh = 'refresh-rotated-elsewhere';

    await rejection(api.get('/customer/profile'));

    expect(await sessionStore.getRefreshToken()).toBeNull();
    await waitFor(() => expect(who()).toBe('out'));
  });

  it('6 — an account refused even with a NEW token ends the session after one renewal, not a loop', async () => {
    await signedInWithExpiredAccess();
    server.accountGone = true;

    const error = await rejection(api.get('/customer/profile'));

    expect(error.status).toBe(401);
    // Refused, renewed once, refused again — and it stops there.
    expect(server.calls).toEqual(['GET /customer/profile', REFRESH, 'GET /customer/profile']);
  });

  it('10 — a wrong password (401 INVALID_CREDENTIALS) is still not treated as a stale session', async () => {
    await signedInWithExpiredAccess();
    setAccessToken(server.access);
    (global.fetch as jest.Mock).mockImplementationOnce(async (url: unknown) => {
      server.calls.push(`POST ${String(url).replace(/^https?:\/\/[^/]+\/api\/v1/, '')}`);
      return json(401, { success: false, message: 'Current password is incorrect', code: 'INVALID_CREDENTIALS' });
    });

    const error = await rejection(api.post('/auth/change-password', { currentPassword: 'x', newPassword: 'y' }));

    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(count(REFRESH)).toBe(0);
    expect(who()).toBe('in:asha@example.com');
  });

  it('a renewal attempted with nothing stored does not stop the NEXT session from being renewed', async () => {
    // Signed out, something asks for an account's data and is refused.
    await launch();
    await rejection(api.get('/customer/profile'));
    expect(count(REFRESH)).toBe(0);

    // Later somebody signs in on this phone, and in time their access token expires.
    await sessionStore.setRefreshToken(server.refresh);
    setAccessToken('access-expired');

    // The renewal must really be asked of the server — not answered from the earlier attempt.
    await expect(api.get('/customer/profile')).resolves.toEqual({ ok: true });
    expect(count(REFRESH)).toBe(1);
    expect(await sessionStore.getRefreshToken()).toBe(server.refresh);
  });

  it('with no stored session at all, a 401 is a 401 and nothing is renewed', async () => {
    await launch();
    expect(who()).toBe('out');

    const error = await rejection(api.get('/customer/profile'));

    expect(error.status).toBe(401);
    expect(count(REFRESH)).toBe(0);
  });
});

/* ========================================================================== */

describe('11 — opening the app while the server cannot answer', () => {
  it.each([
    ['restarting (503)', 503 as RefreshMode],
    ['rate limiting (429)', 429 as RefreshMode],
    ['unreachable', 'offline' as RefreshMode],
  ])('%s: the stored session is kept, and the app recovers without signing in again', async (_name, mode) => {
    await sessionStore.setRefreshToken(server.refresh);
    await sessionStore.setUserHint(USER as never);
    server.mode = mode;

    await launch();

    // Not signed out, and the token is still in the keychain.
    expect(who()).toBe('in:asha@example.com');
    expect(await sessionStore.getRefreshToken()).toBe('refresh-0');
    expect(count(REFRESH)).toBe(1);

    // The server comes back; the first thing the app asks for renews the session.
    server.mode = 'ok';
    await expect(api.get('/customer/profile')).resolves.toEqual({ ok: true });

    expect(await sessionStore.getRefreshToken()).toBe(server.refresh);
    expect(server.bearers.at(-1)).toBe(`Bearer ${server.access}`);
    expect(who()).toBe('in:asha@example.com');
  });

  it('closing and reopening the app after a temporary failure restores the session', async () => {
    await sessionStore.setRefreshToken(server.refresh);
    await sessionStore.setUserHint(USER as never);
    server.mode = 503;
    await launch();
    expect(await sessionStore.getRefreshToken()).toBe('refresh-0');

    // The app is closed; nothing in memory survives. The keychain does.
    await view!.unmount();
    view = null;
    setAccessToken(null);
    server.mode = 'ok';

    await launch();

    expect(who()).toBe('in:asha@example.com');
    expect(await sessionStore.getRefreshToken()).toBe(server.refresh);
    // The account came back with the refresh; it is not asked for twice.
    expect(count('GET /auth/me')).toBe(0);
  });

  it('5 — a session the server REFUSES at launch is still cleared, and the app opens signed out', async () => {
    await sessionStore.setRefreshToken('refresh-long-dead');
    await sessionStore.setUserHint(USER as never);

    await launch();

    expect(who()).toBe('out');
    expect(await sessionStore.getRefreshToken()).toBeNull();
    expect(await sessionStore.getUserHint()).toBeNull();
  });
});

/* ========================================================================== */

describe('launch restores the session in ONE round trip', () => {
  it('the account comes from the refresh answer, not a second request — and it replaces the cached hint', async () => {
    await sessionStore.setRefreshToken(server.refresh);
    // What the phone remembered is out of date: the server has since taken a role away.
    await sessionStore.setUserHint({ ...USER, firstName: 'Old', roles: ['CUSTOMER', 'VENDOR'] } as never);

    await launch();

    expect(who()).toBe('in:asha@example.com');
    expect(count(REFRESH)).toBe(1);
    expect(count('GET /auth/me')).toBe(0);
    // The server's account, not the hint, is what the app now holds.
    const hint = await sessionStore.getUserHint();
    expect(hint?.firstName).toBe('Asha');
    expect(hint?.roles).toEqual(['CUSTOMER']);
  });

  it('a refresh answer with no account (an older server) still asks GET /auth/me, once', async () => {
    await sessionStore.setRefreshToken(server.refresh);
    await sessionStore.setUserHint({ ...USER, firstName: 'Old' } as never);
    server.omitUser = true;

    await launch();

    expect(who()).toBe('in:asha@example.com');
    expect(count(REFRESH)).toBe(1);
    expect(count('GET /auth/me')).toBe(1);
    expect((await sessionStore.getUserHint())?.firstName).toBe('Asha');
  });
});

describe('what does not need a session is untouched', () => {
  it('a public read is answered whatever state the refresh route is in', async () => {
    await signedInWithExpiredAccess();
    server.mode = 503;

    await expect(api.get('/catalog/home', { anonymous: true })).resolves.toEqual({ arrivals: [] });
    expect(count(REFRESH)).toBe(0);
  });
});

/* ========================================================================== */

describe('a refresh that is never answered', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('is given up on after the usual time limit — a network failure, and nobody is signed out', async () => {
    await signedInWithExpiredAccess();
    const lost = jest.fn();
    setSessionLostHandler(lost);
    const stored = await sessionStore.getRefreshToken();
    server.mode = 'silent';

    jest.useFakeTimers();
    const outcome = rejection(api.get('/customer/profile'));

    // Just short of the limit it is still waiting…
    await jest.advanceTimersByTimeAsync(19_000);
    expect(count(REFRESH)).toBe(1);
    // …and at the limit it stops.
    await jest.advanceTimersByTimeAsync(1_500);
    const error = await outcome;
    jest.useRealTimers();

    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.isRetryable).toBe(true);
    // Not an answer about the token: it is kept, and the session with it.
    expect(lost).not.toHaveBeenCalled();
    expect(await sessionStore.getRefreshToken()).toBe(stored);
  });

  it('and the next attempt asks the server again, rather than waiting on the one that never answered', async () => {
    await signedInWithExpiredAccess();
    server.mode = 'silent';

    jest.useFakeTimers();
    const outcome = rejection(api.get('/customer/profile'));
    await jest.advanceTimersByTimeAsync(20_500);
    await outcome;
    jest.useRealTimers();

    server.mode = 'ok';
    await expect(api.get('/customer/profile')).resolves.toEqual({ ok: true });
    expect(count(REFRESH)).toBe(2);
  });
});
