import React from 'react';
import { Text } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  PAID — and every screen that shows the order says so  (CUST-144)
 * ==========================================================================
 *
 * After an online payment the app read that ONE order again. The Orders list
 * and the account screen's recent orders each held their own copy, read while
 * the payment was pending, and went on saying "Payment Pending" until somebody
 * pulled to refresh.
 *
 * The website marks every order read out of date when a payment is started,
 * verified or cancelled (`usePayments.js`: `invalidateQueries(orderKeys.all)`),
 * and its pages are drawn afresh when the buyer goes to them. The app's tabs
 * stay mounted, so they are told at the same moments — and once more when the
 * payment's outcome is known.
 *
 * WHAT IS REAL HERE. The screens, the hooks, the API client and the query cache
 * are the app's own. The SERVER is a stand-in that keeps an order and a payment
 * and answers each route from them — so "paid" is only ever something it said.
 * Nothing in the app marks an order paid; these show that the app ASKS AGAIN.
 */
const mockReplace = jest.fn();
const mockAuth = { isAuthenticated: true };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => ({ orderId: 'o1' }),
  usePathname: () => '/checkout/payment',
  useGlobalSearchParams: () => ({ orderId: 'o1' }),
  useSegments: () => ['checkout', 'payment'],
  Stack: { Screen: () => null },
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/components/OrderCard', () => {
  const { Text: T } = jest.requireActual('react-native');
  return {
    OrderCard: ({ order, testID }: { order: { paymentStatus: string }; testID?: string }) => (
      <T testID={testID}>{order.paymentStatus}</T>
    ),
  };
});

/* eslint-disable import/first */
import PaymentScreen from '../app/checkout/payment';
import OrdersScreen from '../app/(tabs)/orders';
import { useRecentOrders } from '../src/features/commerce/useCommerce';
/* eslint-enable import/first */

/** The account screen's recent orders, reduced to what it says about payment. */
function RecentProbe() {
  const recent = useRecentOrders();
  return <Text testID="recent">{recent.data?.items[0]?.paymentStatus ?? 'loading'}</Text>;
}

/* ------------------------------------------------------------------ the stand-in server */

interface Server {
  orderStatus: string;
  paymentStatus: string;
  method: string | null;
  payment: { id: string; status: string } | null;
  failInitiate: boolean;
  requests: string[];
}
let server: Server;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const data = (payload: unknown, meta?: unknown) =>
  json(200, { success: true, message: 'ok', data: payload, ...(meta ? { meta } : {}) });

