import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  THE PAYMENT SCREEN, WHEN THE ORDER CANNOT BE READ  (CUST-126)
 * ==========================================================================
 *
 * The website's payment page, when it cannot load the order
 * (`pages/Payment.jsx`, the `isError` branch): "Order not found" for a 404,
 * "Could not load this order" with the server's words for anything else — and
 * under either, "Back to your orders". An account that may not read orders at
 * all never reaches the page: the router shows "Access denied" first.
 *
 * The app said the same two things and offered no way out but the header's
 * back arrow, and it drew a refusal (403) as "Could not load this order". Now
 * each has the website's way out, and a refusal is the app's "Access denied".
 *
 * WHAT IS NOT DONE, AND MUST NOT BE: an order that could not be read is not
 * treated as an order with nothing on it. No amount, no method, no attempt
 * looked up, no payment started.
 *
 * Real screen, hooks, API client and query cache. The server is a stand-in
 * whose order route can fail in each way a real one does; it records every
 * request it is sent.
 */
const mockReplace = jest.fn();
const mockRouterReplace = jest.fn();
const mockAuth = { isAuthenticated: true };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => ({ orderId: 'o1' }),
  Stack: { Screen: () => null },
  // What the shared "Access denied" state reaches for when its button is pressed.
  router: { replace: (...args: unknown[]) => mockRouterReplace(...args) },
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import PaymentScreen from '../app/checkout/payment';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

type OrderRoute = 'ok' | 'offline' | { status: number; message: string; code?: string };

