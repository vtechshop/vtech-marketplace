import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  ORDERS, PAGE AFTER PAGE — a page that failed is not asked for again  (CUST-104)
 * ==========================================================================
 *
 * The orders list asks for its next page as the end of the list comes into
 * view. When that page FAILED, the end of the list was still in view — and the
 * list asked again, and again, for as long as it stayed there. The website
 * never repeats a request by itself (`pages/Orders.jsx`).
 *
 * Now the list follows the rule the catalogue and the notification inbox
 * already follow (`mayAutoLoadNextPage`): scrolling does not ask while a page
 * is loading, nor straight after one failed. The orders already loaded stay,
 * the failure is said under them, and "Try again" — a person's own tap — is
 * what asks for that page again.
 *
 * Real hook, real API client, real query cache; only `fetch` is a stub. "The
 * end of the list coming into view" is the list's own `onEndReached`, fired
 * here as the list fires it.
 */
const mockPush = jest.fn();
const mockAuth = { isAuthenticated: true };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => '/orders',
  useGlobalSearchParams: () => ({}),
  useSegments: () => ['(tabs)', 'orders'],
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/components/OrderCard', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    OrderCard: ({ order, testID }: { order: { orderNumber: string }; testID?: string }) => (
      <Text testID={testID}>{order.orderNumber}</Text>
    ),
  };
});

/* eslint-disable import/first */
import OrdersScreen from '../app/(tabs)/orders';
/* eslint-enable import/first */

const order = (n: number) => ({ id: `o${n}`, orderNumber: `ORD-${n}`, channel: 'B2C' });

const pageOf = (page: number, ids: number[], hasNextPage: boolean, total = 4) => ({
  ok: true,
  status: 200,
  json: async () => ({
    success: true,
    message: 'ok',
    data: ids.map(order),
    meta: { pagination: { page, limit: 20, total, hasNextPage } },
  }),
});
const serverError = () => ({
  ok: false,
  status: 503,
  json: async () => ({ success: false, message: 'The server is busy.', code: 'UNAVAILABLE' }),
});

let client: QueryClient;
/** What the server answers for each page number; changed by a test as it goes. */
let answers: Record<number, () => unknown>;

const requestsFor = (page: number) =>
  (global.fetch as jest.Mock).mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes('/customer/orders') && url.includes(`page=${page}`));

/** The end of the list comes into view — the list's own signal. */
const reachEnd = () => fireEvent(screen.getByTestId('orders-list'), 'endReached');
/** Long enough for a request, had one been started, to be made. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <OrdersScreen />
    </QueryClientProvider>,
  );

beforeEach(() => {
  mockPush.mockClear();
  mockAuth.isAuthenticated = true;
  setAccessToken('access-123');
  setSessionLostHandler(null);

  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  answers = {
    1: () => pageOf(1, [1, 2], true),
    2: () => pageOf(2, [3, 4], false),
  };
  global.fetch = jest.fn(async (url: unknown) => {
    const page = Number(/[?&]page=(\d+)/.exec(String(url))?.[1] ?? 1);
    return answers[page]();
  }) as unknown as typeof fetch;
});

afterEach(() => {
  setAccessToken(null);
  client.clear();
});

/* ========================================================================== */

describe('loading orders', () => {
  it('A / H — the first page loads, and says how many orders there are', async () => {
    await mount();

    await waitFor(() => expect(screen.getByTestId('order-o1')).toBeTruthy());
    expect(screen.getByTestId('order-o2')).toBeTruthy();
    expect(screen.getByTestId('orders-total').props.children).toBe('4 orders');
    expect(requestsFor(1)).toHaveLength(1);
    expect(requestsFor(1)[0]).toContain('limit=20');
    expect(requestsFor(2)).toHaveLength(0);
  });

  it('B — reaching the end asks for the next page, once, and adds it', async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId('order-o2')).toBeTruthy());

    await reachEnd();

    await waitFor(() => expect(screen.getByTestId('order-o4')).toBeTruthy());
    expect(screen.getByTestId('order-o1')).toBeTruthy();
    expect(requestsFor(2)).toHaveLength(1);

    // There is no page three, however long the end stays in view.
    await reachEnd();
    await reachEnd();
    await settle();
    expect(requestsFor(3)).toHaveLength(0);
    expect(requestsFor(2)).toHaveLength(1);
  });

  it('does not ask twice while a page is already on its way', async () => {
    let release: (value: unknown) => void = () => undefined;
    answers[2] = () => new Promise((resolve) => (release = resolve));
    await mount();
    await waitFor(() => expect(screen.getByTestId('order-o2')).toBeTruthy());

    await reachEnd();
    await waitFor(() => expect(requestsFor(2)).toHaveLength(1));
    // The list now SAYS page 2 is on its way. Only then is the end reported
    // again — what a person scrolling while it loads does.
    await screen.findByText('Loading more…');
    await reachEnd();
    await reachEnd();
    await settle();
    expect(requestsFor(2)).toHaveLength(1);

    release(pageOf(2, [3, 4], false));
    await waitFor(() => expect(screen.getByTestId('order-o4')).toBeTruthy());
  });

  it('does not ask twice when the end is reported again before the list has redrawn', async () => {
    let release: (value: unknown) => void = () => undefined;
    answers[2] = () => new Promise((resolve) => (release = resolve));
    await mount();
    await waitFor(() => expect(screen.getByTestId('order-o2')).toBeTruthy());

    // Twice from the SAME render: the second call still sees "not loading".
    const { onEndReached } = screen.getByTestId('orders-list').props;
    await act(async () => {
      onEndReached({ distanceFromEnd: 0 });
      onEndReached({ distanceFromEnd: 0 });
    });
    await settle();
    expect(requestsFor(2)).toHaveLength(1);

    release(pageOf(2, [3, 4], false));
    await waitFor(() => expect(screen.getByTestId('order-o4')).toBeTruthy());
    // Settled, the guard is down: there is simply no page three to ask for.
    await reachEnd();
    await settle();
    expect(requestsFor(3)).toHaveLength(0);
  });
});

