import React, { useEffect } from 'react';
import { Text } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler, api } from '../src/api/client';
import { AuthProvider, useAuth } from '../src/auth/AuthProvider';
import { useNotificationRouting } from '../src/features/notifications/usePush';
import { __resetTapsForTests } from '../src/features/notifications/notificationTaps';

/**
 * ==========================================================================
 *  SECURITY FIX 2 — THIS PHONE'S PUSH REGISTRATION, AND ITS TAPS
 * ==========================================================================
 *
 * The app's real session, API client, secure store and tap handling, against
 * a stand-in server that knows two people. What is asserted is what the app
 * asks the server for — which handset it registers, which one it removes —
 * and where a tapped notification takes the person holding the phone.
 *
 * The server's half (session binding, revocation, suspension, the generic
 * lock-screen text) is proven in server/tests/integration/
 * pushDeviceLifecycle.api.test.js.
 */

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
}));

const keychain = (SecureStore as unknown as { __store: Map<string, string> }).__store;
// The mocked module itself. `import * as Notifications` is a copy of it, so
// functions added in beforeEach must go here to reach the app.
const N = jest.requireMock('expo-notifications') as Record<string, jest.Mock>;

const PEOPLE = {
  'alpha@example.com': { id: 'uA', firstName: 'Alpha', lastName: 'Tester', email: 'alpha@example.com', roles: ['CUSTOMER'], status: 'ACTIVE' },
  'bravo@example.com': { id: 'uB', firstName: 'Bravo', lastName: 'Tester', email: 'bravo@example.com', roles: ['CUSTOMER'], status: 'ACTIVE' },
} as const;
type Who = 'uA' | 'uB';

const PHONE_TOKEN = 'ExponentPushToken[thisphonethisphone]';
const ORDER_OF_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const NOTE_FOR_A = '0123456789abcdef01234567';

let server: {
  access: Map<string, Who>;
  refresh: Map<string, Who>;
  issued: number;
  offline: boolean;
  calls: string[];
  /** deviceKey -> owner, as the server would hold it. */
  devices: Map<string, Who>;
  notifications: Map<string, { recipient: Who; link: string }>;
  /** When set, the next notification read waits for this. */
  holdRead: Promise<void> | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown) => json(200, { success: true, message: 'ok', data });

const answer = async (url: unknown, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(init.body) : {};
  server.calls.push(`${method} ${path}`);

  if (server.offline) throw new TypeError('Network request failed');

  if (path === '/auth/login') {
    const user = PEOPLE[body.email as keyof typeof PEOPLE];
    server.issued += 1;
    server.access.set(`access-${server.issued}`, user.id);
    server.refresh.set(`refresh-${server.issued}`, user.id);
    return ok({ user, accessToken: `access-${server.issued}`, refreshToken: `refresh-${server.issued}` });
  }
  if (path === '/auth/logout') {
    server.calls.push(`logout-with ${body.refreshToken ?? 'none'}`);
    server.refresh.delete(body.refreshToken);
    return ok({});
  }
  if (path === '/auth/refresh') {
    const owner = server.refresh.get(body.refreshToken);
    if (!owner) return json(401, { success: false, message: 'Session expired' });
    server.refresh.delete(body.refreshToken);
    server.issued += 1;
    server.access.set(`access-${server.issued}`, owner);
    server.refresh.set(`refresh-${server.issued}`, owner);
    return ok({ user: Object.values(PEOPLE).find((p) => p.id === owner), accessToken: `access-${server.issued}`, refreshToken: `refresh-${server.issued}` });
  }

  const owner = server.access.get(init?.headers?.Authorization?.replace(/^Bearer /, '') ?? '');
  if (!owner) return json(401, { success: false, message: 'Authentication required' });

  if (path === '/auth/me') return ok({ user: Object.values(PEOPLE).find((p) => p.id === owner) });

  if (path === '/customer/notifications/devices' && method === 'POST') {
    // The token is the phone; the key names it. Re-registering moves it.
    server.calls.push(`register-as ${owner}`);
    server.devices.set('key-this-phone', owner);
    return ok({ device: { deviceKey: 'key-this-phone' } });
  }
  if (path.startsWith('/customer/notifications/devices/') && method === 'DELETE') {
    const key = path.split('/').pop() as string;
    if (server.devices.get(key) === owner) server.devices.delete(key);
    return ok({ removed: true });
  }

  const read = /^\/customer\/notifications\/([a-f0-9]{24})\/read$/.exec(path);
  if (read && method === 'POST') {
    if (server.holdRead) await server.holdRead;
    const note = server.notifications.get(read[1]);
    if (!note || note.recipient !== owner) return json(404, { success: false, message: 'Notification not found' });
    return ok({ notification: { id: read[1], link: note.link } });
  }
  return ok({});
};

