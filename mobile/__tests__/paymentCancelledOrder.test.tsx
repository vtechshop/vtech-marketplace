import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  A CANCELLED ORDER HAS NOTHING TO PAY  (CUST-503) — `pages/Payment.jsx`
 * ==========================================================================
 *
 * The website's payment page asks its questions in a fixed order:
 *
 *     cancelled?  →  "This order was cancelled … so there is nothing to pay."
 *     cash on delivery?  →  due on delivery / collected
 *     already paid?  →  payment received
 *     nothing payable and no attempt?  →  "not waiting for payment"
 *     otherwise  →  the payment itself
 *
 * The app asked "cancelled?" LAST. So a cancelled cash-on-delivery order was
 * shown an "Amount due on delivery", and a cancelled order that had been paid
 * for was told it "is confirmed". Now "cancelled?" is asked first, as there.
 *
 * Each case below is an ORDER AS THE SERVER DESCRIBES IT — its status, how it
 * is paid for, where the payment stands — not a string to look for. The
 * screen, its hooks, the API client and the query cache are the app's own; the
 * server is a stand-in that answers from that description and records what it
 * was asked. Nothing in the app decides an order is cancelled or paid.
 */
const mockReplace = jest.fn();
const mockAuth = { isAuthenticated: true };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => ({ orderId: 'o1' }),
  Stack: { Screen: () => null },
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));

/* eslint-disable import/first */
import PaymentScreen from '../app/checkout/payment';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

interface OrderFacts {
  status: string;
  paymentStatus: string;
  method: string | null;
  channel?: string;
  cancelledAt?: string | null;
  cancellationReason?: string | null;
}

