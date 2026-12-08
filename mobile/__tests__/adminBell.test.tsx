import React from 'react';
import { AppState } from 'react-native';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  THE ADMINISTRATOR'S NOTIFICATION BELL  (ADMA-86 · ADMB-157)
 * ==========================================================================
 *
 * The website's one header bell "picks its audience from the ROUTE": under
 * `/admin/*` it counts and lists the PLATFORM inbox, for an account that holds
 * the administrator role (`NotificationBell.jsx`, `canUseScope`). The app's
 * console had only a back arrow.
 *
 * ADMA-86 AND ADMB-157 ARE ONE GAP. The two audits each covered half of the
 * console — users, sellers, products, orders, disputes on one side; payments,
 * settlements, payouts, advertising on the other — and each found the bell
 * missing. Every one of those screens is in the SAME stack (`app/admin/_layout`),
 * with one header; the bell is in that header, so it is on all of them. The
 * tests below show it there, and follow notifications into both halves.
 *
 * The bell, the inbox screen, their hooks, the API client and the query cache
 * are the app's own. The server is a stand-in that keeps a platform inbox and
 * separate shopping, selling and affiliate ones, so that asking the wrong one
 * would show.
 */
const mockPush = jest.fn();
const mockParams: Record<string, string> = {};
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  user: {
    id: 'u1',
    firstName: 'Asha',
    roles: ['CUSTOMER', 'ADMIN'] as string[],
    permissions: ['admin:panel:access'] as string[],
  },
};
/** What the workspace's stack was given — so its header can be drawn and its screens counted. */
const mockRedirects: unknown[] = [];
const mockStack: { screenOptions: { headerRight?: () => React.ReactNode; headerLeft?: () => React.ReactNode } | null; screens: string[] } = {
  screenOptions: null,
  screens: [],
};

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react');
  const Stack = ({ screenOptions, children }: { screenOptions: typeof mockStack.screenOptions; children?: React.ReactNode }) => {
    mockStack.screenOptions = screenOptions;
    return ReactLib.createElement(
      ReactLib.Fragment,
      null,
      screenOptions?.headerLeft?.(),
      screenOptions?.headerRight?.(),
      children,
    );
  };
  const StackScreen = ({ name }: { name?: string }) => {
    if (name && !mockStack.screens.includes(name)) mockStack.screens.push(name);
    return null;
  };
  StackScreen.displayName = 'Stack.Screen';
  Stack.Screen = StackScreen;
  return {
    Stack,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
    useLocalSearchParams: () => mockParams,
    usePathname: () => '/admin',
    Redirect: ({ href }: { href: unknown }) => {
      mockRedirects.push(href);
      return null;
    },
    useGlobalSearchParams: () => ({}),
    useSegments: () => ['admin'],
    router: { replace: jest.fn() },
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/features/notifications/usePush', () => ({
  usePushRegistration: () => ({ register: jest.fn() }),
}));

/* eslint-disable import/first */
import AdminLayout from '../app/admin/_layout';
import NotificationsScreen from '../app/notifications/index';
import { AdminBell } from '../src/components/AppHeader';
import { useAppFocusForQueries } from '../src/lib/appFocus';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

