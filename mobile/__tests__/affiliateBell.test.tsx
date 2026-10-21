import React from 'react';
import { AppState } from 'react-native';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  THE AFFILIATE'S NOTIFICATION BELL  (AFF-54)
 * ==========================================================================
 *
 * The website has ONE header bell, and it "picks its audience from the ROUTE":
 * under `/affiliate/*` it counts and lists the AFFILIATE inbox, for an account
 * that holds the affiliate role (`NotificationBell.jsx`, `canUseScope`). The
 * app's affiliate workspace had only a back arrow — the affiliate's unread
 * count was never shown, and never asked for.
 *
 * Now the workspace header has the bell: the affiliate inbox's own unread
 * count, opening the app's one notification screen at that inbox — which has
 * what the website's dropdown has (Unread / Read, type chips, Mark read, Mark
 * all as read, and a tap that follows the notification's link).
 *
 * The bell, the inbox screen, their hooks, the API client and the query cache
 * are the app's own. The server is a stand-in that keeps an affiliate inbox
 * and a (separate) shopping inbox, so that asking the wrong one would show.
 */
const mockPush = jest.fn();
const mockParams: Record<string, string> = {};
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  user: { id: 'u1', firstName: 'Asha', roles: ['CUSTOMER', 'AFFILIATE'] as string[], permissions: [] as string[] },
};
/** What the workspace's stack was given — so its header can be drawn and its screens counted. */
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
    usePathname: () => '/affiliate',
    useGlobalSearchParams: () => ({}),
    useSegments: () => ['affiliate'],
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/features/notifications/usePush', () => ({
  usePushRegistration: () => ({ register: jest.fn() }),
}));

/* eslint-disable import/first */
import AffiliateLayout from '../app/affiliate/_layout';
import NotificationsScreen from '../app/notifications/index';
import { AffiliateBell } from '../src/components/AppHeader';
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
  affiliate: Row[];
  shopping: Row[];
  failCount: boolean;
  failList: boolean;
  hold: Promise<unknown> | null;
  requests: string[];
  tokens: (string | undefined)[];
};

