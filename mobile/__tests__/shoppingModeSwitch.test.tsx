import React from 'react';
import { Pressable, Text } from 'react-native';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken } from '../src/api/client';

/**
 * ==========================================================================
 *  THE RETAIL / WHOLESALE SWITCH IN THE HEADER
 * ==========================================================================
 *
 * The website's header has "Shopping: Retail ▾" on every buyer page, the
 * wholesale side's included, where it is the way back to Retail
 * (`components/layout/ShoppingMode.jsx`, `useShoppingMode.js`). The rules
 * reproduced here are the website's:
 *
 *   - shown to every SIGNED-IN account, whatever its roles; not to a visitor;
 *   - not in the seller, affiliate or admin workspaces;
 *   - the mode is read from where you are (`/b2b…` is wholesale);
 *   - Retail opens the storefront home `/`, Wholesale the wholesale home `/b2b`;
 *   - it is navigation only — no request, no change to the account.
 */
const mockPush = jest.fn();
const mockNavigate = jest.fn();
const mockDismissTo = jest.fn();
let mockSegments: string[] = ['(tabs)'];
const mockAuth = { isAuthenticated: true, user: { roles: ['CUSTOMER'], permissions: [] as string[] } };

jest.mock('expo-router', () => {
  const ReactActual = jest.requireActual('react');
  const StackMock = ({ screenOptions }: { screenOptions: { headerRight?: () => unknown } }) =>
    ReactActual.createElement(
      ReactActual.Fragment,
      null,
      screenOptions?.headerRight ? screenOptions.headerRight() : null,
    );
  StackMock.Screen = function StackScreen() {
    return null;
  };
  return {
    useRouter: () => ({ push: mockPush, navigate: mockNavigate, dismissTo: mockDismissTo, back: jest.fn(), canGoBack: () => true }),
    useSegments: () => mockSegments,
    usePathname: () => '/',
    useGlobalSearchParams: () => ({}),
    Stack: StackMock,
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import { HeaderActions, buyerScreenOptions } from '../src/components/AppHeader';
import B2BLayout from '../app/b2b/_layout';
import LegalLayout from '../app/legal/_layout';
/* eslint-enable import/first */

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
let requests: string[] = [];
let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockNavigate.mockClear();
  mockDismissTo.mockClear();
  mockSegments = ['(tabs)'];
  mockAuth.isAuthenticated = true;
  mockAuth.user = { roles: ['CUSTOMER'], permissions: [] };
  setAccessToken('access-1');
  requests = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  global.fetch = jest.fn(async (url: unknown, init?: { method?: string }) => {
    requests.push(`${init?.method ?? 'GET'} ${String(url).replace(/^https?:\/\/[^/]+/, '')}`);
    return json(200, { success: true, message: 'ok', data: { count: 0 } });
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

const mount = async (ui: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};
const openSwitch = async () => {
  await fireEvent.press(screen.getByTestId('shopping-mode-switch'));
};
const navigated = () => [...mockPush.mock.calls, ...mockNavigate.mock.calls, ...mockDismissTo.mock.calls];

describe('where the switch is, and who sees it', () => {
  it('is in the header of the tabs, beside Saved items and the bell, for a signed-in account', async () => {
    await mount(<HeaderActions />);
    expect(screen.getByTestId('shopping-mode-switch')).toBeTruthy();
    expect(screen.getByTestId('header-saved')).toBeTruthy();
    expect(screen.getByTestId('header-notifications')).toBeTruthy();
    // On a retail screen it says Retail.
    expect(screen.getByLabelText('Shopping: Retail')).toBeTruthy();
  });

  it('is not shown to somebody signed out — as on the website — and the rest of the header is unchanged', async () => {
    mockAuth.isAuthenticated = false;
    await mount(<HeaderActions />);
    expect(screen.queryByTestId('shopping-mode-switch')).toBeNull();
    expect(screen.getByTestId('header-saved')).toBeTruthy();
    expect(screen.getByTestId('header-notifications')).toBeTruthy();
  });

  it('is shown to an account with no wholesale permission at all: seeing it grants nothing', async () => {
    mockAuth.user = { roles: ['CUSTOMER'], permissions: [] };
    await mount(<HeaderActions />);
    expect(screen.getByTestId('shopping-mode-switch')).toBeTruthy();
  });

  it.each([['vendor'], ['affiliate'], ['admin']])(
    'is not in the %s workspace, which is not shopping',
    async (workspace) => {
      mockSegments = [workspace];
      await mount(<HeaderActions />);
      expect(screen.queryByTestId('shopping-mode-switch')).toBeNull();
    },
  );

  it('is in the header of every wholesale screen, where it says Wholesale', async () => {
    mockSegments = ['b2b', 'products'];
    await mount(<B2BLayout />);
    expect(screen.getByLabelText('Shopping: Wholesale')).toBeTruthy();
  });

  it('wholesale screens without an account show no switch either', async () => {
    mockSegments = ['b2b'];
    mockAuth.isAuthenticated = false;
    await mount(<B2BLayout />);
    expect(screen.queryByTestId('shopping-mode-switch')).toBeNull();
  });
});

describe('choosing a mode from a retail screen', () => {
  it('offers both modes, in the website’s words, with Retail marked as current', async () => {
    mockSegments = ['(tabs)', 'search'];
    await mount(<HeaderActions />);
    await openSwitch();
    // Compact rows: each description is said to a screen reader, not drawn.
    expect(screen.queryByText('The storefront: cart, checkout and your orders')).toBeNull();
    expect(screen.queryByText('Bulk pricing • RFQ • Negotiation')).toBeNull();
    expect(screen.getByTestId('shopping-mode-retail').props.accessibilityHint).toBe(
      'The storefront: cart, checkout and your orders',
    );
    expect(screen.getByTestId('shopping-mode-b2b').props.accessibilityHint).toBe('Bulk pricing • RFQ • Negotiation');
    expect(screen.getByTestId('shopping-mode-retail-current')).toBeTruthy();
    expect(screen.queryByTestId('shopping-mode-b2b-current')).toBeNull();
    expect(navigated()).toHaveLength(0);
  });

  it('Wholesale opens the wholesale HOME, pushed — so Android back returns to the retail screen', async () => {
    await mount(<HeaderActions />);
    await openSwitch();
    await fireEvent.press(screen.getByTestId('shopping-mode-b2b'));
    expect(mockPush).toHaveBeenCalledWith('/b2b');
    expect(mockDismissTo).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('shopping-mode-b2b')).toBeNull();
  });

  it('Retail opens the storefront home tab', async () => {
    mockSegments = ['(tabs)', 'cart'];
    await mount(<HeaderActions />);
    await openSwitch();
    await fireEvent.press(screen.getByTestId('shopping-mode-retail'));
    expect(mockNavigate).toHaveBeenCalledWith('/');
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('choosing a mode from a wholesale screen', () => {
  it('Retail goes back DOWN to the storefront home — no second copy of the tabs is pushed', async () => {
    mockSegments = ['b2b', 'rfq', '[id]'];
    await mount(<B2BLayout />);
    await openSwitch();
    expect(screen.getByTestId('shopping-mode-b2b-current')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('shopping-mode-retail'));
    expect(mockDismissTo).toHaveBeenCalledWith('/');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('Wholesale returns to the wholesale home within the wholesale stack', async () => {
    mockSegments = ['b2b', 'products'];
    await mount(<B2BLayout />);
    await openSwitch();
    await fireEvent.press(screen.getByTestId('shopping-mode-b2b'));
    expect(mockDismissTo).toHaveBeenCalledWith('/b2b');
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('it is navigation, and nothing else', () => {
  it('Android back closes the choice without going anywhere', async () => {
    await mount(<HeaderActions />);
    await openSwitch();
    expect(screen.getByTestId('shopping-mode-retail')).toBeTruthy();
    // Android back is the Modal's onRequestClose; the event reaches it from inside the sheet.
    await fireEvent(screen.getByTestId('shopping-mode-retail'), 'requestClose');
    expect(screen.queryByTestId('shopping-mode-retail')).toBeNull();
    expect(navigated()).toHaveLength(0);

  });

  it('switching sends no request and leaves the session as it was', async () => {
    await mount(<HeaderActions />);
    const before = [...requests];
    await openSwitch();
    await fireEvent.press(screen.getByTestId('shopping-mode-b2b'));
    // Nothing was asked of the server by switching — only what the header
    // already reads (the unread count) was ever requested.
    expect(requests.slice(before.length).filter((r) => !r.includes('unread-count'))).toEqual([]);
    expect(requests.every((r) => r.startsWith('GET '))).toBe(true);
    expect(mockAuth.isAuthenticated).toBe(true);
  });
});

/* ==========================================================================
 * EVERY SCREEN ABOVE THE TABS — the website's header is on every page of its
 * one shell (`AppShell.jsx`): a product, an order, checkout, payment, the
 * account pages. These screens share one bar (`buyerScreenOptions`).
 * ========================================================================== */

const BUYER_SCREENS: [string, string[]][] = [
  ['product detail', ['product', '[id]']],
  ['order detail', ['order', '[id]']],
  ['checkout', ['checkout']],
  ['payment', ['checkout', 'payment']],
  ['personal information', ['account', 'profile']],
  ['addresses', ['account', 'addresses']],
  ['password and security', ['account', 'security']],
  ['saved items', ['account', 'saved']],
  ['notifications', ['notifications']],
  ['notification settings', ['notifications', 'preferences']],
  ['contact', ['contact']],
];

const BuyerBar = () => <>{buyerScreenOptions.headerRight()}</>;

describe('the bar of every screen opened above the tabs', () => {
  it.each(BUYER_SCREENS)('%s: the switch is there, saying Retail', async (_name, segments) => {
    mockSegments = segments;
    await mount(<BuyerBar />);
    expect(screen.getByLabelText('Shopping: Retail')).toBeTruthy();
  });

  it.each(BUYER_SCREENS)('%s: not for somebody signed out', async (_name, segments) => {
    mockSegments = segments;
    mockAuth.isAuthenticated = false;
    await mount(<BuyerBar />);
    expect(screen.queryByTestId('shopping-mode-switch')).toBeNull();
  });

  it('the legal pages have it too, for a signed-in reader — and not for a visitor', async () => {
    mockSegments = ['legal', 'terms'];
    await mount(<LegalLayout />);
    expect(screen.getByLabelText('Shopping: Retail')).toBeTruthy();
    await view?.unmount();
    mockAuth.isAuthenticated = false;
    await mount(<LegalLayout />);
    expect(screen.queryByTestId('shopping-mode-switch')).toBeNull();
  });

  it.each([['product', ['product', '[id]']], ['order', ['order', '[id]']], ['account', ['account', 'profile']]])(
    'from a %s: Wholesale is pushed on top, so Android back returns to it',
    async (_name, segments) => {
      mockSegments = segments as string[];
      await mount(<BuyerBar />);
      await openSwitch();
      await fireEvent.press(screen.getByTestId('shopping-mode-b2b'));
      expect(mockPush).toHaveBeenCalledWith('/b2b');
      expect(mockDismissTo).not.toHaveBeenCalled();
    },
  );

  it.each([['product', ['product', '[id]']], ['order', ['order', '[id]']], ['account', ['account', 'profile']]])(
    'from a %s: Retail goes back down to the tabs’ Home — no second set of tabs',
    async (_name, segments) => {
      mockSegments = segments as string[];
      await mount(<BuyerBar />);
      await openSwitch();
      await fireEvent.press(screen.getByTestId('shopping-mode-retail'));
      expect(mockDismissTo).toHaveBeenCalledWith('/');
      expect(mockPush).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    },
  );
});

describe('checkout and payment', () => {
  it.each([['checkout', ['checkout']], ['payment', ['checkout', 'payment']]])(
    '%s: leaving works as on the website — and sends nothing to the server',
    async (_name, segments) => {
      mockSegments = segments as string[];
      await mount(<BuyerBar />);
      const before = requests.length;
      await openSwitch();
      await fireEvent.press(screen.getByTestId('shopping-mode-b2b'));
      expect(mockPush).toHaveBeenCalledWith('/b2b');
      // Nothing is cancelled, abandoned or changed by switching: no request at all.
      expect(requests.slice(before).filter((r) => !r.includes('unread-count'))).toEqual([]);
    },
  );

  it('while an order is being placed or a payment started, the switch cannot be used', async () => {
    mockSegments = ['checkout', 'payment'];
    let finish: (value: unknown) => void = () => {};
    function Saving() {
      const save = useMutation({ mutationFn: () => new Promise((resolve) => (finish = resolve)) });
      return (
        <Pressable testID="start-saving" onPress={() => save.mutate()}>
          <Text>start</Text>
        </Pressable>
      );
    }
    await mount(
      <>
        <Saving />
        <BuyerBar />
      </>,
    );
    await fireEvent.press(screen.getByTestId('start-saving'));
    await waitFor(() =>
      expect(screen.getByTestId('shopping-mode-switch').props.accessibilityState).toMatchObject({ disabled: true }),
    );
    await fireEvent.press(screen.getByTestId('shopping-mode-switch'));
    expect(screen.queryByTestId('shopping-mode-b2b')).toBeNull();
    expect(navigated()).toHaveLength(0);

    // The answer is in: the switch works again.
    await act(async () => finish(null));
    await waitFor(() =>
      expect(screen.getByTestId('shopping-mode-switch').props.accessibilityState).toMatchObject({ disabled: false }),
    );
    await openSwitch();
    expect(screen.getByTestId('shopping-mode-b2b')).toBeTruthy();
  });
});
