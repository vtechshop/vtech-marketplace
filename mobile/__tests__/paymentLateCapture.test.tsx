import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  AN ATTEMPT THAT EXPIRED, THEN WAS CAPTURED LATE — as on the website
 * ==========================================================================
 *
 * The server no longer drops a capture that arrives after it expired an
 * attempt: it applies it (a late capture), so the order can become paid while
 * this screen still shows the expired attempt. So:
 *
 *   - an expired attempt does not promise "nothing was charged" — the money can
 *     still arrive; the screen says it is then matched to the order or refunded;
 *   - "Try again" after such a capture is refused by the server ("already been
 *     paid for"), the refusal is shown, and the order is read again — so the
 *     screen shows it paid instead of leaving the expired attempt on screen.
 *
 * The website does the same (spec 66-payment-stock-hold, "captured late").
 */
const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => ({ orderId: 'o1' }),
  Stack: { Screen: () => null },
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));

/* eslint-disable import/first */
import PaymentScreen from '../app/checkout/payment';
/* eslint-enable import/first */

let server: {
  order: { status: string; paymentStatus: string };
  payment: { id: string; status: string; failure: { code: string; message: string } | null } | null;
  /** What POST /customer/payments answers once the order is paid. */
  refuseInitiate: boolean;
  initiations: number;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const data = (payload: unknown) => json(200, { success: true, message: 'ok', data: payload });

const orderRow = () => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  channel: 'B2C',
  status: server.order.status,
  paymentStatus: server.order.paymentStatus,
  totals: { grandTotal: 123400 },
  payment: { method: null },
  cancelledAt: null,
  cancellationReason: null,
  items: [],
});
const paymentRow = () => ({
  id: 'pay1',
  orderId: 'o1',
  amount: 123400,
  currency: 'INR',
  provider: 'mock',
  method: 'UPI',
  status: server.payment!.status,
  redirectUrl: null,
  expiresAt: null,
  reference: null,
  failure: server.payment!.failure,
  attempt: 1,
});

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';

  if (method === 'GET' && path === '/customer/orders/o1') {
    return data({ order: orderRow(), canCancel: false, canConfirmDelivery: false });
  }
  if (method === 'GET' && path.startsWith('/customer/orders?')) {
    return json(200, { success: true, message: 'ok', data: [orderRow()], meta: { pagination: { page: 1, total: 1, hasNextPage: false } } });
  }
  if (method === 'GET' && path === '/customer/orders/o1/payment-options') {
    return data({ orderId: 'o1', amount: 123400, currency: 'INR', methods: [{ method: 'UPI', available: true, reason: null }] });
  }
  if (method === 'GET' && path.startsWith('/customer/payments?')) return data(server.payment ? [paymentRow()] : []);
  if (method === 'POST' && path === '/customer/payments') {
    server.initiations += 1;
    if (server.refuseInitiate) {
      return json(409, { success: false, code: 'CONFLICT', message: 'This order has already been paid for.' });
    }
    server.payment = { id: 'pay1', status: 'PENDING', failure: null };
    return data({
      payment: { paymentId: 'pay1', provider: 'mock', status: 'PENDING', amount: 123400, currency: 'INR', redirectUrl: null, expiresAt: null, reused: false },
    });
  }
  if (method === 'GET' && path === '/customer/payments/pay1') return data({ payment: paymentRow() });
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

/** Open an attempt, then the server's sweep expires it. */
const expiredAttempt = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <PaymentScreen />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('method-UPI'));
  await fireEvent.press(screen.getByTestId('pay-continue'));
  await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());

  server.payment = { id: 'pay1', status: 'FAILED', failure: { code: 'EXPIRED', message: 'The payment attempt expired.' } };
  server.order = { status: 'PAYMENT_PENDING', paymentStatus: 'FAILED' };
  await fireEvent.press(screen.getByTestId('check-payment'));
  await waitFor(() => expect(screen.getByText('This payment attempt expired')).toBeTruthy());
};

beforeEach(() => {
  mockReplace.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { order: { status: 'PAYMENT_PENDING', paymentStatus: 'PENDING' }, payment: null, refuseInitiate: false, initiations: 0 };
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 30_000 }, mutations: { gcTime: Infinity } },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.cancelQueries();
  client.clear();
  setAccessToken(null);
});

describe('an attempt that expired', () => {
  it('does not promise that nothing was charged, and says what happens if it was', async () => {
    await expiredAttempt();

    expect(screen.queryByText(/nothing was charged/i)).toBeNull();
    expect(screen.getByText(/matched to your order automatically, or refunded in full/)).toBeTruthy();
    expect(screen.getByText(/start a new attempt when you are ready/)).toBeTruthy();
    expect(screen.getByTestId('try-again')).toBeTruthy();
  });
});

const lateCapturePaysTheOrder = () => {
  server.payment = { id: 'pay1', status: 'PAID', failure: { code: 'EXPIRED', message: 'The payment attempt expired.' } };
  server.order = { status: 'CONFIRMED', paymentStatus: 'VERIFIED' };
  server.refuseInitiate = true;
};

describe('the attempt was captured late, after the screen showed it expired', () => {
  it('"Try again" reads the order again and shows it paid — no second payment is started', async () => {
    await expiredAttempt();
    lateCapturePaysTheOrder();

    await fireEvent.press(screen.getByTestId('try-again'));

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(screen.queryByText('This payment attempt expired')).toBeNull();
    expect(screen.queryByTestId('pay-continue')).toBeNull();
    expect(server.initiations).toBe(1);
  });

  it('captured while the customer was choosing again: the server\'s refusal, then the order as paid', async () => {
    await expiredAttempt();
    await fireEvent.press(screen.getByTestId('try-again'));
    await waitFor(() => expect(screen.getByTestId('pay-continue')).toBeTruthy());

    // The capture lands now, between choosing and continuing.
    lateCapturePaysTheOrder();
    await fireEvent.press(screen.getByTestId('method-UPI'));
    await fireEvent.press(screen.getByTestId('pay-continue'));

    expect(server.initiations).toBe(2);
    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(screen.queryByTestId('pay-continue')).toBeNull();
  });
});
