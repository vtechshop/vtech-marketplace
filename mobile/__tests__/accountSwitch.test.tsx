import React, { useEffect } from 'react';
import { Text } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { api, setAccessToken, setSessionLostHandler } from '../src/api/client';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';

/**
 * ==========================================================================
 *  ONE ACCOUNT'S DATA NEVER OUTLIVES ITS SESSION — ON THE PHONE
 * ==========================================================================
 *
 * The same guarantee the website makes (`client/tests/e2e/specs/70-session-
 * isolation.spec.js`): when A signs out and B signs in on the same handset,
 * nothing of A's is ever on screen again — not from the cache, and not from a
 * slow answer to a request A made. And signing out works on this device even
 * when the server cannot be reached.
 *
 * The auth provider, API client, secure store and query cache are the app's
 * own. The server is a stand-in that knows two people and answers each one's
 * address list by the token presented.
 */
jest.mock('../src/features/notifications/deviceRegistration', () => ({
  unregisterDevice: jest.fn(async () => {}),
  registerDevice: jest.fn(async () => ({ registered: false, reason: 'UNSUPPORTED' })),
  forgetDevice: jest.fn(async () => {}),
  clearDeliveredNotifications: jest.fn(async () => {}),
}));

const keychain = (SecureStore as unknown as { __store: Map<string, string> }).__store;

const PEOPLE = {
  'alpha@example.com': { id: 'uA', firstName: 'Alpha', lastName: 'Tester', email: 'alpha@example.com', roles: ['CUSTOMER'], permissions: [] },
  'bravo@example.com': { id: 'uB', firstName: 'Bravo', lastName: 'Tester', email: 'bravo@example.com', roles: ['CUSTOMER'], permissions: [] },
} as const;
const STREET = { uA: '12 Alpha Avenue', uB: '34 Bravo Boulevard' } as const;

let server: {
  tokens: Map<string, keyof typeof STREET>;
  issued: number;
  logoutOffline: boolean;
  /** When set, the next address request for this user waits for `release`. */
  holdFor: keyof typeof STREET | null;
  held: Promise<void> | null;
  release: () => void;
  calls: string[];
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  server.calls.push(`${method} ${path}`);

  if (path === '/auth/login') {
    const { email } = JSON.parse(init?.body ?? '{}') as { email: keyof typeof PEOPLE };
    const user = PEOPLE[email];
    server.issued += 1;
    const access = `access-${server.issued}`;
    server.tokens.set(access, user.id);
    return json(200, { success: true, message: 'ok', data: { user, accessToken: access, refreshToken: `refresh-${server.issued}` } });
  }
  if (path === '/auth/logout') {
    if (server.logoutOffline) throw new TypeError('Network request failed');
    return json(200, { success: true, message: 'Signed out' });
  }

  const bearer = init?.headers?.Authorization?.replace(/^Bearer /, '') ?? '';
  const owner = server.tokens.get(bearer);
  if (!owner) return json(401, { success: false, message: 'Authentication required' });

  if (path === '/customer/addresses') {
    if (server.holdFor === owner && server.held) {
      server.holdFor = null;
      await server.held;
    }
    return json(200, { success: true, message: 'ok', data: { addresses: [{ id: `addr-${owner}`, line1: STREET[owner] }] } });
  }
  return json(200, { success: true, message: 'ok', data: {} });
};

/* ------------------------------------------------------------------ the app around it */

/** The auth actions, captured after each commit (never during render). */
const authRef: { current: ReturnType<typeof useAuth> | null } = { current: null };
const auth = () => authRef.current as ReturnType<typeof useAuth>;
/** Every street list that was ever committed to the screen, in order. */
const record: { seen: string[] } = { seen: [] };

function Addresses() {
  const query = useQuery({
    queryKey: ['customer', 'addresses'],
    queryFn: () => api.get<{ addresses: { line1: string }[] }>('/customer/addresses'),
  });
  const streets = (query.data?.addresses ?? []).map((address) => address.line1).join(',');
  useEffect(() => {
    if (streets && record.seen[record.seen.length - 1] !== streets) record.seen.push(streets);
  }, [streets]);
  return <Text testID="streets">{streets}</Text>;
}

function Screen() {
  const value = useAuth();
  useEffect(() => {
    authRef.current = value;
  });
  if (value.isRestoring) return <Text>restoring</Text>;
  return value.isAuthenticated ? <Addresses /> : <Text testID="signed-out">signed out</Text>;
}

let client: QueryClient;
const launch = async () => {
  await render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Screen />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId('signed-out');
};

beforeEach(() => {
  keychain.clear();
  setAccessToken(null);
  setSessionLostHandler(null);
  let release: () => void = () => {};
  server = {
    tokens: new Map(),
    issued: 0,
    logoutOffline: false,
    holdFor: null,
    held: null,
    release: () => release(),
    calls: [],
  };
  server.held = new Promise<void>((resolve) => {
    release = resolve;
  });
  record.seen = [];
  authRef.current = null;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  server.release();
  client.clear();
  setAccessToken(null);
});

describe('A signs out, B signs in on the same handset', () => {
  it('B never sees A’s address — not even from a cache that would call it fresh', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await waitFor(() => expect(screen.getByTestId('streets')).toHaveTextContent(STREET.uA));

    await act(() => auth().signOut());
    await screen.findByTestId('signed-out');
    // Nothing of A's is left in the cache at all.
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    const before = record.seen.length;

    await act(() => auth().signIn('bravo@example.com', 'pw'));
    await waitFor(() => expect(screen.getByTestId('streets')).toHaveTextContent(STREET.uB));

    expect(record.seen.slice(before)).toEqual([STREET.uB]);
    // B's list was fetched as B, not served from memory.
    expect(server.calls.filter((call) => call === 'GET /customer/addresses')).toHaveLength(2);
  });

  it('a slow answer to A’s request, arriving after B signed in, is never shown', async () => {
    await launch();
    server.holdFor = 'uA';
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    // A's address request is out, and held.
    await waitFor(() => expect(server.calls).toContain('GET /customer/addresses'));

    await act(() => auth().signOut());
    await act(() => auth().signIn('bravo@example.com', 'pw'));
    await waitFor(() => expect(screen.getByTestId('streets')).toHaveTextContent(STREET.uB));

    // A's answer finally arrives.
    await act(async () => {
      server.release();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(screen.getByTestId('streets')).toHaveTextContent(STREET.uB);
    expect(record.seen).not.toContain(STREET.uA);
    expect(record.seen).toEqual([STREET.uB]);
  });
});

describe('signing out with no connection', () => {
  it('still signs out on this device: session, stored token and cache all gone', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await waitFor(() => expect(screen.getByTestId('streets')).toHaveTextContent(STREET.uA));
    expect([...keychain.values()].join(' ')).toContain('refresh-1');

    server.logoutOffline = true;
    await act(() => auth().signOut());

    await screen.findByTestId('signed-out');
    expect(server.calls).toContain('POST /auth/logout');
    expect(client.getQueryCache().getAll()).toHaveLength(0);
    // The refresh token is gone from the device, so nothing here can restore A.
    expect([...keychain.values()].join(' ')).not.toContain('refresh-1');
  });
});