describe('a next page that fails', () => {
  const failPageTwo = async () => {
    answers[2] = serverError;
    await mount();
    await waitFor(() => expect(screen.getByTestId('order-o2')).toBeTruthy());
    await reachEnd();
    await waitFor(() => expect(screen.getByTestId('orders-more-error')).toBeTruthy());
  };

  it('F — keeps the orders already loaded, and says what happened under them', async () => {
    await failPageTwo();

    expect(screen.getByTestId('order-o1')).toBeTruthy();
    expect(screen.getByTestId('order-o2')).toBeTruthy();
    expect(screen.getByText('Could not load more orders')).toBeTruthy();
    // The server's own words — nothing is hidden.
    expect(screen.getByText('The server is busy.')).toBeTruthy();
    // And it is not the whole screen's error.
    expect(screen.queryByTestId('orders-error')).toBeNull();
  });

  it('C — is not asked for again by itself', async () => {
    await failPageTwo();
    expect(requestsFor(2)).toHaveLength(1);

    await settle();
    expect(requestsFor(2)).toHaveLength(1);
  });

  it('D — nor by the end of the list staying in view, nor by being drawn again', async () => {
    answers[2] = serverError;
    const view = await mount();
    await waitFor(() => expect(screen.getByTestId('order-o2')).toBeTruthy());
    await reachEnd();
    await waitFor(() => expect(screen.getByTestId('orders-more-error')).toBeTruthy());

    for (let again = 0; again < 5; again += 1) {
      await reachEnd();
      await view.rerender(
        <QueryClientProvider client={client}>
          <OrdersScreen />
        </QueryClientProvider>,
      );
    }
    await settle();

    expect(requestsFor(2)).toHaveLength(1);
    expect(requestsFor(1)).toHaveLength(1);
    expect(screen.getByTestId('orders-more-error')).toBeTruthy();
  });

  it('E — "Try again" asks for that page again, and the list carries on from there', async () => {
    await failPageTwo();

    // The server has recovered; only a person's tap finds that out.
    answers[2] = () => pageOf(2, [3, 4], false);
    await fireEvent.press(screen.getByText('Try again'));

    await waitFor(() => expect(screen.getByTestId('order-o4')).toBeTruthy());
    expect(requestsFor(2)).toHaveLength(2);
    expect(screen.queryByTestId('orders-more-error')).toBeNull();
    expect(screen.getByTestId('order-o1')).toBeTruthy();
  });

  it('E — a retry that fails again is one more request, not a loop', async () => {
    await failPageTwo();

    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(requestsFor(2)).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('orders-more-error')).toBeTruthy());

    await reachEnd();
    await settle();
    expect(requestsFor(2)).toHaveLength(2);
  });
});

describe('the states around it', () => {
  it('the FIRST page failing is the whole screen’s error, with its retry', async () => {
    answers[1] = serverError;
    await mount();

    await waitFor(() => expect(screen.getByTestId('orders-error')).toBeTruthy());
    expect(screen.getByText('Could not load your orders')).toBeTruthy();
    expect(screen.getByText('The server is busy.')).toBeTruthy();
    expect(screen.queryByTestId('orders-more-error')).toBeNull();
  });

  it('no orders at all is the empty state', async () => {
    answers[1] = () => pageOf(1, [], false, 0);
    await mount();

    await waitFor(() => expect(screen.getByText('No orders yet')).toBeTruthy());
  });

  it('G — signed out, nothing is asked at all (CUST-246)', async () => {
    mockAuth.isAuthenticated = false;
    setAccessToken(null);
    await mount();

    expect(screen.getByText('Sign in to see your orders')).toBeTruthy();
    await settle();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
