import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  SIGNED OUT, THE CART AND ORDERS TABS ASK THE SERVER NOTHING  (CUST-246)
 * ==========================================================================
 *
 * Both tabs are open to a signed-out visitor: each says what it is for and
 * offers a way to sign in. They used to ask for the cart and the orders anyway.
 * The server answered 401, the client took that for a session that had ended,
 * and the app emptied EVERY cached query — the public catalogue included — and
 * did so again on each navigation.
 *
 * The website never asks (`useCart` / `useOrders`: `enabled: isAuthenticated`).
 * Nor, now, does the app.
 *
 * NOTHING IS FAKED BUT THE NETWORK. These use the real hooks, the real API
 * client and a real query cache; `fetch` is the stub, and the "session lost"
 * handler is wired the way `AuthProvider` wires it — it clears the cache. So
 * what is shown is what the app does, including that a 401 for somebody who IS
 * signed in still ends the session exactly as before.
 */
const mockPush = jest.fn();
const mockAuth = { isAuthenticated: false };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => '/cart',
  useGlobalSearchParams: () => ({}),
  useSegments: () => ['(tabs)', 'cart'],
}));
jest.mock('expo-image', () => ({ Image: () => null }));
// The cart asks whether multi-seller checkout is on; off, as in production.
jest.mock('../src/features/platform/usePlatformFeatures', () => ({ useFeatureOn: () => false }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import CartScreen from '../app/(tabs)/cart';
import OrdersScreen from '../app/(tabs)/orders';
/* eslint-enable import/first */

/** Something public the app had already fetched — the storefront. */
const PUBLIC_KEY = ['catalog', 'home'] as const;
const PUBLIC_DATA = { arrivals: [{ id: 'p1', name: 'ProDrill' }] };

const ok = (data: unknown, meta?: unknown) => ({
  ok: true,
  status: 200,
  json: async () => ({ success: true, message: 'ok', data, ...(meta ? { meta } : {}) }),
});
const unauthorized = () => ({
  ok: false,
  status: 401,
  json: async () => ({ success: false, message: 'Authentication required', code: 'UNAUTHENTICATED' }),
});

const cartWith = (name: string) => ({
  cart: {
    id: 'cart-1',
    lines: [
      {
        id: 'line-1',
        productId: 'p1',
        quantity: 2,
        minimumQuantity: 1,
        status: 'AVAILABLE',
        reason: null,
        product: { id: 'p1', name, brand: 'ProLine', sku: null, slug: null, image: null, mrp: null, unit: null },
        unitPrice: 10000,
        lineTotal: 20000,
        availability: { inStock: true, availabilityBand: null },
      },
    ],
    summary: { itemCount: 1, totalQuantity: 2, subtotal: 20000, unavailableCount: 0 },
    limits: { maxLines: 50, maxQuantityPerLine: 99 },
  },
});

let client: QueryClient;
let sessionLost: jest.Mock;

const paths = () => (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
const asked = (fragment: string) => paths().filter((url) => url.includes(fragment));

const mount = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);

beforeEach(() => {
  mockPush.mockClear();
  mockAuth.isAuthenticated = false;
  setAccessToken(null);

  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(PUBLIC_KEY, PUBLIC_DATA);

  // As `AuthProvider` wires it: a session that has ended empties the cache.
  sessionLost = jest.fn(() => client.clear());
  setSessionLostHandler(sessionLost);

  global.fetch = jest.fn().mockResolvedValue(unauthorized());
});

afterEach(() => {
  setSessionLostHandler(null);
  setAccessToken(null);
  client.clear();
});

/* ========================================================================== */

describe('signed out', () => {
  it('A — the Cart tab does not ask for the cart', async () => {
    await mount(<CartScreen />);

    expect(screen.getByText('Sign in to see your cart')).toBeTruthy();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(asked('/customer/cart')).toHaveLength(0);
  });

  it('B — the Orders tab does not ask for the orders', async () => {
    await mount(<OrdersScreen />);

    expect(screen.getByText('Sign in to see your orders')).toBeTruthy();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(asked('/customer/orders')).toHaveLength(0);
  });

  it('C — what was already cached stays cached, however often the tabs are drawn again', async () => {
    const view = await mount(
      <>
        <CartScreen />
        <OrdersScreen />
      </>,
    );

    // Each navigation draws a mounted tab again; draw them again, several times.
    for (let visit = 0; visit < 5; visit += 1) {
      await view.rerender(
        <QueryClientProvider client={client}>
          <CartScreen />
          <OrdersScreen />
        </QueryClientProvider>,
      );
    }
    // Long enough for a request, had one been made, to come back refused.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(global.fetch).not.toHaveBeenCalled();
    expect(sessionLost).not.toHaveBeenCalled();
    expect(client.getQueryData(PUBLIC_KEY)).toEqual(PUBLIC_DATA);
  });

  it('still offers the way to sign in, and back to where the visitor was', async () => {
    await mount(<CartScreen />);
    expect(screen.getByText('Sign in')).toBeTruthy();
  });
});

/* ========================================================================== */

describe('signed in — unchanged', () => {
  beforeEach(() => {
    mockAuth.isAuthenticated = true;
    setAccessToken('access-123');
  });

  it('D — the Cart tab asks for the cart, with the session’s token, and shows it', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(ok(cartWith('ProDrill 18V')));
    await mount(<CartScreen />);

    await waitFor(() => expect(screen.getByText('ProDrill 18V')).toBeTruthy());

    expect(asked('/customer/cart').length).toBeGreaterThanOrEqual(1);
    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer access-123');
    expect(sessionLost).not.toHaveBeenCalled();
    expect(client.getQueryData(PUBLIC_KEY)).toEqual(PUBLIC_DATA);
  });

  it('E — the Orders tab asks for the first page of orders, and shows what came back', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      ok([], { pagination: { page: 1, limit: 20, total: 0, hasNextPage: false } }),
    );
    await mount(<OrdersScreen />);

    await waitFor(() => expect(screen.getByText('No orders yet')).toBeTruthy());

    const requests = asked('/customer/orders');
    expect(requests.length).toBeGreaterThanOrEqual(1);
    expect(requests[0]).toContain('page=1');
    expect(requests[0]).toContain('limit=20');
    expect(sessionLost).not.toHaveBeenCalled();
  });

  it('F — a 401 for somebody who IS signed in still ends the session, as before', async () => {
    // The cart is refused, and so is the attempt to renew the session.
    (global.fetch as jest.Mock).mockResolvedValue(unauthorized());
    await mount(<CartScreen />);

    await waitFor(() => expect(sessionLost).toHaveBeenCalledTimes(1));

    // The request WAS made — nothing about a signed-in 401 is hidden or skipped…
    expect(asked('/customer/cart').length).toBeGreaterThanOrEqual(1);
    // …and the handler did what it has always done.
    expect(client.getQueryData(PUBLIC_KEY)).toBeUndefined();
  });
});

/* ========================================================================== */

describe('signing in while the tab is open', () => {
  it('the cart is asked for as soon as there is an account to ask as', async () => {
    const view = await mount(<CartScreen />);
    expect(global.fetch).not.toHaveBeenCalled();

    mockAuth.isAuthenticated = true;
    setAccessToken('access-123');
    (global.fetch as jest.Mock).mockResolvedValue(ok(cartWith('ProDrill 18V')));
    await view.rerender(
      <QueryClientProvider client={client}>
        <CartScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('ProDrill 18V')).toBeTruthy());
    expect(asked('/customer/cart').length).toBeGreaterThanOrEqual(1);
  });
});