/* ------------------------------------------------------------------ the app around it */

const authRef: { current: ReturnType<typeof useAuth> | null } = { current: null };
const auth = () => authRef.current as ReturnType<typeof useAuth>;

function App() {
  const value = useAuth();
  useNotificationRouting();
  useEffect(() => {
    authRef.current = value;
  });
  if (value.isRestoring) return <Text>restoring</Text>;
  return <Text testID="who">{value.user?.id ?? 'nobody'}</Text>;
}

let client: QueryClient;
let tapListener: ((response: unknown) => void) | null;
let launchTap: unknown;

const tapResponse = (identifier: string, notificationId: string) => ({
  actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
  notification: { request: { identifier, content: { title: 'Marketplace', data: { notificationId } } } },
});

const launch = async () => {
  await render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('who')).toBeTruthy());
};

/** Let queued background work (registration, tap resolution) finish. */
const settle = () => act(async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
});

beforeEach(() => {
  keychain.clear();
  setAccessToken(null);
  setSessionLostHandler(null);
  __resetTapsForTests();
  mockPush.mockReset();
  authRef.current = null;
  tapListener = null;
  launchTap = null;
  server = {
    access: new Map(),
    refresh: new Map(),
    issued: 0,
    offline: false,
    calls: [],
    devices: new Map(),
    notifications: new Map([[NOTE_FOR_A, { recipient: 'uA', link: `/orders/${ORDER_OF_A}` }]]),
    holdRead: null,
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;

  // The native pieces jest.setup.js leaves out. Permission already granted.
  (Constants as unknown as { expoConfig: { extra: Record<string, unknown> } }).expoConfig.extra.eas = {
    projectId: 'test-project',
  };
  N.getPermissionsAsync.mockResolvedValue({ granted: true, canAskAgain: false });
  Object.assign(N, {
    getExpoPushTokenAsync: jest.fn(async () => ({ data: PHONE_TOKEN })),
    addNotificationResponseReceivedListener: jest.fn((listener: (r: unknown) => void) => {
      tapListener = listener;
      return { remove: jest.fn() };
    }),
    getLastNotificationResponse: jest.fn(() => launchTap),
    clearLastNotificationResponse: jest.fn(() => {
      launchTap = null;
    }),
    dismissAllNotificationsAsync: jest.fn(async () => undefined),
    setBadgeCountAsync: jest.fn(async () => true),
  });
});

afterEach(() => {
  client.clear();
  setAccessToken(null);
});

/* ========================================================================== *
 * Registration and removal
 * ========================================================================== */

describe('this phone is registered for whoever signs in — without opening any screen', () => {
  it('registers under A at sign-in, and under B when B signs in on the same phone', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();
    expect(server.calls).toContain('register-as uA');
    expect(server.devices.get('key-this-phone')).toBe('uA');

    await act(() => auth().signOut());
    await act(() => auth().signIn('bravo@example.com', 'pw'));
    await settle();

    expect(server.calls.filter((call) => call.startsWith('register-as'))).toEqual(['register-as uA', 'register-as uB']);
    expect(server.devices.get('key-this-phone')).toBe('uB');
  });

  it('re-registers on launch when a session is restored', async () => {
    keychain.set('marketplace.refreshToken', 'refresh-0');
    server.refresh.set('refresh-0', 'uA');
    await launch();
    await settle();
    expect(screen.getByTestId('who')).toHaveTextContent('uA');
    expect(server.calls).toContain('register-as uA');
  });

  it('does not register (or prompt) when permission was never granted', async () => {
    N.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();
    expect(server.calls.some((call) => call.startsWith('register-as'))).toBe(false);
    expect(N.requestPermissionsAsync).not.toHaveBeenCalled();
  });
});

