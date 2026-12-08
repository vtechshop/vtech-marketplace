import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  A PAYMENT THAT SETTLES ON AN ORDER WHOSE STOCK SOLD OUT — as on the website
 * ==========================================================================
 *
 * If a hold lapsed while the payment was in progress and the units were sold
 * to someone else, the server records the payment, CANCELS the order with a
 * reason saying the payment is being refunded, and refunds it. Never confirmed.
 *
 * This screen sees the payment settle through its status check (or its poll),
 * reads the order again (it always did, on a settled payment), and must then
 * say what the server says: "This order was cancelled", with the reason — the
 * website's page shows the same (spec 66-payment-stock-hold). Never
 * "Payment received".
 *
 * The screen, its hooks, the API client and the query cache are the app's own;
 * the server is a stand-in answering as the real one does in that case.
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

const REASON =
  'An item in this order sold out before your payment was confirmed, so the order was cancelled. '
  + 'Your payment is being refunded in full to the original payment method.';

let server: {
  order: { status: string; paymentStatus: string; cancelledAt: string | null; cancellationReason: string | null };
  payment: { id: string; status: string } | null;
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
  cancelledAt: server.order.cancelledAt,
  cancellationReason: server.order.cancellationReason,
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
  failure: null,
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
    server.payment = { id: 'pay1', status: 'PENDING' };
    return data({
      payment: { paymentId: 'pay1', provider: 'mock', status: 'PENDING', amount: 123400, currency: 'INR', redirectUrl: null, expiresAt: null, reused: false },
    });
  }
  if (method === 'GET' && path === '/customer/payments/pay1') return data({ payment: paymentRow() });
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const startUpi = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <PaymentScreen />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('method-UPI'));
  await fireEvent.press(screen.getByTestId('pay-continue'));
  await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());
};

/** What the server has done by the time the screen next asks. */
const soldOut = (paymentStatus: 'PAID' | 'REFUNDED') => {
  server.payment = { id: 'pay1', status: paymentStatus };
  server.order = {
    status: 'CANCELLED',
    paymentStatus: paymentStatus === 'REFUNDED' ? 'REFUNDED' : 'VERIFIED',
    cancelledAt: '2026-10-28T09:30:00.000Z',
    cancellationReason: REASON,
  };
};

beforeEach(() => {
  mockReplace.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = {
    order: { status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', cancelledAt: null, cancellationReason: null },
    payment: null,
  };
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

describe('the payment settled, but the order was cancelled because its stock sold out', () => {
  for (const paymentStatus of ['REFUNDED', 'PAID'] as const) {
    it(`payment ${paymentStatus}: shows the cancellation and its reason — never "Payment received"`, async () => {
      await startUpi();
      soldOut(paymentStatus);

      // The buyer asks what happened. (The three-second poll asks the same question.)
      await fireEvent.press(screen.getByTestId('check-payment'));

      await waitFor(() => expect(screen.getByTestId('nothing-to-pay')).toBeTruthy());
      expect(screen.getByText('This order was cancelled')).toBeTruthy();
      expect(screen.getByText(/sold out before your payment was confirmed/)).toBeTruthy();
      expect(screen.getByText(/being refunded in full/)).toBeTruthy();
      expect(screen.queryByText('Payment received')).toBeNull();
      expect(screen.queryByTestId('check-payment')).toBeNull();
      expect(screen.queryByTestId('try-again')).toBeNull();
    });
  }
});