let server: {
  /** How the order route answers. */
  route: OrderRoute;
  order: { status: string; paymentStatus: string; method: string | null; cancellationReason?: string | null };
  hold: Promise<unknown> | null;
  requests: string[];
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const data = (payload: unknown) => json(200, { success: true, message: 'ok', data: payload });

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path.split('?')[0]}`);

  if (method === 'GET' && path === '/customer/orders/o1') {
    await server.hold;
    if (server.route === 'offline') throw new TypeError('Network request failed');
    if (server.route !== 'ok') {
      return json(server.route.status, { success: false, message: server.route.message, code: server.route.code });
    }
    return data({
      order: {
        id: 'o1',
        orderNumber: 'ORD-1',
        channel: 'B2C',
        status: server.order.status,
        paymentStatus: server.order.paymentStatus,
        totals: { grandTotal: 123400 },
        payment: { method: server.order.method },
        cancelledAt: null,
        cancellationReason: server.order.cancellationReason ?? null,
        items: [],
      },
      canCancel: false,
      canConfirmDelivery: false,
    });
  }
  if (method === 'GET' && path === '/customer/orders/o1/payment-options') {
    return data({ orderId: 'o1', amount: 123400, currency: 'INR', methods: [{ method: 'UPI', available: true, reason: null }] });
  }
  if (method === 'GET' && path.startsWith('/customer/payments?')) return data([]);
  // The refresh route: this account's session cannot be renewed from here.
  if (path === '/auth/refresh') return json(401, { success: false, message: 'Invalid refresh token' });
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const orderReads = () => server.requests.filter((request) => request === 'GET /customer/orders/o1').length;
/** Anything that looks up, offers or starts a payment. */
const paymentTraffic = () =>
  server.requests.filter(
    (request) => request.includes('/customer/payments') || request.includes('payment-options') || !request.startsWith('GET '),
  );

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const open = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <PaymentScreen />
    </QueryClientProvider>,
  );
};

/** Nothing of the payment itself is on screen. */
const showsNoPayment = () => {
  expect(screen.queryByText(/^Order ORD-1 · /)).toBeNull();
  expect(screen.queryByTestId('payment-amount')).toBeNull();
  expect(screen.queryByTestId('pay-continue')).toBeNull();
  expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
  expect(screen.queryByTestId('cod-notice')).toBeNull();
  expect(screen.queryByText('Payment received')).toBeNull();
};

beforeEach(() => {
  mockReplace.mockClear();
  mockRouterReplace.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = {
    route: 'ok',
    order: { status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null },
    hold: null,
    requests: [],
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
});

/* ========================================================================== */

describe('the server failed, or could not be reached', () => {
  it.each([
    ['the server is failing (503)', { status: 503, message: 'The server is busy.' } as OrderRoute, 'The server is busy.'],
    ['the phone has no connection', 'offline' as OrderRoute, 'No connection. Check your network and try again.'],
  ])('%s: the failure is said, with a way to try again and a way out', async (_name, route, message) => {
    server.route = route;
    await open();

    await waitFor(() => expect(screen.getByText('Could not load this order')).toBeTruthy());
    // In the server's words (or the client's, when no server answered) — nothing is swallowed.
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
    expect(screen.getByTestId('payment-back-to-orders')).toBeTruthy();
    expect(screen.getByText('Back to your orders')).toBeTruthy();
    showsNoPayment();
  });

  it('"Back to your orders" goes to the Orders tab', async () => {
    server.route = { status: 503, message: 'The server is busy.' };
    await open();
    await waitFor(() => expect(screen.getByTestId('payment-back-to-orders')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('payment-back-to-orders'));

    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/orders');
  });

  it('no payment is looked up, offered or started for an order that could not be read', async () => {
    server.route = { status: 503, message: 'The server is busy.' };
    await open();
    await waitFor(() => expect(screen.getByText('Could not load this order')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(server.requests).toEqual(['GET /customer/orders/o1']);
    expect(paymentTraffic()).toEqual([]);
  });

  it('"Try again" reads the order again — once — and the payment appears when it can be read', async () => {
    server.route = { status: 503, message: 'The server is busy.' };
    await open();
    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());

    server.route = 'ok';
    await fireEvent.press(screen.getByText('Try again'));

    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    expect(orderReads()).toBe(2);
    expect(screen.queryByText('Could not load this order')).toBeNull();
    expect(screen.queryByTestId('payment-back-to-orders')).toBeNull();
  });

  it('an order that turns out to be cancelled, once it can be read, is the cancelled order (CUST-503)', async () => {
    server.route = { status: 503, message: 'The server is busy.' };
    server.order = { status: 'CANCELLED', paymentStatus: 'VERIFIED', method: 'COD', cancellationReason: 'Out of stock' };
    await open();
    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());

    server.route = 'ok';
    await fireEvent.press(screen.getByText('Try again'));

    await waitFor(() => expect(screen.getByText('This order was cancelled')).toBeTruthy());
    expect(screen.getByText('Reason: Out of stock')).toBeTruthy();
    expect(screen.queryByText('Amount due on delivery')).toBeNull();
    expect(screen.queryByText('Payment received')).toBeNull();
    expect(paymentTraffic()).toEqual([]);
  });
});

/* ========================================================================== */

describe('the order is missing, or is somebody else’s', () => {
  it('404: "Order not found", the website’s sentence, and the way out — with no "Try again"', async () => {
    server.route = { status: 404, message: 'Order not found', code: 'NOT_FOUND' };
    await open();

    await waitFor(() => expect(screen.getByText('Order not found')).toBeTruthy());
    expect(screen.getByText('This order does not exist, or it is not yours.')).toBeTruthy();
    expect(screen.getByTestId('payment-back-to-orders')).toBeTruthy();
    // Asking again would get the same answer.
    expect(screen.queryByText('Try again')).toBeNull();
    showsNoPayment();
    expect(paymentTraffic()).toEqual([]);

    await fireEvent.press(screen.getByTestId('payment-back-to-orders'));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/orders');
  });
});

/* ========================================================================== */

describe('the account may not see it', () => {
  it('403: "Access denied" — the shared state, with the server’s reason and its own way out', async () => {
    server.route = { status: 403, message: 'You do not have permission to perform this action', code: 'FORBIDDEN' };
    await open();

    await waitFor(() => expect(screen.getByText('Access denied')).toBeTruthy());
    expect(screen.getByTestId('payment-load-denied')).toBeTruthy();
    expect(
      screen.getByText(
        'Your account does not have permission to view this page. If you think that is wrong, contact an administrator.',
      ),
    ).toBeTruthy();
    // The server's own words are kept.
    expect(screen.getByText('You do not have permission to perform this action')).toBeTruthy();

    // It is not dressed up as a loading failure, and nothing suggests asking again.
    expect(screen.queryByText('Could not load this order')).toBeNull();
    expect(screen.queryByText('Try again')).toBeNull();
    // Orders would be refused too, so that way out is not the one offered.
    expect(screen.queryByTestId('payment-back-to-orders')).toBeNull();
    showsNoPayment();
    expect(paymentTraffic()).toEqual([]);

    await fireEvent.press(screen.getByText('Back to dashboard'));
    expect(mockRouterReplace).toHaveBeenCalledWith('/(tabs)/profile');
  });

  it('a suspended account sees the server’s reason, not a generic one', async () => {
    server.route = { status: 403, message: 'This account has been suspended', code: 'FORBIDDEN' };
    await open();

    await waitFor(() => expect(screen.getByText('Access denied')).toBeTruthy());
    expect(screen.getByText('This account has been suspended')).toBeTruthy();
  });

  it('401 with a session that cannot be renewed: said, with a way out, and no payment asked about', async () => {
    server.route = { status: 401, message: 'Authentication required', code: 'UNAUTHENTICATED' };
    await open();

    await waitFor(() => expect(screen.getByText('Could not load this order')).toBeTruthy());
    expect(screen.getByText('Authentication required')).toBeTruthy();
    expect(screen.getByTestId('payment-back-to-orders')).toBeTruthy();
    expect(screen.queryByText('Access denied')).toBeNull();
    showsNoPayment();
    expect(paymentTraffic()).toEqual([]);
  });
});

/* ========================================================================== */

describe('any other refusal', () => {
  it.each([
    [400, 'Invalid order id'],
    [409, 'This order is being updated. Please try again shortly.'],
    [422, 'orderId must be a valid id'],
    [429, 'Too many requests. Please slow down.'],
  ])('%i: the server’s own message, and the way out', async (status, message) => {
    server.route = { status, message };
    await open();

    await waitFor(() => expect(screen.getByText('Could not load this order')).toBeTruthy());
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByTestId('payment-back-to-orders')).toBeTruthy();
    showsNoPayment();
    expect(paymentTraffic()).toEqual([]);
  });
});

/* ========================================================================== */

describe('when the order CAN be read — unchanged', () => {
  it('while it is being read: "Loading your order…", and nothing else', async () => {
    let release: (value: unknown) => void = () => undefined;
    server.hold = new Promise((resolve) => (release = resolve));
    await open();

    expect(screen.getByText('Loading your order…')).toBeTruthy();
    expect(screen.queryByTestId('payment-back-to-orders')).toBeNull();
    expect(screen.queryByText('Could not load this order')).toBeNull();

    release(null);
    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
  });

  it('an order waiting to be paid: the ways to pay, and no error', async () => {
    await open();

    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    expect(screen.getByTestId('pay-continue')).toBeTruthy();
    expect(screen.getByText(/^Order ORD-1 · /)).toBeTruthy();
    expect(screen.queryByTestId('payment-load-error')).toBeNull();
    expect(screen.queryByTestId('payment-back-to-orders')).toBeNull();
    expect(screen.queryByText('Access denied')).toBeNull();
  });

  it('a cancelled order: the cancelled panel (CUST-503)', async () => {
    server.order = { status: 'CANCELLED', paymentStatus: 'PENDING', method: 'COD' };
    await open();

    await waitFor(() => expect(screen.getByText('This order was cancelled')).toBeTruthy());
    expect(screen.queryByText('Amount due on delivery')).toBeNull();
    expect(screen.queryByTestId('payment-back-to-orders')).toBeNull();
  });

  it.each([
    ['cash on delivery, not collected', { status: 'CONFIRMED', paymentStatus: 'PENDING', method: 'COD' }, 'Amount due on delivery'],
    ['paid online', { status: 'CONFIRMED', paymentStatus: 'VERIFIED', method: 'UPI' }, 'Payment received'],
    ['past paying', { status: 'SHIPPED', paymentStatus: 'PENDING', method: null }, 'This order is not waiting for payment'],
  ])('%s: shown as before', async (_name, order, wording) => {
    server.order = order;
    await open();

    await waitFor(() => expect(screen.getByText(wording)).toBeTruthy());
    expect(screen.queryByTestId('payment-load-error')).toBeNull();
  });
});