describe('signing out removes THIS phone only', () => {
  it('deletes its own device key — never lists or deletes the account’s other devices', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();

    await act(() => auth().signOut());
    await settle();

    expect(server.calls).toContain('DELETE /customer/notifications/devices/key-this-phone');
    expect(server.calls).not.toContain('GET /customer/notifications/devices');
    expect(server.calls.filter((call) => call.startsWith('DELETE'))).toHaveLength(1);
    expect(keychain.has('marketplace.pushDeviceKey')).toBe(false);
    // The previous account's notifications leave the shade and the badge.
    expect(N.dismissAllNotificationsAsync).toHaveBeenCalled();
    expect(N.setBadgeCountAsync).toHaveBeenCalledWith(0);
  });

  it('a forced sign-out (session refused) forgets the key and clears the shade, without calling the server', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();
    expect(keychain.get('marketplace.pushDeviceKey')).toBe('key-this-phone');

    // The server ends every session (e.g. password changed elsewhere).
    server.access.clear();
    server.refresh.clear();
    await act(async () => {
      await api.get('/customer/addresses').catch(() => {});
    });
    await settle();

    expect(screen.getByTestId('who')).toHaveTextContent('nobody');
    expect(keychain.has('marketplace.pushDeviceKey')).toBe(false);
    expect(server.calls.some((call) => call.startsWith('DELETE'))).toBe(false);
    expect(N.dismissAllNotificationsAsync).toHaveBeenCalled();
  });

  it('an offline sign-out still signs out here, and keeps no token to retry with', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();

    server.offline = true;
    await act(() => auth().signOut());
    await settle();

    expect(screen.getByTestId('who')).toHaveTextContent('nobody');
    // Nothing that could restore A stays on the phone, and its device key is gone.
    expect([...keychain.values()].join(' ')).not.toContain('refresh-1');
    expect(keychain.has('marketplace.pushDeviceKey')).toBe(false);
  });
});

/* ========================================================================== *
 * Taps
 * ========================================================================== */

describe('a notification tap is followed once, and only for its own account', () => {
  it('a cold-start tap is followed exactly once — not again when the listener repeats it, and not after an account change', async () => {
    keychain.set('marketplace.refreshToken', 'refresh-0');
    server.refresh.set('refresh-0', 'uA');
    launchTap = tapResponse('os-1', NOTE_FOR_A);

    await launch();
    await settle();
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(`/order/${ORDER_OF_A}`);

    // The same tap, delivered again by the live listener.
    await act(async () => tapListener?.(tapResponse('os-1', NOTE_FOR_A)));
    await settle();
    // A sign-out and B signing in re-render everything.
    await act(() => auth().signOut());
    await act(() => auth().signIn('bravo@example.com', 'pw'));
    await settle();

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(server.calls.filter((call) => call.endsWith(`/${NOTE_FOR_A}/read`))).toHaveLength(1);
  });

  it('A’s tap made while signed out is NOT followed for B', async () => {
    await launch();
    await act(async () => tapListener?.(tapResponse('os-2', NOTE_FOR_A)));
    // Asked to sign in, with no destination attached.
    expect(mockPush).toHaveBeenCalledWith('/(auth)/login');
    mockPush.mockClear();

    await act(() => auth().signIn('bravo@example.com', 'pw'));
    await settle();

    // The server told B "not yours". B goes nowhere.
    expect(server.calls).toContain(`POST /customer/notifications/${NOTE_FOR_A}/read`);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('A’s tap made while signed out IS followed once A signs in', async () => {
    await launch();
    await act(async () => tapListener?.(tapResponse('os-3', NOTE_FOR_A)));
    mockPush.mockClear();

    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith(`/order/${ORDER_OF_A}`);
  });

  it('a tap on A’s push while B is signed in goes nowhere', async () => {
    await launch();
    await act(() => auth().signIn('bravo@example.com', 'pw'));
    await settle();

    await act(async () => tapListener?.(tapResponse('os-4', NOTE_FOR_A)));
    await settle();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('if the account changes while a tap is being resolved, the answer is dropped', async () => {
    await launch();
    await act(() => auth().signIn('alpha@example.com', 'pw'));
    await settle();

    let release: () => void = () => {};
    server.holdRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    await act(async () => tapListener?.(tapResponse('os-5', NOTE_FOR_A)));
    await act(() => auth().signOut());
    await act(() => auth().signIn('bravo@example.com', 'pw'));

    await act(async () => release());
    await settle();
    expect(mockPush).not.toHaveBeenCalled();
  });
});