interface Row {
  id: string;
  type: string;
  category: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

let server: {
  platform: Row[];
  affiliate: Row[];
  selling: Row[];
  shopping: Row[];
  failCount: boolean;
  failList: boolean;
  hold: Promise<unknown> | null;
  requests: string[];
  tokens: (string | undefined)[];
};

const note = (id: string, overrides: Partial<Row> = {}): Row => ({
  id,
  type: 'SELLER_APPLICATION',
  category: 'ADMIN_OPS',
  title: `Seller application ${id}`,
  body: 'A seller is waiting for review.',
  link: null,
  readAt: null,
  createdAt: '2026-10-13T08:00:00.000Z',
  ...overrides,
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, meta?: unknown) => json(200, { success: true, message: 'ok', data, ...(meta ? { meta } : {}) });

const answer = async (url: unknown, init?: { method?: string; headers?: Record<string, string> }) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path, queryString = ''] = full.split('?');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path}`);
  server.tokens.push(init?.headers?.Authorization);

  const BASES: Record<string, Row[]> = {
    '/admin/notifications': server.platform,
    '/affiliate/notifications': server.affiliate,
    '/vendor/notifications': server.selling,
    '/customer/notifications': server.shopping,
  };
  const base = Object.keys(BASES).find((entry) => path === entry || path.startsWith(`${entry}/`)) ?? '';
  const inbox = base ? BASES[base] : null;

  if (path === '/vendor/me') return ok({ isSeller: false, seller: null });
  if (!inbox) return json(404, { success: false, message: `no route for ${method} ${path}` });

  if (method === 'GET' && path === `${base}/unread-count`) {
    if (server.failCount) return json(503, { success: false, message: 'The server is busy.' });
    return ok({ count: inbox.filter((row) => !row.readAt).length });
  }
  if (method === 'GET' && path === base) {
    await server.hold;
    if (server.failList) return json(503, { success: false, message: 'The server is busy.', code: 'UNAVAILABLE' });
    const rows = inbox.filter((row) =>
      queryString.includes('unreadOnly=true') ? !row.readAt : queryString.includes('readOnly=true') ? row.readAt : true,
    );
    return ok(rows, { pagination: { page: 1, limit: 20, total: rows.length, hasNextPage: false } });
  }
  if (method === 'POST' && path === `${base}/read-all`) {
    for (const row of inbox) row.readAt = row.readAt ?? '2026-10-13T09:00:00.000Z';
    return ok({});
  }
  const read = new RegExp(`^${base}/([^/]+)/read$`).exec(path);
  if (method === 'POST' && read) {
    const row = inbox.find((entry) => entry.id === read[1]);
    // Somebody else's notification is not found, whoever asks.
    if (!row) return json(404, { success: false, message: 'Notification not found' });
    row.readAt = row.readAt ?? '2026-10-13T09:00:00.000Z';
    return ok({});
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const asked = (line: string) => server.requests.filter((request) => request === line).length;
const COUNT = 'GET /admin/notifications/unread-count';
const otherInboxes = () =>
  server.requests.filter((request) => /\/(customer|vendor|affiliate)\/notifications/.test(request));

/* ------------------------------------------------------------------ the phone */

type AppStateListener = (status: string) => void;
let appListeners: AppStateListener[] = [];

const comeBackToTheApp = async () => {
  await act(async () => {
    for (const listener of [...appListeners]) listener('background');
    for (const listener of [...appListeners]) listener('active');
  });
};
const later = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

function Root({ children }: { children: React.ReactNode }) {
  useAppFocusForQueries();
  return <>{children}</>;
}
const wrap = (children: React.ReactNode) => (
  <QueryClientProvider client={client}>
    <Root>{children}</Root>
  </QueryClientProvider>
);
const mount = async (children: React.ReactNode) => {
  view = await render(wrap(children));
};
const bell = () => screen.queryByTestId('header-admin-notifications');

beforeEach(() => {
  jest.useFakeTimers();
  mockPush.mockClear();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockStack.screenOptions = null;
  mockStack.screens = [];
  mockRedirects.length = 0;
  mockAuth.isAuthenticated = true;
  mockAuth.user.roles = ['CUSTOMER', 'ADMIN'];
  mockAuth.user.permissions = ['admin:panel:access'];

  appListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: AppStateListener) => {
    appListeners.push(listener);
    return { remove: () => (appListeners = appListeners.filter((entry) => entry !== listener)) };
  }) as never);
  focusManager.setFocused(true);

  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = {
    platform: [
      note('a1'),
      // One for each half of the console: seller review, and payouts.
      note('a2', { link: '/admin/sellers' }),
      note('a3', { readAt: '2026-10-12T08:00:00.000Z' }),
      note('a4', { type: 'PAYOUT_FAILED', category: 'PAYOUT', title: 'Payout a4 failed', link: '/admin/payouts', readAt: '2026-10-12T08:00:00.000Z' }),
    ],
    affiliate: [note('f1', { category: 'AFFILIATE', title: 'Commission approved' })],
    selling: [note('v1', { category: 'ORDER', title: 'New order to fulfil' })],
    shopping: [note('s1', { category: 'ORDER', title: 'Your order has shipped' })],
    failCount: false,
    failList: false,
    hold: null,
    requests: [],
    tokens: [],
  };
  // The app's own defaults.
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 30_000, refetchOnWindowFocus: false },
      mutations: { gcTime: Infinity },
    },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
  focusManager.setFocused(undefined);
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/* ========================================================================== */

describe('the bell in the console (ADMA-86 · ADMB-157)', () => {
  it('1 / 15 — is in the console’s ONE header, beside the way back', async () => {
    await mount(<AdminLayout />);

    await waitFor(() => expect(bell()).toBeTruthy());
    // The way back out of the console is still there.
    expect(screen.getByTestId('workspace-back')).toBeTruthy();
    expect(mockRedirects).toEqual([]);
  });

  it('16 — it is set for the whole stack, so every console screen has it — both halves', async () => {
    await mount(<AdminLayout />);

    // The console is one stack with one set of header options and no
    // per-screen list: what is set here is what /admin/users, /admin/sellers,
    // /admin/payments and /admin/payouts all draw.
    expect(typeof mockStack.screenOptions?.headerRight).toBe('function');
    expect(typeof mockStack.screenOptions?.headerLeft).toBe('function');
    expect(mockStack.screens).toEqual([]);
  });

  it('2 / 5 / 6 — shows the PLATFORM inbox’s unread count, and asks no other inbox', async () => {
    await mount(<AdminBell />);

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 2 unread'));
    expect(screen.getByText('2')).toBeTruthy();
    expect(asked(COUNT)).toBe(1);
    expect(otherInboxes()).toEqual([]);
    for (const token of server.tokens) expect(token).toBe('Bearer access-123');
  });

  it('7 — nothing unread: the bell, with no number on it', async () => {
    server.platform = [note('a3', { readAt: '2026-10-12T08:00:00.000Z' })];
    await mount(<AdminBell />);

    await waitFor(() => expect(asked(COUNT)).toBe(1));
    await later(10);
    expect(bell()!.props.accessibilityLabel).toBe('Platform notifications');
    expect(screen.queryByText('0')).toBeNull();
  });

  it('7 — more than ninety-nine reads "99+", as on the website', async () => {
    server.platform = Array.from({ length: 120 }, (_, index) => note(`n${index}`));
    await mount(<AdminBell />);

    await waitFor(() => expect(screen.getByText('99+')).toBeTruthy());
    expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 120 unread');
  });

  it('8 — opens the platform inbox', async () => {
    await mount(<AdminBell />);
    await waitFor(() => expect(bell()).toBeTruthy());

    await fireEvent.press(bell()!);

    expect(mockPush).toHaveBeenCalledWith('/notifications?scope=admin');
  });

  it('a count that cannot be read leaves the bell there, without a number — and it can still be opened', async () => {
    server.failCount = true;
    await mount(<AdminBell />);

    await waitFor(() => expect(asked(COUNT)).toBe(1));
    await later(10);
    expect(bell()!.props.accessibilityLabel).toBe('Platform notifications');

    await fireEvent.press(bell()!);
    expect(mockPush).toHaveBeenCalledWith('/notifications?scope=admin');
  });
});

describe('who has the administrator’s bell', () => {
  it('3 — an account without console access is shown "Access denied", no bell, and asks for nothing', async () => {
    mockAuth.user.roles = ['CUSTOMER'];
    mockAuth.user.permissions = [];
    await mount(<AdminLayout />);
    await later(120_000);

    expect(screen.getByTestId('admin-forbidden')).toBeTruthy();
    expect(bell()).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it('3 — the bell by itself draws nothing, and asks for nothing, for an account that is not an administrator', async () => {
    mockAuth.user.roles = ['CUSTOMER', 'VENDOR', 'AFFILIATE'];
    mockAuth.user.permissions = [];
    await mount(<AdminBell />);
    await later(120_000);

    expect(bell()).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it('4 — a signed-out visitor is sent to sign in: no bell, no request', async () => {
    mockAuth.isAuthenticated = false;
    setAccessToken(null);
    await mount(<AdminLayout />);
    await later(120_000);

    expect(bell()).toBeNull();
    expect(server.requests).toEqual([]);
    expect(mockRedirects).toEqual([{ pathname: '/(auth)/login', params: { next: '/admin' } }]);
  });

  it('2 — an administrator has it', async () => {
    await mount(<AdminLayout />);
    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 2 unread'));
  });
});

describe('keeping the count current', () => {
  it('13 — it is read again every minute, as on the website', async () => {
    await mount(<AdminBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    server.platform.push(note('a9'));
    await later(60_000);

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 3 unread'));
    expect(asked(COUNT)).toBe(2);
  });

  it('13 — and when the app is come back to', async () => {
    await mount(<AdminBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    server.platform.push(note('a9'));
    await later(40_000);
    expect(asked(COUNT)).toBe(1);

    await comeBackToTheApp();

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 3 unread'));
    expect(asked(COUNT)).toBe(2);
  });

  it('14 — coming straight back, with a count that is still fresh, asks for nothing', async () => {
    await mount(<AdminBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    await comeBackToTheApp();
    await later(50);

    expect(asked(COUNT)).toBe(1);
  });

  it('14 — being drawn again asks for nothing more', async () => {
    await mount(<AdminBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    for (let again = 0; again < 5; again += 1) await view!.rerender(wrap(<AdminBell />));
    await later(50);

    expect(asked(COUNT)).toBe(1);
  });

  it('14 — the bell and the inbox together share one count, not one each', async () => {
    mockParams.scope = 'admin';
    await mount(
      <>
        <AdminBell />
        <NotificationsScreen />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('notification-a1')).toBeTruthy());

    expect(asked(COUNT)).toBe(1);
  });

  it('leaving the console stops the counting', async () => {
    await mount(<AdminBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    await view!.unmount();
    view = null;
    jest.advanceTimersByTime(5 * 60_000);

    expect(asked(COUNT)).toBe(1);
  });
});

/* ========================================================================== */

describe('what the bell opens — the platform inbox', () => {
  beforeEach(() => {
    mockParams.scope = 'admin';
  });

  const inbox = () =>
    mount(
      <>
        <AdminBell />
        <NotificationsScreen />
      </>,
    );

  it('8 — lists the PLATFORM inbox, and no other', async () => {
    await inbox();

    await waitFor(() => expect(screen.getByText('Seller application a1')).toBeTruthy());
    expect(screen.getByText('Payout a4 failed')).toBeTruthy();
    expect(screen.queryByText('Your order has shipped')).toBeNull();
    expect(screen.queryByText('New order to fulfil')).toBeNull();
    expect(screen.queryByText('Commission approved')).toBeNull();
    expect(asked('GET /admin/notifications')).toBe(1);
    expect(asked('GET /customer/notifications')).toBe(0);
    expect(asked('GET /vendor/notifications')).toBe(0);
    expect(asked('GET /affiliate/notifications')).toBe(0);
    // What each is about, in the website's words.
    expect(screen.getAllByText('Platform operations').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Payouts').length).toBeGreaterThan(0);
  });

  it('12 — says it is loading while the list is on its way', async () => {
    let release: (value: unknown) => void = () => undefined;
    server.hold = new Promise((resolve) => (release = resolve));
    await inbox();

    expect(screen.getByText('Loading your notifications…')).toBeTruthy();
    expect(screen.queryByTestId('notification-a1')).toBeNull();

    release(null);
    await waitFor(() => expect(screen.getByTestId('notification-a1')).toBeTruthy());
  });

  it('12 — an empty inbox says so, in the website’s words', async () => {
    server.platform = [];
    await inbox();

    await waitFor(() => expect(screen.getByText('Nothing yet')).toBeTruthy());
    expect(screen.getByText('We will tell you when something happens on your account.')).toBeTruthy();
  });

  it('12 — a list that cannot be read says why, in the server’s words', async () => {
    server.failList = true;
    await inbox();

    await waitFor(() => expect(screen.getByText('The server is busy.')).toBeTruthy());
    expect(screen.queryByTestId('notification-a1')).toBeNull();
  });

  it('9 — "Mark read" marks that one read on the server, and the bell’s count follows', async () => {
    await inbox();
    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 2 unread'));

    await fireEvent.press(screen.getByTestId('notification-mark-read-a1'));

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications, 1 unread'));
    expect(asked('POST /admin/notifications/a1/read')).toBe(1);
    expect(server.platform.find((row) => row.id === 'a1')!.readAt).not.toBeNull();
    await waitFor(() => expect(screen.queryByTestId('notification-mark-read-a1')).toBeNull());
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('10 — "Mark all as read" clears the platform inbox’s unread, and nobody else’s', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notifications-mark-all')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notifications-mark-all'));

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Platform notifications'));
    expect(asked('POST /admin/notifications/read-all')).toBe(1);
    expect(server.platform.every((row) => row.readAt)).toBe(true);
    for (const other of [server.shopping, server.selling, server.affiliate]) {
      expect(other.every((row) => !row.readAt)).toBe(true);
    }
  });

  it('9 / 11 — ADMA-86: tapping a seller-review notification marks it read and opens seller review', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notification-a2')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notification-a2'));

    expect(mockPush).toHaveBeenCalledWith('/admin/sellers');
    await waitFor(() => expect(asked('POST /admin/notifications/a2/read')).toBe(1));
  });

  it('11 — ADMB-157: tapping a payout notification opens payouts; already read, it is not marked again', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notification-a4')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notification-a4'));

    expect(mockPush).toHaveBeenCalledWith('/admin/payouts');
    await later(50);
    expect(asked('POST /admin/notifications/a4/read')).toBe(0);
  });

  it('11 — a notification with no link is marked read and goes nowhere', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notification-a1')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notification-a1'));

    await waitFor(() => expect(asked('POST /admin/notifications/a1/read')).toBe(1));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('3 — an account that is not an administrator, sent to this inbox by its address, is shown shopping instead', async () => {
    mockAuth.user.roles = ['CUSTOMER'];
    mockAuth.user.permissions = [];
    await inbox();

    await waitFor(() => expect(screen.getByText('Your order has shipped')).toBeTruthy());
    expect(server.requests.filter((request) => request.includes('/admin/'))).toEqual([]);
  });
});