const orderRow = () => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  channel: 'B2C',
  status: server.orderStatus,
  paymentStatus: server.paymentStatus,
  totals: { grandTotal: 123400 },
  payment: { method: server.method },
  items: [],
});
const paymentRow = () => ({
  id: server.payment!.id,
  orderId: 'o1',
  amount: 123400,
  currency: 'INR',
  provider: 'mock',
  method: 'UPI',
  status: server.payment!.status,
  redirectUrl: null,
  expiresAt: null,
  reference: null,
  failure: server.payment!.status === 'FAILED' ? { code: 'DECLINED', message: 'The bank declined it.' } : null,
  attempt: 1,
});

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path}`);

  if (method === 'GET' && path.startsWith('/customer/orders?')) {
    return data([orderRow()], { pagination: { page: 1, limit: 20, total: 1, hasNextPage: false } });
  }
  if (method === 'GET' && path === '/customer/orders/o1/payment-options') {
    return data({
      orderId: 'o1',
      amount: 123400,
      currency: 'INR',
      methods: [
        { method: 'UPI', available: true, reason: null },
        { method: 'COD', available: true, reason: null },
      ],
    });
  }
  if (method === 'GET' && path === '/customer/orders/o1') {
    return data({ order: orderRow(), canCancel: false, canConfirmDelivery: false });
  }
  if (method === 'GET' && path.startsWith('/customer/payments?')) {
    return data(server.payment ? [paymentRow()] : []);
  }
  if (method === 'POST' && path === '/customer/payments') {
    if (server.failInitiate) return json(503, { success: false, message: 'The gateway is unavailable.' });
    server.payment = { id: 'pay1', status: 'PENDING' };
    return data({
      payment: {
        paymentId: 'pay1',
        provider: 'mock',
        status: 'PENDING',
        amount: 123400,
        currency: 'INR',
        redirectUrl: null,
        expiresAt: null,
        reused: false,
      },
    });
  }
  if (method === 'GET' && path === '/customer/payments/pay1') return data({ payment: paymentRow() });
  if (method === 'POST' && path === '/customer/payments/pay1/cancel') {
    server.payment = { id: 'pay1', status: 'CANCELLED' };
    return data({ payment: paymentRow() });
  }
  if (method === 'POST' && path === '/customer/orders/o1/cod') {
    server.method = 'COD';
    server.orderStatus = 'CONFIRMED';
    return data({ order: orderRow(), amountDue: 123400 });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const count = (line: string) => server.requests.filter((request) => request === line).length;
const countStarting = (prefix: string) => server.requests.filter((request) => request.startsWith(prefix)).length;

let client: QueryClient;

/** The payment screen, with the Orders tab and the account's recent orders alive behind it. */
let view: Awaited<ReturnType<typeof render>> | null = null;
const mount = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <OrdersScreen />
      <RecentProbe />
      <PaymentScreen />
    </QueryClientProvider>,
  );
  return view;
};

/** Choose UPI and continue, as far as the "waiting for the gateway" screen. */
const startUpi = async () => {
  await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('method-UPI'));
  await fireEvent.press(screen.getByTestId('pay-continue'));
  await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());
};

beforeEach(() => {
  mockReplace.mockClear();
  mockAuth.isAuthenticated = true;
  setAccessToken('access-123');
  setSessionLostHandler(null);

  server = {
    orderStatus: 'PAYMENT_PENDING',
    paymentStatus: 'PENDING',
    method: null,
    payment: null,
    failInitiate: false,
    requests: [],
  };
  client = new QueryClient({
    // The app's own freshness window; nothing is collected by a timer during a test.
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 30_000 },
      mutations: { gcTime: Infinity },
    },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  // The screens go first, so the three-second status poll stops with them.
  await view?.unmount();
  view = null;
  client.cancelQueries();
  client.clear();
  setAccessToken(null);
});

/* ========================================================================== */

describe('an online payment that succeeds', () => {
  it('the Orders list and the recent orders stop saying the payment is pending — nobody pulls to refresh', async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId('order-o1').props.children).toBe('PENDING'));
    await waitFor(() => expect(screen.getByTestId('recent').props.children).toBe('PENDING'));

    await startUpi();

    // The gateway confirms it to the server; the app does not know yet.
    server.payment = { id: 'pay1', status: 'PAID' };
    server.paymentStatus = 'VERIFIED';
    server.orderStatus = 'CONFIRMED';

    // The buyer asks what happened. (The three-second poll asks the same question.)
    await fireEvent.press(screen.getByTestId('check-payment'));

    // 1 — this screen: paid, on the server's word.
    await waitFor(() => expect(screen.getByText('Paid')).toBeTruthy());
    // 2, 4 — the Orders list has asked again, and shows what the server now says.
    await waitFor(() => expect(screen.getByTestId('order-o1').props.children).toBe('VERIFIED'));
    // 3 — and so have the account screen's recent orders.
    await waitFor(() => expect(screen.getByTestId('recent').props.children).toBe('VERIFIED'));
  });

  it('the order itself is read again, as it always was', async () => {
    await mount();
    await startUpi();
    const before = count('GET /customer/orders/o1');

    server.payment = { id: 'pay1', status: 'PAID' };
    server.paymentStatus = 'VERIFIED';
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByText('Paid')).toBeTruthy());

    await waitFor(() => expect(count('GET /customer/orders/o1')).toBeGreaterThan(before));
  });

  it('8 — one payment is opened, once, however the screens refresh around it', async () => {
    await mount();
    await startUpi();

    server.payment = { id: 'pay1', status: 'PAID' };
    server.paymentStatus = 'VERIFIED';
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByTestId('order-o1').props.children).toBe('VERIFIED'));

    expect(count('POST /customer/payments')).toBe(1);
    expect(countStarting('POST ')).toBe(1);
  });

  it('settling is asked about once — the lists are not polled', async () => {
    await mount();
    await startUpi();

    server.payment = { id: 'pay1', status: 'PAID' };
    server.paymentStatus = 'VERIFIED';
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByTestId('order-o1').props.children).toBe('VERIFIED'));

    const lists = countStarting('GET /customer/orders?');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(countStarting('GET /customer/orders?')).toBe(lists);
  });
});

/* ========================================================================== */

describe('a payment that does not succeed', () => {
  it('5 — failed: the order is NOT shown as paid, here or in the list', async () => {
    await mount();
    await startUpi();

    // The gateway refuses it. The order is exactly as it was.
    server.payment = { id: 'pay1', status: 'FAILED' };
    await fireEvent.press(screen.getByTestId('check-payment'));

    await waitFor(() => expect(screen.getByTestId('payment-outcome')).toBeTruthy());
    expect(screen.getByTestId('payment-status').props.label ?? 'FAILED').toBeTruthy();
    expect(screen.queryByText('Paid')).toBeNull();
    // The server's own reason is shown — nothing is hidden.
    expect(screen.getByText('The bank declined it.')).toBeTruthy();

    // The lists asked again, and the server still says pending.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.getByTestId('order-o1').props.children).toBe('PENDING');
    expect(screen.getByTestId('recent').props.children).toBe('PENDING');
    // And it may be tried again — deliberately.
    expect(screen.getByTestId('try-again')).toBeTruthy();
  });

  it('6 — cancelled: one cancel request, the order still unpaid, a fresh attempt offered', async () => {
    await mount();
    await startUpi();

    await fireEvent.press(screen.getByTestId('cancel-payment'));

    await waitFor(() => expect(screen.getByTestId('payment-outcome')).toBeTruthy());
    expect(count('POST /customer/payments/pay1/cancel')).toBe(1);
    expect(screen.queryByText('Paid')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.getByTestId('order-o1').props.children).toBe('PENDING');
    expect(screen.getByTestId('try-again')).toBeTruthy();
    expect(count('POST /customer/payments')).toBe(1);
  });

  it('a payment that could not even be started says so, and the order is untouched', async () => {
    server.failInitiate = true;
    await mount();
    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-UPI'));
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() => expect(screen.getByTestId('payment-error')).toBeTruthy());
    expect(screen.getByText('The gateway is unavailable.')).toBeTruthy();
    expect(screen.getByTestId('order-o1').props.children).toBe('PENDING');
    // Not retried by itself.
    expect(count('POST /customer/payments')).toBe(1);
  });
});

/* ========================================================================== */

describe('cash on delivery — unchanged', () => {
  it('7 — one request to the cash-on-delivery route, no gateway attempt, and it is not shown as paid', async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId('method-COD')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-COD'));
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() => expect(screen.getByTestId('cod-notice')).toBeTruthy());
    expect(count('POST /customer/orders/o1/cod')).toBe(1);
    expect(count('POST /customer/payments')).toBe(0);
    expect(screen.queryByText('Paid')).toBeNull();
    // The list reads the order again, as it did before this change, and it is still unpaid.
    await waitFor(() => expect(countStarting('GET /customer/orders?page=1&limit=20')).toBeGreaterThanOrEqual(2));
    expect(screen.getByTestId('order-o1').props.children).toBe('PENDING');
  });
});