let server: {
  order: OrderFacts;
  /** The attempt on record, if there is one. */
  payment: { id: string; status: string; failure?: { code: string; message: string | null } | null } | null;
  requests: string[];
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const data = (payload: unknown, meta?: unknown) =>
  json(200, { success: true, message: 'ok', data: payload, ...(meta ? { meta } : {}) });

const orderRow = () => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  channel: server.order.channel ?? 'B2C',
  status: server.order.status,
  paymentStatus: server.order.paymentStatus,
  totals: { grandTotal: 123400 },
  payment: { method: server.order.method },
  cancelledAt: server.order.cancelledAt ?? null,
  cancellationReason: server.order.cancellationReason ?? null,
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
  reference: 'REF-9',
  failure: server.payment!.failure ?? null,
  attempt: 1,
});

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path.split('?')[0]}`);

  if (method === 'GET' && path === '/customer/orders/o1') {
    return data({ order: orderRow(), canCancel: false, canConfirmDelivery: false });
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
  if (method === 'GET' && path.startsWith('/customer/payments?')) {
    return data(server.payment ? [paymentRow()] : []);
  }
  if (method === 'GET' && path === '/customer/payments/pay1') return data({ payment: paymentRow() });
  if (method === 'GET' && path.startsWith('/customer/orders?')) {
    return data([orderRow()], { pagination: { page: 1, total: 1, hasNextPage: false } });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const posts = () => server.requests.filter((request) => !request.startsWith('GET '));
const paymentRequests = () => server.requests.filter((request) => request.includes('/customer/payments'));

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const open = async (order: OrderFacts, payment: (typeof server)['payment'] = null) => {
  server.order = order;
  server.payment = payment;
  view = await render(
    <QueryClientProvider client={client}>
      <PaymentScreen />
    </QueryClientProvider>,
  );
  // The header names the order once it has been read.
  await waitFor(() => expect(screen.getByText(/^Order ORD-1 · /)).toBeTruthy());
};

/** What only an ACTIVE payment state says. None of it belongs on a cancelled order. */
const activePaymentWording = [
  'Amount due on delivery',
  'Due on delivery',
  'Order confirmed',
  'Payment received',
  'Amount paid',
  'Paid',
  /is confirmed/,
  /You pay in cash when it is delivered/,
  /Please keep the amount ready/,
];
const showsNoActivePaymentState = () => {
  for (const wording of activePaymentWording) expect(screen.queryAllByText(wording)).toHaveLength(0);
  expect(screen.queryByTestId('cod-notice')).toBeNull();
  expect(screen.queryByTestId('cod-amount')).toBeNull();
  expect(screen.queryByTestId('pay-continue')).toBeNull();
  expect(screen.queryByTestId('check-payment')).toBeNull();
  expect(screen.queryByTestId('try-again')).toBeNull();
};
const showsCancelled = () => {
  expect(screen.getByTestId('nothing-to-pay')).toBeTruthy();
  expect(screen.getByText('This order was cancelled')).toBeTruthy();
  expect(screen.getByText(/Order ORD-1 was cancelled.*so there is nothing to pay\./)).toBeTruthy();
};

beforeEach(() => {
  mockReplace.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { order: { status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null }, payment: null, requests: [] };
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

describe('a cancelled order — asked about first, as on the website', () => {
  it('cash on delivery, never collected: no "Amount due on delivery" — it was cancelled', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'PENDING', method: 'COD', cancelledAt: '2026-10-12T09:30:00.000Z' });

    showsCancelled();
    showsNoActivePaymentState();
    expect(screen.getByText(/was cancelled on 12 Oct 2026, so there is nothing to pay\./)).toBeTruthy();
  });

  it('paid for online, then cancelled: not "Payment received", not "is confirmed" — it was cancelled', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'VERIFIED', method: 'UPI' });

    showsCancelled();
    showsNoActivePaymentState();
  });

  it('cash on delivery, collected, then cancelled: not "Paid" with an "Amount paid" — it was cancelled', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'VERIFIED', method: 'COD' });

    showsCancelled();
    showsNoActivePaymentState();
  });

  it('never paid for: cancelled, with the server’s reason when it recorded one', async () => {
    await open({
      status: 'CANCELLED',
      paymentStatus: 'PENDING',
      method: null,
      cancellationReason: 'Changed my mind',
    });

    showsCancelled();
    showsNoActivePaymentState();
    expect(screen.getByText('Reason: Changed my mind')).toBeTruthy();
  });

  it('with no reason and no date recorded, none is made up', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'PENDING', method: null });

    expect(screen.getByText('Order ORD-1 was cancelled, so there is nothing to pay.')).toBeTruthy();
    expect(screen.queryByText(/^Reason:/)).toBeNull();
  });

  it('refunded after cancellation: still the cancelled order — what became of the money is on the order', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'REFUNDED', method: 'UPI' });

    showsCancelled();
    showsNoActivePaymentState();
    expect(screen.getByTestId('view-order')).toBeTruthy();
  });

  it.each([
    ['unpaid', { status: 'CANCELLED', paymentStatus: 'PENDING', method: null }],
    ['cash on delivery', { status: 'CANCELLED', paymentStatus: 'PENDING', method: 'COD' }],
    ['paid', { status: 'CANCELLED', paymentStatus: 'VERIFIED', method: 'UPI' }],
  ])('opening it (%s) asks for the order and NOTHING about payments, and starts none', async (_name, order) => {
    await open(order as OrderFacts);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(server.requests).toEqual(['GET /customer/orders/o1']);
    expect(paymentRequests()).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('"View your order" goes to the order, as before', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'VERIFIED', method: 'UPI' });

    await fireEvent.press(screen.getByTestId('view-order'));

    expect(mockReplace).toHaveBeenCalledWith('/order/o1');
  });

  it('a cancelled WHOLESALE order goes to the wholesale order', async () => {
    await open({ status: 'CANCELLED', paymentStatus: 'PENDING', method: null, channel: 'B2B' });

    showsCancelled();
    await fireEvent.press(screen.getByTestId('view-order'));

    expect(mockReplace).toHaveBeenCalledWith('/b2b/order/o1');
  });
});

/* ========================================================================== */

describe('an order that is NOT cancelled — unchanged', () => {
  it('cash on delivery, not yet collected: confirmed, with the amount due on delivery', async () => {
    await open({ status: 'CONFIRMED', paymentStatus: 'PENDING', method: 'COD' });

    expect(screen.getByTestId('cod-notice')).toBeTruthy();
    expect(screen.getByText('Order confirmed')).toBeTruthy();
    expect(screen.getByText('Amount due on delivery')).toBeTruthy();
    expect(screen.getByTestId('cod-amount')).toBeTruthy();
    expect(screen.getByTestId('cod-badge').props.children ?? true).toBeTruthy();
    expect(screen.getAllByText('Due on delivery').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
    // Nothing on this screen can mark it paid, and nothing about a gateway is asked.
    expect(paymentRequests()).toEqual([]);
  });

  it('cash on delivery, collected: payment received, with the amount paid', async () => {
    await open({ status: 'DELIVERED', paymentStatus: 'VERIFIED', method: 'COD' });

    expect(screen.getByText('Payment received')).toBeTruthy();
    expect(screen.getByText('Amount paid')).toBeTruthy();
    expect(screen.queryByText('Amount due on delivery')).toBeNull();
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
  });

  it('paid for online: payment received, the order confirmed', async () => {
    await open({ status: 'CONFIRMED', paymentStatus: 'VERIFIED', method: 'UPI' });

    expect(screen.getByText('Payment received')).toBeTruthy();
    expect(screen.getByText(/Order ORD-1 is confirmed/)).toBeTruthy();
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();

    await fireEvent.press(screen.getByTestId('view-order'));
    expect(mockReplace).toHaveBeenCalledWith('/order/o1');
  });

  it('waiting to be paid, nothing started: the ways to pay are offered', async () => {
    await open({ status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null });

    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    expect(screen.getByTestId('pay-continue')).toBeTruthy();
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
    // Offered, not started.
    expect(posts()).toEqual([]);
  });

  it('a payment in flight: it is resumed, with "Check status" and "Cancel"', async () => {
    await open({ status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null }, { id: 'pay1', status: 'PENDING' });

    await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());
    expect(screen.getByTestId('cancel-payment')).toBeTruthy();
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
    expect(posts()).toEqual([]);
  });

  it('a payment that failed: said, with the server’s reason, and it may be tried again', async () => {
    await open({ status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null }, { id: 'pay1', status: 'PENDING' });
    await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());

    server.payment = { id: 'pay1', status: 'FAILED', failure: { code: 'DECLINED', message: 'The bank declined it.' } };
    await fireEvent.press(screen.getByTestId('check-payment'));

    await waitFor(() => expect(screen.getByTestId('payment-outcome')).toBeTruthy());
    expect(screen.getByText('Payment failed')).toBeTruthy();
    expect(screen.getByText('The bank declined it.')).toBeTruthy();
    expect(screen.getByTestId('try-again')).toBeTruthy();
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
  });

  it('a payment that was refunded: said so (there is no "partly refunded" payment state on this screen)', async () => {
    await open({ status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null }, { id: 'pay1', status: 'PENDING' });
    await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());

    server.payment = { id: 'pay1', status: 'REFUNDED' };
    await fireEvent.press(screen.getByTestId('check-payment'));

    await waitFor(() => expect(screen.getByText('This payment was refunded')).toBeTruthy());
    expect(screen.getByText('The amount has been returned to you.')).toBeTruthy();
    expect(screen.queryByTestId('nothing-to-pay')).toBeNull();
  });

  it('past paying and not cancelled: "not waiting for payment", not "cancelled"', async () => {
    await open({ status: 'SHIPPED', paymentStatus: 'PENDING', method: null });

    expect(screen.getByTestId('nothing-to-pay')).toBeTruthy();
    expect(screen.getByText('This order is not waiting for payment')).toBeTruthy();
    expect(screen.queryByText('This order was cancelled')).toBeNull();
  });
});

/* ========================================================================== */

describe('the server’s word is what is shown', () => {
  it('an order cancelled WHILE its payment was on screen becomes the cancelled order', async () => {
    await open({ status: 'PAYMENT_PENDING', paymentStatus: 'PENDING', method: null }, { id: 'pay1', status: 'PENDING' });
    await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());

    // Elsewhere the order is cancelled, and its open attempt with it.
    server.order = { status: 'CANCELLED', paymentStatus: 'PENDING', method: null, cancellationReason: 'Out of stock' };
    server.payment = { id: 'pay1', status: 'CANCELLED' };
    await fireEvent.press(screen.getByTestId('check-payment'));

    // The attempt settling makes the app read the order again; the order says cancelled.
    await waitFor(() => expect(screen.getByText('This order was cancelled')).toBeTruthy());
    expect(screen.getByText('Reason: Out of stock')).toBeTruthy();
    // Not "Payment cancelled — your order is still waiting", and no way to try again.
    expect(screen.queryByText('Payment cancelled')).toBeNull();
    expect(screen.queryByTestId('try-again')).toBeNull();
    expect(posts()).toEqual([]);
  });

  it('an order that is merely REPORTED differently is shown differently — nothing is remembered', async () => {
    // The same order number, as the server describes it on two occasions.
    await open({ status: 'CONFIRMED', paymentStatus: 'PENDING', method: 'COD' });
    expect(screen.getByText('Amount due on delivery')).toBeTruthy();

    await view!.unmount();
    view = null;
    client.clear();

    await open({ status: 'CANCELLED', paymentStatus: 'PENDING', method: 'COD' });
    showsCancelled();
    showsNoActivePaymentState();
  });
});