const note = (id: string, overrides: Partial<Row> = {}): Row => ({
  id,
  type: 'COMMISSION_APPROVED',
  category: 'AFFILIATE',
  title: `Commission ${id} approved`,
  body: 'It will be paid with your next payout.',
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

  const inbox = path.startsWith('/affiliate/notifications')
    ? server.affiliate
    : path.startsWith('/customer/notifications')
      ? server.shopping
      : null;
  const base = path.startsWith('/affiliate/') ? '/affiliate/notifications' : '/customer/notifications';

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
const COUNT = 'GET /affiliate/notifications/unread-count';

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
const bell = () => screen.queryByTestId('header-affiliate-notifications');

beforeEach(() => {
  jest.useFakeTimers();
  mockPush.mockClear();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockStack.screenOptions = null;
  mockStack.screens = [];
  mockAuth.isAuthenticated = true;
  mockAuth.user.roles = ['CUSTOMER', 'AFFILIATE'];

  appListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: AppStateListener) => {
    appListeners.push(listener);
    return { remove: () => (appListeners = appListeners.filter((entry) => entry !== listener)) };
  }) as never);
  focusManager.setFocused(true);

  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = {
    affiliate: [note('a1'), note('a2', { link: '/affiliate/commissions' }), note('a3', { readAt: '2026-10-12T08:00:00.000Z' })],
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

describe('the bell in the affiliate workspace', () => {
  it('1 / 14 — is in the workspace’s header, beside the way back, on every affiliate screen', async () => {
    await mount(<AffiliateLayout />);

    await waitFor(() => expect(bell()).toBeTruthy());
    // The way back out of the workspace is still there…
    expect(screen.getByTestId('workspace-back')).toBeTruthy();
    // …and so is every screen the workspace had.
    expect(mockStack.screens).toEqual(['index', 'commissions', 'commission/[id]', 'payouts']);
  });

  it('2 — shows the AFFILIATE inbox’s unread count, read from the server as this account', async () => {
    await mount(<AffiliateBell />);

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications, 2 unread'));
    expect(screen.getByText('2')).toBeTruthy();
    expect(asked(COUNT)).toBe(1);
    // Not the shopping inbox's count: that is a different inbox, with a different number.
    expect(asked('GET /customer/notifications/unread-count')).toBe(0);
    for (const token of server.tokens) expect(token).toBe('Bearer access-123');
  });

  it('nothing unread: the bell, with no number on it', async () => {
    server.affiliate = [note('a3', { readAt: '2026-10-12T08:00:00.000Z' })];
    await mount(<AffiliateBell />);

    await waitFor(() => expect(asked(COUNT)).toBe(1));
    await later(10);
    expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications');
    expect(screen.queryByText('0')).toBeNull();
  });

  it('more than ninety-nine reads "99+", as on the website', async () => {
    server.affiliate = Array.from({ length: 120 }, (_, index) => note(`n${index}`));
    await mount(<AffiliateBell />);

    await waitFor(() => expect(screen.getByText('99+')).toBeTruthy());
    expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications, 120 unread');
  });

  it('3 — opens the affiliate inbox', async () => {
    await mount(<AffiliateBell />);
    await waitFor(() => expect(bell()).toBeTruthy());

    await fireEvent.press(bell()!);

    expect(mockPush).toHaveBeenCalledWith('/notifications?scope=affiliate');
  });

  it('a count that cannot be read leaves the bell there, without a number — and it can still be opened', async () => {
    server.failCount = true;
    await mount(<AffiliateBell />);

    await waitFor(() => expect(asked(COUNT)).toBe(1));
    await later(10);
    expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications');

    await fireEvent.press(bell()!);
    expect(mockPush).toHaveBeenCalledWith('/notifications?scope=affiliate');
  });
});

describe('who has an affiliate bell', () => {
  it('13 — an account that is not an affiliate has none, and asks for nothing', async () => {
    mockAuth.user.roles = ['CUSTOMER'];
    await mount(<AffiliateLayout />);
    await later(120_000);

    expect(bell()).toBeNull();
    expect(asked(COUNT)).toBe(0);
    // The workspace itself is still open to them — applying is how one becomes an affiliate.
    expect(screen.getByTestId('workspace-back')).toBeTruthy();
    expect(mockStack.screens).toEqual(['index', 'commissions', 'commission/[id]', 'payouts']);
  });

  it('13 — a signed-out visitor has none, and asks for nothing', async () => {
    mockAuth.isAuthenticated = false;
    setAccessToken(null);
    await mount(<AffiliateBell />);
    await later(120_000);

    expect(bell()).toBeNull();
    expect(server.requests).toEqual([]);
  });
});

describe('keeping the count current', () => {
  it('12 — it is read again every minute, as on the website', async () => {
    await mount(<AffiliateBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    server.affiliate.push(note('a4'));
    await later(60_000);

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications, 3 unread'));
    expect(asked(COUNT)).toBe(2);
  });

  it('12 — and when the app is come back to', async () => {
    await mount(<AffiliateBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    // Something arrives while the app is away; it comes back before the next minute is up.
    server.affiliate.push(note('a4'));
    await later(40_000);
    expect(asked(COUNT)).toBe(1);

    await comeBackToTheApp();

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications, 3 unread'));
    expect(asked(COUNT)).toBe(2);
  });

  it('11 — coming straight back, with a count that is still fresh, asks for nothing', async () => {
    await mount(<AffiliateBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    await comeBackToTheApp();
    await later(50);

    expect(asked(COUNT)).toBe(1);
  });

  it('11 — being drawn again asks for nothing more', async () => {
    await mount(<AffiliateBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    for (let again = 0; again < 5; again += 1) await view!.rerender(wrap(<AffiliateBell />));
    await later(50);

    expect(asked(COUNT)).toBe(1);
  });

  it('11 — the bell and the inbox together share one count, not one each', async () => {
    mockParams.scope = 'affiliate';
    await mount(
      <>
        <AffiliateBell />
        <NotificationsScreen />
      </>,
    );
    await waitFor(() => expect(screen.getByTestId('notification-a1')).toBeTruthy());

    expect(asked(COUNT)).toBe(1);
  });

  it('leaving the workspace stops the counting', async () => {
    await mount(<AffiliateBell />);
    await waitFor(() => expect(asked(COUNT)).toBe(1));

    await view!.unmount();
    view = null;
    jest.advanceTimersByTime(5 * 60_000);

    expect(asked(COUNT)).toBe(1);
  });
});

/* ========================================================================== */

describe('what the bell opens — the affiliate inbox', () => {
  beforeEach(() => {
    mockParams.scope = 'affiliate';
  });

  const inbox = () =>
    mount(
      <>
        <AffiliateBell />
        <NotificationsScreen />
      </>,
    );

  it('3 — lists the AFFILIATE inbox, not the shopping one', async () => {
    await inbox();

    await waitFor(() => expect(screen.getByText('Commission a1 approved')).toBeTruthy());
    expect(screen.getByText('Commission a3 approved')).toBeTruthy();
    expect(screen.queryByText('Your order has shipped')).toBeNull();
    expect(asked('GET /affiliate/notifications')).toBe(1);
    expect(asked('GET /customer/notifications')).toBe(0);
    // What it is about, in the website's words.
    expect(screen.getAllByText('Affiliate programme').length).toBeGreaterThan(0);
  });

  it('4 — says it is loading while the list is on its way', async () => {
    let release: (value: unknown) => void = () => undefined;
    server.hold = new Promise((resolve) => (release = resolve));
    await inbox();

    expect(screen.getByText('Loading your notifications…')).toBeTruthy();
    expect(screen.queryByTestId('notification-a1')).toBeNull();

    release(null);
    await waitFor(() => expect(screen.getByTestId('notification-a1')).toBeTruthy());
  });

  it('5 — an empty inbox says so, in the website’s words', async () => {
    server.affiliate = [];
    await inbox();

    await waitFor(() => expect(screen.getByText('Nothing yet')).toBeTruthy());
    expect(screen.getByText('We will tell you when something happens on your account.')).toBeTruthy();
  });

  it('6 — a list that cannot be read says why, in the server’s words', async () => {
    server.failList = true;
    await inbox();

    await waitFor(() => expect(screen.getByText('The server is busy.')).toBeTruthy());
    expect(screen.queryByTestId('notification-a1')).toBeNull();
  });

  it('7 / 8 — "Mark read" marks that one read on the server, and the bell’s count follows', async () => {
    await inbox();
    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications, 2 unread'));

    await fireEvent.press(screen.getByTestId('notification-mark-read-a1'));

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications, 1 unread'));
    expect(asked('POST /affiliate/notifications/a1/read')).toBe(1);
    expect(server.affiliate.find((row) => row.id === 'a1')!.readAt).not.toBeNull();
    // Read now, so there is nothing left to mark on it.
    await waitFor(() => expect(screen.queryByTestId('notification-mark-read-a1')).toBeNull());
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('9 — "Mark all as read" clears the inbox’s unread, and the bell’s number goes', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notifications-mark-all')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notifications-mark-all'));

    await waitFor(() => expect(bell()!.props.accessibilityLabel).toBe('Affiliate notifications'));
    expect(asked('POST /affiliate/notifications/read-all')).toBe(1);
    expect(server.affiliate.every((row) => row.readAt)).toBe(true);
    // The shopping inbox is somebody else's business: untouched.
    expect(server.shopping.every((row) => !row.readAt)).toBe(true);
  });

  it('10 — tapping a notification marks it read and goes where its link says', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notification-a2')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notification-a2'));

    expect(mockPush).toHaveBeenCalledWith('/affiliate/commissions');
    await waitFor(() => expect(asked('POST /affiliate/notifications/a2/read')).toBe(1));
  });

  it('10 — a notification with no link is marked read and goes nowhere', async () => {
    await inbox();
    await waitFor(() => expect(screen.getByTestId('notification-a1')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('notification-a1'));

    await waitFor(() => expect(asked('POST /affiliate/notifications/a1/read')).toBe(1));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('13 — an account that is not an affiliate, sent to this inbox by its address, is shown shopping instead', async () => {
    mockAuth.user.roles = ['CUSTOMER'];
    await inbox();

    await waitFor(() => expect(screen.getByText('Your order has shipped')).toBeTruthy());
    expect(server.requests.filter((request) => request.includes('/affiliate/'))).toEqual([]);
  });
});
