import React from 'react';
import { AppState, NativeModules, Platform, type AppStateStatus } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  RAZORPAY CHECKOUT ON THE PHONE  (M1–M3, and the retry rules of Task 2A)
 * ==========================================================================
 *
 * WHAT IS REAL HERE. The payment screen, its hooks, the checkout controller, the
 * API client and the query cache are the app's own. The SERVER is a stand-in
 * that keeps an order's attempts and answers each route, so "paid" is only ever
 * something it said. The NATIVE SDK is a mock: nothing here opens a real
 * Checkout, reaches Razorpay or says anything about a real device.
 */
// The first test of this file also pays for loading the whole payment screen.
jest.setTimeout(30_000);

const mockOpen = jest.fn();
const mockReplace = jest.fn();

jest.mock('react-native-razorpay', () => ({
  __esModule: true,
  default: { open: (...args: unknown[]) => mockOpen(...args) },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
  useLocalSearchParams: () => ({ orderId: 'o1', id: 'o1' }),
  usePathname: () => '/checkout/payment',
  useGlobalSearchParams: () => ({ orderId: 'o1' }),
  useSegments: () => ['checkout', 'payment'],
  Stack: { Screen: () => null },
  Redirect: () => null,
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));

/* eslint-disable import/first */
import PaymentScreen from '../app/checkout/payment';
import OrderScreen from '../app/order/[id]';
import { UNRESOLVED_PAYMENT_MESSAGE } from '../src/components/customer/RazorpayPaymentPanel';
import {
  CHECKOUT_TIMINGS,
  getCheckoutState,
  isUsableCheckout,
  markAttemptFresh,
  openCheckout,
  reserveCheckout,
  resetCheckoutForTests,
  toNativeOptions,
} from '../src/features/payments/razorpayCheckout';
import {
  heldAttempt,
  isPaymentBeingVerified,
  isRecoveryHeld,
  needsRecoveryCheck,
} from '../src/features/payments/razorpayRetry';
import type { PaymentDTO, PaymentRecovery } from '../src/api/types';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

const CHECKOUT = {
  keyId: 'rzp_test_public',
  orderId: 'order_ABC123',
  amount: 123400,
  currency: 'INR',
  name: 'Marketplace',
  description: 'Order ORD-1',
  prefill: { name: 'Test Buyer', email: 'buyer@example.test', contact: '9000000000' },
};

const PROOF = {
  razorpay_order_id: 'order_ABC123',
  razorpay_payment_id: 'pay_XYZ789',
  razorpay_signature: 'signature-from-razorpay',
};

/** The server's decision that every attempt on the order is conclusively over. */
const RETRY_CONFIRMED: PaymentRecovery = {
  retryEligible: true,
  retryBlockReason: null,
  requiresGatewayConfirmation: true,
};

/** The failures the server writes (`payment.service.js`). */
const FAILURES = {
  expiredAnswered: { code: 'EXPIRED', message: 'The payment attempt expired.' },
  expiredUnconfirmed: {
    code: 'EXPIRED',
    message: 'The payment attempt expired; the payment provider could not confirm it.',
  },
  providerUnavailable: {
    code: 'PROVIDER_UNAVAILABLE',
    message: 'The payment provider could not be reached.',
  },
  amountMismatch: { code: 'AMOUNT_MISMATCH', message: 'The amount paid does not match the order.' },
  cancelledByCustomer: { code: 'CANCELLED_BY_CUSTOMER', message: 'Cancelled by the customer.' },
  superseded: { code: 'SUPERSEDED', message: 'Superseded: an earlier attempt was captured' },
};

type Failure = { code: string; message: string | null } | null;

interface Server {
  orderStatus: string;
  paymentStatus: string;
  orderMethod: string | null;
  provider: string;
  payment: { id: string; status: string } | null;
  failure: Failure;
  history: Record<string, unknown>[];
  nextId: number;
  checkout: typeof CHECKOUT | null;
  onVerify: () => unknown;
  failStatusRead: boolean;
  failAttemptsRead: boolean;
  /** The server's decision, when a spec states it. Otherwise see `recoveryRow`. */
  recovery: PaymentRecovery | null;
  /** The server refuses the next payment, whatever it told the screen before. */
  refuseNextPayment: boolean;
  canCancel: boolean;
  refuseCancel: boolean;
  verifyBodies: Record<string, unknown>[];
  requests: string[];
}
let server: Server;

const json = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  json: async () => body,
});
const data = (payload: unknown, meta?: unknown) =>
  json(200, { success: true, message: 'ok', data: payload, ...(meta ? { meta } : {}) });

const orderRow = () => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  channel: 'B2C',
  status: server.orderStatus,
  paymentStatus: server.paymentStatus,
  placedAt: '2026-11-01T10:00:00.000Z',
  stockReserved: true,
  totals: {
    subtotal: 123400,
    taxTotal: 0,
    deliveryTotal: 0,
    discountTotal: 0,
    grandTotal: 123400,
  },
  payment: { method: server.orderMethod },
  items: [],
  timeline: [],
});

/**
 * What the real server would decide, unless a spec states it. A gateway attempt
 * is unresolved until a spec says the gateway has confirmed it is over.
 */
const recoveryRow = (): PaymentRecovery => {
  if (server.recovery) return server.recovery;
  if (!server.payment) {
    return { retryEligible: true, retryBlockReason: null, requiresGatewayConfirmation: false };
  }
  if (server.provider === 'razorpay') {
    return {
      retryEligible: false,
      retryBlockReason: 'PAYMENT_UNRESOLVED',
      requiresGatewayConfirmation: true,
    };
  }
  const live = ['INITIATED', 'PENDING'].includes(server.payment.status);
  return {
    retryEligible: !live,
    retryBlockReason: live ? 'ATTEMPT_IN_PROGRESS' : null,
    requiresGatewayConfirmation: false,
  };
};

const paymentRow = (): Record<string, unknown> => {
  const live = ['INITIATED', 'PENDING'].includes(server.payment!.status);
  return {
    id: server.payment!.id,
    orderId: 'o1',
    amount: 123400,
    currency: 'INR',
    provider: server.provider,
    method: 'UPI',
    status: server.payment!.status,
    redirectUrl: null,
    expiresAt: null,
    reference: server.payment!.status === 'PAID' ? 'pay_XYZ789' : null,
    failure: server.failure,
    attempt: 1,
    checkout: live && server.provider === 'razorpay' ? server.checkout : null,
  };
};

const closeAs = (status: string, failure: Failure) => {
  server.payment = { id: server.payment!.id, status };
  server.failure = failure;
};

/** Closed, and the server has confirmed with the gateway that nothing can settle. */
const closeConfirmed = (failure: Failure = FAILURES.expiredAnswered) => {
  closeAs('FAILED', failure);
  server.recovery = RETRY_CONFIRMED;
};

const markPaid = () => {
  server.payment = { id: server.payment!.id, status: 'PAID' };
  server.failure = null;
  server.paymentStatus = 'VERIFIED';
  server.orderStatus = 'CONFIRMED';
};

const verifiedPaid = () => {
  markPaid();
  return data({ verified: true, reason: null, payment: paymentRow() });
};
const notVerified = (reason: string | null) =>
  data({ verified: false, reason, payment: paymentRow() });

const answer = async (url: unknown, init?: { method?: string; body?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path}`);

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
    return data({
      order: orderRow(),
      canCancel: server.canCancel,
      canConfirmDelivery: false,
      paymentRecovery: recoveryRow(),
    });
  }
  if (method === 'GET' && path === '/customer/orders/o1/invoices') return data({ invoices: [] });
  if (method === 'POST' && path === '/customer/orders/o1/cancel') {
    if (server.refuseCancel) {
      return json(409, {
        success: false,
        code: 'PAYMENT_UNRESOLVED',
        message: 'This order cannot be cancelled while its payment is being confirmed.',
      });
    }
    server.orderStatus = 'CANCELLED';
    return data({ order: orderRow() });
  }
  if (method === 'GET' && path.startsWith('/customer/orders?')) {
    return data([orderRow()], { pagination: { page: 1, limit: 20, total: 1, hasNextPage: false } });
  }
  if (method === 'GET' && path.startsWith('/customer/payments?')) {
    if (server.failAttemptsRead) return json(503, { success: false, message: 'Unavailable' });
    return data(server.payment ? [paymentRow(), ...server.history] : [...server.history]);
  }
  if (method === 'POST' && path === '/customer/payments') {
    // The server enforces its decision, whatever the screen believed.
    if (server.refuseNextPayment) {
      server.refuseNextPayment = false;
      server.payment ??= { id: 'pay1', status: 'FAILED' };
      server.nextId = Math.max(server.nextId, 2);
      server.recovery = {
        retryEligible: false,
        retryBlockReason: 'PAYMENT_UNRESOLVED',
        requiresGatewayConfirmation: true,
      };
      return json(409, {
        success: false,
        code: 'PAYMENT_RETRY_BLOCKED',
        message: UNRESOLVED_PAYMENT_MESSAGE,
      });
    }

    const reused = Boolean(server.payment && ['INITIATED', 'PENDING'].includes(server.payment.status));
    if (!reused) {
      if (server.payment) server.history.unshift(paymentRow());
      server.payment = { id: `pay${server.nextId}`, status: 'PENDING' };
      server.nextId += 1;
      server.failure = null;
      server.recovery = null;
    }
    return data({
      payment: {
        paymentId: server.payment!.id,
        provider: server.provider,
        status: 'PENDING',
        amount: 123400,
        currency: 'INR',
        redirectUrl: null,
        expiresAt: null,
        checkout: server.provider === 'razorpay' ? server.checkout : null,
        reused,
      },
    });
  }

  const route = path.match(/^\/customer\/payments\/(pay\d+)(?:\/(verify|cancel))?$/);
  if (route) {
    const [, id, action] = route;
    if (!action && method === 'GET') {
      if (server.failStatusRead) throw new TypeError('Network request failed');
      if (server.payment?.id === id) return data({ payment: paymentRow() });
      const past = server.history.find((row) => row.id === id);
      if (past) return data({ payment: past });
    }
    if (action === 'verify' && method === 'POST') {
      server.verifyBodies.push(JSON.parse(init!.body!));
      return server.onVerify();
    }
    if (action === 'cancel' && method === 'POST') {
      closeAs('CANCELLED', FAILURES.cancelledByCustomer);
      return data({ payment: paymentRow() });
    }
  }

  if (method === 'POST' && path === '/customer/orders/o1/cod') {
    server.orderMethod = 'COD';
    server.orderStatus = 'CONFIRMED';
    return data({ order: orderRow(), amountDue: 123400 });
  }
  if (method === 'GET' && path.startsWith('/customer/cart')) return data({ items: [] });
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const count = (line: string) => server.requests.filter((request) => request === line).length;
const VERIFY = 'POST /customer/payments/pay1/verify';
const CANCEL = 'POST /customer/payments/pay1/cancel';
const READ = 'GET /customer/payments/pay1';
const INITIATE = 'POST /customer/payments';
const COD = 'POST /customer/orders/o1/cod';

/* ------------------------------------------------------------------ the device */

let appStateHandlers: ((next: AppStateStatus) => void)[] = [];
const appGoes = async (next: AppStateStatus) => {
  await act(async () => {
    [...appStateHandlers].forEach((handler) => handler(next));
  });
};

const originalOS = Platform.OS;
const setPlatform = (os: string) =>
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });

const nativeSucceeds = async (fields: unknown = PROOF, call = -1) => {
  const [, onSuccess] = mockOpen.mock.calls.at(call)!;
  await act(async () => {
    onSuccess(fields);
  });
};
const nativeErrors = async (fields: unknown) => {
  const [, , onError] = mockOpen.mock.calls.at(-1)!;
  await act(async () => {
    onError(fields);
  });
};

/* ------------------------------------------------------------------ the screen */

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const mount = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <PaymentScreen />
    </QueryClientProvider>,
  );
  return view;
};

const choose = async (method: string) => {
  await waitFor(() => expect(screen.getByTestId(`method-${method}`)).toBeTruthy());
  await fireEvent.press(screen.getByTestId(`method-${method}`));
  await fireEvent.press(screen.getByTestId('pay-continue'));
};

/** A brand-new attempt: the buyer chose a method and the server created it. */
const startFreshAttempt = async () => {
  await mount();
  await choose('UPI');
  await waitFor(() => expect(screen.getByTestId('razorpay-pay')).toBeTruthy());
};

/** An attempt found on the server: a relaunch, or another device. */
const mountResumed = async (status = 'PENDING', failure: Failure = null) => {
  server.payment = { id: 'pay1', status };
  server.failure = failure;
  server.nextId = 2;
  await mount();
};

const tapPay = async () => {
  const before = mockOpen.mock.calls.length;
  await fireEvent.press(screen.getByTestId('razorpay-pay'));
  await waitFor(() => expect(mockOpen.mock.calls.length).toBe(before + 1));
};

/** Nothing on screen offers to take money again. */
const expectNoWayToPay = () => {
  expect(screen.queryByTestId('razorpay-pay')).toBeNull();
  expect(screen.queryByTestId('try-again')).toBeNull();
  expect(screen.queryByTestId('pay-continue')).toBeNull();
  expect(screen.queryByTestId('method-UPI')).toBeNull();
  expect(screen.queryByTestId('method-COD')).toBeNull();
  expect(screen.queryByTestId('cancel-payment')).toBeNull();
};

/** Words that are not true while the result is unknown. */
const expectNoFalseAssurance = () => {
  expect(screen.queryByText(/nothing has been (charged|taken)/i)).toBeNull();
  expect(screen.queryByText(/refund/i)).toBeNull();
  expect(screen.queryByText('Payment failed')).toBeNull();
  expect(screen.queryByText('Payment cancelled')).toBeNull();
  expect(screen.queryByText('Payment received')).toBeNull();
};

const defaults = { ...CHECKOUT_TIMINGS };

beforeEach(() => {
  mockOpen.mockReset();
  mockOpen.mockImplementation(() => new Promise(() => {}));
  mockReplace.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  resetCheckoutForTests();
  setPlatform('ios');

  NativeModules.RNRazorpayCheckout = { open: jest.fn() };

  appStateHandlers = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    handler: (next: AppStateStatus) => void,
  ) => {
    appStateHandlers.push(handler);
    return {
      remove: () => {
        appStateHandlers = appStateHandlers.filter((entry) => entry !== handler);
      },
    };
  }) as never);

  Object.assign(CHECKOUT_TIMINGS, {
    // Wide enough that a loaded test run cannot beat the simulated Activity switch.
    launchMs: 250,
    returnGraceMs: 30,
    verifyRetryDelaysMs: [5, 5],
    pollWindowMs: 120_000,
  });

  server = {
    orderStatus: 'PAYMENT_PENDING',
    paymentStatus: 'PROCESSING',
    orderMethod: null,
    provider: 'razorpay',
    payment: null,
    failure: null,
    history: [],
    nextId: 1,
    checkout: CHECKOUT,
    onVerify: verifiedPaid,
    failStatusRead: false,
    failAttemptsRead: false,
    recovery: null,
    refuseNextPayment: false,
    canCancel: false,
    refuseCancel: false,
    verifyBodies: [],
    requests: [],
  };
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 30_000 },
      mutations: { gcTime: Infinity },
    },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.cancelQueries();
  client.clear();
  resetCheckoutForTests();
  Object.assign(CHECKOUT_TIMINGS, defaults);
  setAccessToken(null);
  setPlatform(originalOS);
  delete NativeModules.RNRazorpayCheckout;
  jest.restoreAllMocks();
});

/* ========================================================================== */

describe('the server’s checkout payload reaches native Checkout', () => {
  it('opens with exactly what the server sent, with the amount in paise', async () => {
    await startFreshAttempt();
    await tapPay();

    const [options] = mockOpen.mock.calls[0];
    expect(options).toEqual({
      key: 'rzp_test_public',
      order_id: 'order_ABC123',
      amount: '123400',
      currency: 'INR',
      name: 'Marketplace',
      description: 'Order ORD-1',
      prefill: { name: 'Test Buyer', email: 'buyer@example.test', contact: '9000000000' },
    });
  });

  it('never opens without a tap — not on load, not on a poll, not on resume', async () => {
    await startFreshAttempt();
    await appGoes('background');
    await appGoes('active');
    await waitFor(() => expect(count(READ)).toBeGreaterThanOrEqual(2));
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('reads the attempt first: one paid in the meantime is not opened', async () => {
    await startFreshAttempt();
    markPaid();
    await fireEvent.press(screen.getByTestId('razorpay-pay'));

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('will not open when the server cannot be asked', async () => {
    await startFreshAttempt();
    server.failStatusRead = true;
    await fireEvent.press(screen.getByTestId('razorpay-pay'));

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-read_failed')).toBeTruthy());
    expect(mockOpen).not.toHaveBeenCalled();
  });
});

/* ========================================================================== */

describe('a missing or incomplete payload', () => {
  it.each([
    ['null', null],
    ['no key', { ...CHECKOUT, keyId: '' }],
    ['a key that is not Razorpay’s', { ...CHECKOUT, keyId: 'secret' }],
    ['no order', { ...CHECKOUT, orderId: '' }],
    ['an invented order id', { ...CHECKOUT, orderId: 'pay1' }],
    ['a zero amount', { ...CHECKOUT, amount: 0 }],
    ['a fractional amount', { ...CHECKOUT, amount: 12.5 }],
    ['an amount as text', { ...CHECKOUT, amount: '123400' }],
    ['no currency', { ...CHECKOUT, currency: '' }],
  ])('refuses %s', (_label, checkout) => {
    markAttemptFresh('pay1');
    expect(isUsableCheckout(checkout as never)).toBe(false);
    expect(
      openCheckout({ paymentId: 'pay1', checkout: checkout as never, onServerAnswer: jest.fn() }),
    ).toBe('invalid');
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('shows no Pay button, and still lets the buyer check the status', async () => {
    server.checkout = null;
    await mount();
    await choose('UPI');

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-invalid')).toBeTruthy());
    expect(screen.queryByTestId('razorpay-pay')).toBeNull();
    expect(screen.getByTestId('check-payment')).toBeTruthy();
  });

  it('sends only the prefill keys it knows, and drops empty ones', () => {
    const options = toNativeOptions({
      ...CHECKOUT,
      prefill: { name: 'A', email: '', contact: undefined, extra: 'x' } as never,
    });
    expect(options.prefill).toEqual({ name: 'A' });
  });

  it('a build without the native module says so; there is no fallback', async () => {
    delete NativeModules.RNRazorpayCheckout;
    await startFreshAttempt();
    await fireEvent.press(screen.getByTestId('razorpay-pay'));

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-unavailable')).toBeTruthy());
    expect(mockOpen).not.toHaveBeenCalled();
  });
});

/* ========================================================================== */

describe('one Checkout at a time', () => {
  it('a second tap in the same instant is refused, before any render', () => {
    markAttemptFresh('pay1');
    markAttemptFresh('pay2');
    expect(reserveCheckout('pay1')).toBe(true);
    expect(reserveCheckout('pay1')).toBe(false);
    expect(reserveCheckout('pay2')).toBe(false);
  });

  it('an attempt that was not just created cannot be opened, even directly', () => {
    expect(reserveCheckout('pay1')).toBe(false);
    expect(openCheckout({ paymentId: 'pay1', checkout: CHECKOUT, onServerAnswer: jest.fn() })).toBe(
      'refused',
    );
    expect(mockOpen).not.toHaveBeenCalled();
  });

  it('once shown, the Pay button is gone and Checkout is not opened again', async () => {
    await startFreshAttempt();
    await tapPay();

    expect(screen.queryByTestId('razorpay-pay')).toBeNull();
    expect(openCheckout({ paymentId: 'pay1', checkout: CHECKOUT, onServerAnswer: jest.fn() })).toBe(
      'busy',
    );
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });

  it('another attempt cannot open while one is showing', async () => {
    await startFreshAttempt();
    await tapPay();

    markAttemptFresh('pay2');
    expect(openCheckout({ paymentId: 'pay2', checkout: CHECKOUT, onServerAnswer: jest.fn() })).toBe(
      'busy',
    );
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });

  it('leaving and re-entering the screen finds the same Checkout, not a new one', async () => {
    await startFreshAttempt();
    await tapPay();
    await view!.unmount();

    await mount();
    await waitFor(() => expect(screen.getByTestId('razorpay-stage-open')).toBeTruthy());
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(count(INITIATE)).toBe(1);
  });

  it('a callback that arrives after the screen has gone is still verified', async () => {
    await startFreshAttempt();
    await tapPay();
    await view!.unmount();
    view = null;

    await nativeSucceeds();
    await waitFor(() => expect(count(VERIFY)).toBe(1));
    await waitFor(() => expect(getCheckoutState('pay1').hold).toBe(false));
    expect(
      client.getQueryData<{ payment: { status: string } }>(['payment', 'pay1'])?.payment.status,
    ).toBe('PAID');
  });
});

/* ========================================================================== */

describe('native success, then the server confirms', () => {
  it('sends exactly the three callback fields, and shows Paid only from the server', async () => {
    let release: (value: unknown) => void = () => {};
    server.onVerify = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds({ ...PROOF, amount: 1, status: 'captured', extra: 'ignored' });

    // The callback has arrived. The server has not answered, so it is not "paid".
    await waitFor(() => expect(screen.getByTestId('razorpay-stage-verifying')).toBeTruthy());
    expect(screen.queryByText('Payment received')).toBeNull();
    expectNoWayToPay();

    await act(async () => {
      release(verifiedPaid());
    });

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(server.verifyBodies).toEqual([{ providerPayload: PROOF }]);
    expect(count(INITIATE)).toBe(1);
  });
});

/* ========================================================================== */

describe('verification that does not confirm', () => {
  it('becomes paid when the server says so, and only then', async () => {
    server.onVerify = () => notVerified('PAYMENT_NOT_CAPTURED');
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-unconfirmed')).toBeTruthy());

    // The gateway's webhook settles it on the server.
    markPaid();
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
  });

  it('polls for a bounded window, then stops and waits to be asked', async () => {
    server.onVerify = () => notVerified('PAYMENT_NOT_CAPTURED');
    CHECKOUT_TIMINGS.pollWindowMs = 25;
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-poll-stopped')).toBeTruthy());

    const query = client.getQueryCache().find({ queryKey: ['payment', 'pay1'] })!;
    const observer = query.observers[0];
    const interval = observer.options.refetchInterval as (q: typeof query) => number | false;
    expect(interval(query)).toBe(false);

    // Asking again opens the window again.
    CHECKOUT_TIMINGS.pollWindowMs = 10_000;
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => {
      const next = query.observers[0].options.refetchInterval as (q: typeof query) => number | false;
      expect(next(query)).toBe(3000);
    });
  });

  it('a callback naming another order is never sent as this payment’s proof', async () => {
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds({ ...PROOF, razorpay_order_id: 'order_SOMEONE_ELSE' });

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-mismatch')).toBeTruthy());
    expect(count(VERIFY)).toBe(0);
    expect(server.payment!.status).toBe('PENDING');
    expectNoWayToPay();
  });

  it('a callback with no signature is not sent', async () => {
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds({ razorpay_order_id: 'order_ABC123', razorpay_payment_id: 'pay_XYZ789' });

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-unconfirmed')).toBeTruthy());
    expect(count(VERIFY)).toBe(0);
    expectNoWayToPay();
  });

  it('an amount or currency mismatch is not resent, and blocks paying again', async () => {
    server.onVerify = () =>
      json(400, {
        success: false,
        message: 'The amount paid does not match this order. Nothing has been confirmed.',
      });
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-refused')).toBeTruthy());
    expect(count(VERIFY)).toBe(1);
    expect(screen.queryByText('Payment received')).toBeNull();
    expectNoWayToPay();
    expectNoFalseAssurance();
  });
});

/* ========================================================================== */

describe('a native call that never answers', () => {
  it('Android, no Activity: the screen is released, and it stays unresolved', async () => {
    setPlatform('android');
    await startFreshAttempt();
    await tapPay();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-no_result')).toBeTruthy());
    expect(server.payment!.status).toBe('PENDING');
    expectNoWayToPay();
  });

  it('Android: Checkout left and no result came — recovered from the server', async () => {
    setPlatform('android');
    await startFreshAttempt();
    await tapPay();
    await appGoes('background');

    markPaid();
    await appGoes('active');

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBe(0);
  });

  it('Android: no result and still pending is unknown, never failed', async () => {
    setPlatform('android');
    await startFreshAttempt();
    await tapPay();
    await appGoes('background');
    await appGoes('active');

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-no_result')).toBeTruthy());
    expectNoFalseAssurance();
    expect(server.payment!.status).toBe('PENDING');
  });

  it('a slow launch is not mistaken for a failed one once Checkout has covered the app', async () => {
    setPlatform('android');
    await startFreshAttempt();
    await tapPay();
    await appGoes('background');
    await waitFor(() => expect(screen.getByTestId('razorpay-stage-open')).toBeTruthy());

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, CHECKOUT_TIMINGS.launchMs + 40));
    });
    expect(screen.getByTestId('razorpay-stage-open')).toBeTruthy();
  });

  it('a native call that rejected showed nothing, so it may be tried again', async () => {
    mockOpen.mockImplementationOnce(() => Promise.reject(new TypeError('module missing')));
    await startFreshAttempt();
    await tapPay();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-not_opened')).toBeTruthy());
    await tapPay();
    expect(mockOpen).toHaveBeenCalledTimes(2);
    expect(count(INITIATE)).toBe(1);
  });

  it('a native call that threw showed nothing, so it may be tried again', async () => {
    mockOpen.mockImplementationOnce(() => {
      throw new Error('native failure');
    });
    await startFreshAttempt();
    await fireEvent.press(screen.getByTestId('razorpay-pay'));

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-not_opened')).toBeTruthy());
    expect(screen.getByTestId('razorpay-pay')).toBeTruthy();
  });

  it('the guard has a ceiling, whatever the platform', async () => {
    CHECKOUT_TIMINGS.ceilingMs = 25;
    await startFreshAttempt();
    await tapPay();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-no_result')).toBeTruthy());
    expect(server.payment!.status).toBe('PENDING');
    expectNoWayToPay();
  });

  it('the buyer can let go of a window that never appeared', async () => {
    await startFreshAttempt();
    await tapPay();

    await fireEvent.press(screen.getByTestId('razorpay-release'));
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-no_result')).toBeTruthy());
    expectNoWayToPay();
    expect(screen.getByTestId('check-payment')).toBeTruthy();
  });

  it('a success that arrives after the wait ended is still verified', async () => {
    await startFreshAttempt();
    await tapPay();
    await fireEvent.press(screen.getByTestId('razorpay-release'));
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-no_result')).toBeTruthy());

    await nativeSucceeds();

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBe(1);
  });
});

/* ========================================================================== */

describe('coming back to the app', () => {
  it('reads the attempt again, and shows what the server now says', async () => {
    await startFreshAttempt();
    const before = count(READ);
    markPaid();

    await appGoes('background');
    await appGoes('active');

    await waitFor(() => expect(count(READ)).toBeGreaterThan(before));
    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
  });

  it('never opens a new attempt', async () => {
    await startFreshAttempt();
    await appGoes('background');
    await appGoes('active');
    await waitFor(() => expect(count(READ)).toBeGreaterThanOrEqual(2));

    expect(count(INITIATE)).toBe(1);
  });

  it('a relaunched app finds the open attempt and does not offer to pay it again', async () => {
    await mountResumed();

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expectNoWayToPay();
    expect(count(INITIATE)).toBe(0);
  });
});

/* ========================================================================== */

describe('duplicate callbacks', () => {
  it('the same callback twice is verified once', async () => {
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await nativeSucceeds();

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    await nativeSucceeds();
    expect(count(VERIFY)).toBe(1);
  });

  it('while the first is still being verified, the second adds nothing', async () => {
    let release: (value: unknown) => void = () => {};
    server.onVerify = () =>
      new Promise((resolve) => {
        release = resolve;
      });

    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(count(VERIFY)).toBe(1));
    await nativeSucceeds();
    expect(count(VERIFY)).toBe(1);

    await act(async () => {
      release(verifiedPaid());
    });
    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBe(1);
  });

  it('a listener left by an earlier open does not verify twice', async () => {
    mockOpen.mockImplementationOnce(() => Promise.reject(new TypeError('module missing')));
    await startFreshAttempt();
    await tapPay();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-not_opened')).toBeTruthy());
    await tapPay();

    // The SDK fires EVERY listener it holds for one native event.
    const [first, second] = mockOpen.mock.calls;
    await act(async () => {
      first[1](PROOF);
      second[1](PROOF);
    });

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBe(1);
  });

  it('a rejected callback is not sent again when it is repeated', async () => {
    server.onVerify = () => notVerified('SIGNATURE_MISMATCH');
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-rejected')).toBeTruthy());

    await nativeSucceeds();
    expect(count(VERIFY)).toBe(1);
  });
});

/* ========================================================================== */

describe('a held callback through an outage', () => {
  it('retries a bounded number of times, and never calls it failed', async () => {
    server.onVerify = () => json(503, { success: false, message: 'Unavailable' });
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-offline')).toBeTruthy());
    expect(count(VERIFY)).toBe(3);
    expectNoWayToPay();
    expectNoFalseAssurance();
  });

  it('a dropped connection: the held callback is resent on resume, and settles', async () => {
    server.onVerify = () => {
      throw new TypeError('Network request failed');
    };
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-offline')).toBeTruthy());

    server.onVerify = verifiedPaid;
    await appGoes('background');
    await appGoes('active');

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBe(4);
    expect(server.verifyBodies.at(-1)).toEqual({ providerPayload: PROOF });
  });

  it('“Check payment status” also resends the held callback', async () => {
    server.onVerify = () => json(502, { success: false, message: 'Bad gateway' });
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-offline')).toBeTruthy());

    server.onVerify = verifiedPaid;
    await fireEvent.press(screen.getByTestId('check-payment'));

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
  });

  it('an attempt closed while the callback was held is offered as a late capture', async () => {
    server.onVerify = () => json(503, { success: false, message: 'Unavailable' });
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-offline')).toBeTruthy());
    const sent = count(VERIFY);

    // The expiry sweep closes it. The server would apply a verified late capture.
    closeAs('FAILED', FAILURES.expiredUnconfirmed);
    server.onVerify = verifiedPaid;
    await fireEvent.press(screen.getByTestId('check-payment'));

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBeGreaterThan(sent);
    expect(count(INITIATE)).toBe(1);
  });

  it('“Try again” waits until a held callback has been answered', async () => {
    server.onVerify = () => json(503, { success: false, message: 'Unavailable' });
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-offline')).toBeTruthy());

    closeConfirmed();
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByTestId('razorpay-hold')).toBeTruthy());
    expect(screen.queryByTestId('try-again')).toBeNull();

    // The server looks at the proof and says no: the buyer may start again.
    server.onVerify = () => notVerified(null);
    await appGoes('background');
    await appGoes('active');
    await waitFor(() => expect(screen.getByTestId('try-again')).toBeTruthy());
    expect(count(INITIATE)).toBe(1);
  });
});

/* ========================================================================== *
 * Task 2A — retry and cancellation safety
 * ========================================================================== */

const attemptRow = (
  id: string,
  status: string,
  failure: Failure = null,
  provider = 'razorpay',
): PaymentDTO =>
  ({
    id,
    orderId: 'o1',
    amount: 123400,
    currency: 'INR',
    provider,
    method: 'UPI',
    status,
    redirectUrl: null,
    expiresAt: null,
    reference: null,
    failure,
    attempt: 1,
    checkout: null,
  }) as PaymentDTO;

describe('2B — the screen reads the server’s decision and works out nothing itself', () => {
  const blockedBy = (retryBlockReason: PaymentRecovery['retryBlockReason']): PaymentRecovery => ({
    retryEligible: false,
    retryBlockReason,
    requiresGatewayConfirmation: true,
  });

  it.each([
    'PAYMENT_CAPTURED',
    'PAYMENT_REFUNDED',
    'PAYMENT_UNRESOLVED',
    'GATEWAY_UNAVAILABLE',
    'RECONCILIATION_REQUIRED',
    'HISTORY_UNAVAILABLE',
  ] as const)('retryEligible false, %s: held', (reason) => {
    expect(isPaymentBeingVerified(blockedBy(reason))).toBe(true);
    expect(isRecoveryHeld(blockedBy(reason), [])).toBe(true);
  });

  it('retryEligible true lifts it, whatever the attempts look like to this app', () => {
    const list = [attemptRow('pay1', 'CANCELLED', FAILURES.cancelledByCustomer)];
    expect(isRecoveryHeld(RETRY_CONFIRMED, list)).toBe(false);
  });

  it('no message or failure code changes the answer: only the server’s field does', () => {
    const wordedAsSafe = [attemptRow('pay1', 'FAILED', FAILURES.expiredAnswered)];
    expect(isRecoveryHeld(blockedBy('GATEWAY_UNAVAILABLE'), wordedAsSafe)).toBe(true);
    expect(isRecoveryHeld(RETRY_CONFIRMED, [attemptRow('pay1', 'FAILED', FAILURES.expiredUnconfirmed)])).toBe(
      false,
    );
  });

  it('with no decision to read, a gateway attempt is held: no answer is not a yes', () => {
    expect(isRecoveryHeld(null, [attemptRow('pay1', 'FAILED', FAILURES.expiredAnswered)])).toBe(true);
    expect(heldAttempt([attemptRow('pay1', 'FAILED')])?.id).toBe('pay1');
  });

  it('a non-gateway order is not held, and is not asked about', () => {
    const mock: PaymentRecovery = {
      retryEligible: false,
      retryBlockReason: 'ATTEMPT_IN_PROGRESS',
      requiresGatewayConfirmation: false,
    };
    const list = [attemptRow('m1', 'PENDING', null, 'mock')];
    expect(isRecoveryHeld(mock, list)).toBe(false);
    expect(needsRecoveryCheck(mock, list)).toBe(false);
    expect(isRecoveryHeld(null, [])).toBe(false);
  });

  it('an order that simply is not payable is not described as being verified', () => {
    expect(isPaymentBeingVerified(blockedBy('ORDER_NOT_PAYABLE'))).toBe(false);
  });

  it('retryEligible false on screen: no chooser, no retry, no cash on delivery', async () => {
    server.recovery = blockedBy('GATEWAY_UNAVAILABLE');
    await mountResumed('FAILED', FAILURES.expiredAnswered);

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expectNoWayToPay();
    expectNoFalseAssurance();
    expect(count(INITIATE)).toBe(0);
  });

  it('retryEligible true on screen: a new payment can be chosen', async () => {
    server.recovery = RETRY_CONFIRMED;
    await mountResumed('CANCELLED', FAILURES.cancelledByCustomer);

    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    await choose('UPI');
    await waitFor(() => expect(screen.getByTestId('razorpay-pay')).toBeTruthy());
    expect(count(INITIATE)).toBe(1);
  });

  it('asks the server again before starting: a decision that changed stops it', async () => {
    server.recovery = RETRY_CONFIRMED;
    await mountResumed('FAILED', FAILURES.expiredAnswered);
    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-UPI'));

    server.recovery = blockedBy('PAYMENT_CAPTURED');
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expect(count(INITIATE)).toBe(0);
  });

  it('a stale screen cannot get past the server: its 409 is shown as unresolved', async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-UPI'));

    server.refuseNextPayment = true;
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expect(count(INITIATE)).toBe(1);
    expect(mockOpen).not.toHaveBeenCalled();
    expectNoWayToPay();
    expectNoFalseAssurance();
  });

  it('a cash-on-delivery choice on a held order is stopped before it is sent', async () => {
    server.recovery = RETRY_CONFIRMED;
    await mountResumed('FAILED', FAILURES.expiredAnswered);
    await waitFor(() => expect(screen.getByTestId('method-COD')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-COD'));

    server.recovery = blockedBy('PAYMENT_UNRESOLVED');
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expect(count(COD)).toBe(0);
  });
});

describe('2B — the order screen while a payment is unresolved', () => {
  const mountOrder = async () => {
    view = await render(
      <QueryClientProvider client={client}>
        <OrderScreen />
      </QueryClientProvider>,
    );
  };

  it('offers no cancel and no Pay now, and says the payment is being verified', async () => {
    server.payment = { id: 'pay1', status: 'PENDING' };
    server.nextId = 2;
    await mountOrder();

    await waitFor(() => expect(screen.getByTestId('order-payment-verifying')).toBeTruthy());
    expect(screen.getByText(UNRESOLVED_PAYMENT_MESSAGE)).toBeTruthy();
    expect(screen.getByTestId('check-payment-status')).toBeTruthy();
    expect(screen.queryByTestId('pay-now')).toBeNull();
    expect(screen.queryByTestId('cancel-order')).toBeNull();
    expect(screen.queryByText(/nothing has been charged/i)).toBeNull();
    expect(screen.queryByText(/refunded in full/i)).toBeNull();
  });

  it('a cancel the server refuses says why, and the order is unchanged', async () => {
    // A stale screen: it still offers Cancel, and the server now refuses it.
    server.canCancel = true;
    server.refuseCancel = true;
    server.recovery = { retryEligible: true, retryBlockReason: null, requiresGatewayConfirmation: false };
    await mountOrder();
    await waitFor(() => expect(screen.getByTestId('cancel-order')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('cancel-order'));
    await waitFor(() => expect(screen.getAllByText('Cancel order').length).toBeGreaterThan(1));
    const confirm = screen.getAllByText('Cancel order').at(-1)!;
    await fireEvent.press(confirm);

    await waitFor(() => expect(screen.getByTestId('order-action-error')).toBeTruthy());
    expect(screen.getByText(/cannot be cancelled while its payment is being confirmed/)).toBeTruthy();
    expect(server.orderStatus).toBe('PAYMENT_PENDING');
  });

  it('a mock-provider order keeps its existing wording and Pay now', async () => {
    server.provider = 'mock';
    server.checkout = null;
    server.paymentStatus = 'FAILED';
    server.payment = { id: 'pay1', status: 'FAILED' };
    server.failure = { code: 'DECLINED', message: 'Declined.' };
    server.nextId = 2;
    await mountOrder();

    await waitFor(() => expect(screen.getByTestId('order-payment-failed')).toBeTruthy());
    expect(screen.getByText(/matched to the order automatically, or refunded in full/)).toBeTruthy();
    expect(screen.getByTestId('pay-now')).toBeTruthy();
    expect(screen.queryByTestId('order-payment-verifying')).toBeNull();
  });

  it('a gateway order confirmed failed offers Pay now, and promises no refund', async () => {
    server.paymentStatus = 'FAILED';
    server.payment = { id: 'pay1', status: 'FAILED' };
    server.failure = FAILURES.expiredAnswered;
    server.recovery = RETRY_CONFIRMED;
    server.nextId = 2;
    await mountOrder();

    await waitFor(() => expect(screen.getByTestId('order-payment-failed')).toBeTruthy());
    expect(screen.getByText('You can try again from the payment page.')).toBeTruthy();
    expect(screen.getByTestId('pay-now')).toBeTruthy();
    expect(screen.queryByText(/refunded in full/i)).toBeNull();
  });
});

describe('2A-1 — PENDING after a dismissal', () => {
  it('Android code 0: nothing is sent, and no way to pay is offered', async () => {
    setPlatform('android');
    await startFreshAttempt();
    await tapPay();
    await appGoes('background');
    await nativeErrors({ code: 0, description: 'Payment cancelled by user' });

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-dismissed')).toBeTruthy());
    expect(screen.getByText(UNRESOLVED_PAYMENT_MESSAGE)).toBeTruthy();
    expect(count(VERIFY)).toBe(0);
    expect(count(CANCEL)).toBe(0);
    expect(count(INITIATE)).toBe(1);
    expect(server.payment!.status).toBe('PENDING');
    expectNoWayToPay();
    expectNoFalseAssurance();
  });

  it('stays that way after the status is checked and the app comes back', async () => {
    await startFreshAttempt();
    await tapPay();
    await nativeErrors({ code: 2, description: 'closed' });
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-dismissed')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByTestId('payment-checked-at')).toBeTruthy());
    await appGoes('background');
    await appGoes('active');

    expectNoWayToPay();
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(count(INITIATE)).toBe(1);
  });

  it('any other Android error is treated the same', async () => {
    setPlatform('android');
    await startFreshAttempt();
    await tapPay();
    await appGoes('background');
    await nativeErrors({ code: 2, description: 'Network error' });

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-checkout_error')).toBeTruthy());
    expectNoWayToPay();
    expectNoFalseAssurance();
  });

  it('asks the server afterwards: a payment confirmed meanwhile shows as paid', async () => {
    await startFreshAttempt();
    await tapPay();
    markPaid();
    await nativeErrors({ code: 2, description: 'closed' });

    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
  });
});

describe('2A-2 — a status that is not an answer', () => {
  it.each(['UNKNOWN', 'AUTHORIZED', 'SOMETHING_NEW'])('%s: unresolved, no retry', async (status) => {
    await mountResumed(status);

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expect(screen.getByText(UNRESOLVED_PAYMENT_MESSAGE)).toBeTruthy();
    expectNoWayToPay();
    expectNoFalseAssurance();
    expect(count(INITIATE)).toBe(0);
  });

  it('an answer of UNKNOWN does not release a held callback', async () => {
    await startFreshAttempt();
    server.onVerify = () => {
      server.payment = { id: 'pay1', status: 'UNKNOWN' };
      return notVerified('PROVIDER_UNCONFIRMED');
    };
    await tapPay();
    await nativeSucceeds();

    await waitFor(() => expect(getCheckoutState('pay1').stage).toBe('awaiting'));
    expect(getCheckoutState('pay1').hold).toBe(true);
    expectNoWayToPay();
  });

  it('keeps polling within the window, unlike a settled status', async () => {
    await mountResumed('UNKNOWN');
    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());

    const query = client.getQueryCache().find({ queryKey: ['payment', 'pay1'] })!;
    const interval = query.observers[0].options.refetchInterval as (q: typeof query) => number | false;
    expect(interval(query)).toBe(3000);
  });
});

describe('2A-3 — the backend is unavailable', () => {
  it('the attempts cannot be read: nothing is offered, and nothing is promised', async () => {
    server.failAttemptsRead = true;
    server.payment = { id: 'pay1', status: 'PENDING' };
    await mount();

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expectNoWayToPay();
    expectNoFalseAssurance();
    expect(count(INITIATE)).toBe(0);
  });

  it('the status cannot be read: still unresolved, still no retry', async () => {
    await mountResumed();
    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());

    server.failStatusRead = true;
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByTestId('payment-checked-at')).toBeTruthy());

    expectNoWayToPay();
    expectNoFalseAssurance();
  });

  it('a gateway order does not start if its attempts cannot be read at that moment', async () => {
    server.recovery = RETRY_CONFIRMED;
    await mountResumed('FAILED', FAILURES.expiredAnswered);
    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-UPI'));

    server.failAttemptsRead = true;
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() =>
      expect(
        screen.queryByTestId('payment-start-blocked') ?? screen.queryByText(/couldn’t check/),
      ).toBeTruthy(),
    );
    expect(count(INITIATE)).toBe(0);
  });
});

describe('2A-4 / 9 — the server confirms every attempt is closed', () => {
  it.each([
    ['EXPIRED, the gateway answered', FAILURES.expiredAnswered],
    ['PROVIDER_UNAVAILABLE', FAILURES.providerUnavailable],
  ])('%s: a deliberate retry opens one new attempt', async (_label, failure) => {
    await startFreshAttempt();
    await tapPay();
    await nativeErrors({ code: 2, description: 'closed' });
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-dismissed')).toBeTruthy());
    expectNoWayToPay();

    // Only now does the server say it is over.
    closeConfirmed(failure);
    await fireEvent.press(screen.getByTestId('check-payment'));

    await waitFor(() => expect(screen.getByTestId('try-again')).toBeTruthy());
    expect(screen.getByText(/This attempt is closed/)).toBeTruthy();
    expect(screen.queryByText(/nothing has been charged/i)).toBeNull();
    expect(count(INITIATE)).toBe(1);

    await fireEvent.press(screen.getByTestId('try-again'));
    await choose('UPI');
    await waitFor(() => expect(screen.getByTestId('razorpay-pay')).toBeTruthy());
    expect(count(INITIATE)).toBe(2);

    await tapPay();
    expect(mockOpen).toHaveBeenCalledTimes(2);
  });

  it('re-entering with every attempt confirmed over offers the choice of how to pay', async () => {
    server.recovery = RETRY_CONFIRMED;
    await mountResumed('FAILED', FAILURES.expiredAnswered);

    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    expect(screen.getByTestId('method-COD')).toBeTruthy();
    expect(count(INITIATE)).toBe(0);
  });

  it('is not offered while the server says another attempt is unresolved', async () => {
    server.history = [attemptRow('pay9', 'FAILED', FAILURES.expiredUnconfirmed) as never];
    await mountResumed('FAILED', FAILURES.expiredAnswered);

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expectNoWayToPay();
    expect(screen.queryByText(/You can start a new payment/)).toBeNull();
  });
});

describe('2A — closed on the server, not answered by the gateway', () => {
  it.each([
    ['EXPIRED, could not confirm', 'FAILED', FAILURES.expiredUnconfirmed],
    ['AMOUNT_MISMATCH', 'FAILED', FAILURES.amountMismatch],
    ['CANCELLED_BY_CUSTOMER', 'CANCELLED', FAILURES.cancelledByCustomer],
  ])('%s: re-entering shows no method chooser and no retry', async (_label, status, failure) => {
    await mountResumed(status, failure);

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expectNoWayToPay();
    expectNoFalseAssurance();
    expect(count(INITIATE)).toBe(0);
    expect(count(COD)).toBe(0);
  });

  it('an attempt that appears elsewhere between choosing and Continue stops it', async () => {
    await mount();
    await waitFor(() => expect(screen.getByTestId('method-UPI')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('method-UPI'));

    // Another device opens one while this screen is showing the choice. The
    // server answers with THAT attempt ("reused"), so nothing new is opened and
    // this screen does not treat it as its own to pay.
    server.payment = { id: 'pay1', status: 'PENDING' };
    server.nextId = 2;
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expect(server.history).toHaveLength(0);
    expect(server.payment.id).toBe('pay1');
    expect(mockOpen).not.toHaveBeenCalled();
    expectNoWayToPay();
  });

  it('an attempt the server says it REUSED is not treated as brand new', async () => {
    const base = global.fetch as jest.Mock;
    base.mockImplementation(async (url: unknown, init?: { method?: string; body?: string }) => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
      if (init?.method === 'POST' && path === '/customer/payments') {
        server.requests.push(`POST ${path}`);
        server.payment = { id: 'pay1', status: 'PENDING' };
        return data({
          payment: {
            paymentId: 'pay1',
            provider: 'razorpay',
            status: 'PENDING',
            amount: 123400,
            currency: 'INR',
            redirectUrl: null,
            expiresAt: null,
            checkout: CHECKOUT,
            reused: true,
          },
        });
      }
      return answer(url, init);
    });

    await mount();
    await choose('UPI');

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expectNoWayToPay();
    expect(mockOpen).not.toHaveBeenCalled();
  });
});

describe('2A-5 — an invalid signature, then PENDING', () => {
  it('reads the status again, changes nothing, and keeps retry disabled', async () => {
    server.onVerify = () => notVerified('SIGNATURE_MISMATCH');
    await startFreshAttempt();
    await tapPay();
    const before = count(READ);
    await nativeSucceeds();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-rejected')).toBeTruthy());
    await waitFor(() => expect(count(READ)).toBeGreaterThan(before));
    expect(server.payment!.status).toBe('PENDING');
    expect(count(VERIFY)).toBe(1);
    expect(count(CANCEL)).toBe(0);
    expectNoWayToPay();
    expectNoFalseAssurance();
  });
});

describe('2A-6 — native success, then PENDING', () => {
  it('is not shown as paid, and offers no retry and no cancel', async () => {
    server.onVerify = () => notVerified('PAYMENT_NOT_CAPTURED');
    await startFreshAttempt();
    await tapPay();
    await nativeSucceeds();

    await waitFor(() => expect(screen.getByTestId('razorpay-notice-unconfirmed')).toBeTruthy());
    expect(screen.getByTestId('razorpay-stage-awaiting')).toBeTruthy();
    expectNoWayToPay();
    expectNoFalseAssurance();
  });
});

describe('2A-7 — leaving while the status is unresolved', () => {
  it('goes back to the order with no cancellation and nothing released', async () => {
    await startFreshAttempt();
    await tapPay();
    await nativeErrors({ code: 2, description: 'closed' });
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-dismissed')).toBeTruthy());
    const posts = server.requests.filter((request) => request.startsWith('POST ')).length;

    await fireEvent.press(screen.getByTestId('back-to-order'));
    expect(mockReplace).toHaveBeenCalledWith('/order/o1');
    await view!.unmount();
    view = null;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(server.requests.filter((request) => request.startsWith('POST ')).length).toBe(posts);
    expect(count(CANCEL)).toBe(0);
    expect(server.payment!.status).toBe('PENDING');
    expect(server.paymentStatus).toBe('PROCESSING');
  });

  it('coming back later still shows it as unresolved', async () => {
    await startFreshAttempt();
    await tapPay();
    await nativeErrors({ code: 2, description: 'closed' });
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-dismissed')).toBeTruthy());
    await view!.unmount();

    await mount();
    await waitFor(() => expect(screen.getByTestId('razorpay-notice-dismissed')).toBeTruthy());
    expectNoWayToPay();
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(count(INITIATE)).toBe(1);
  });

  it('there is no Cancel payment on any Razorpay attempt, even a brand-new one', async () => {
    await startFreshAttempt();
    expect(screen.queryByTestId('cancel-payment')).toBeNull();
    expect(screen.getByTestId('back-to-order')).toBeTruthy();
  });
});

describe('2A-8 — an unknown result never promises anything', () => {
  it.each([
    ['dismissed', async () => nativeErrors({ code: 2, description: 'closed' })],
    [
      'unconfirmed',
      async () => {
        server.onVerify = () => notVerified('PAYMENT_NOT_CAPTURED');
        await nativeSucceeds();
      },
    ],
    [
      'rejected',
      async () => {
        server.onVerify = () => notVerified('SIGNATURE_MISMATCH');
        await nativeSucceeds();
      },
    ],
    [
      'mismatch',
      async () => nativeSucceeds({ ...PROOF, razorpay_order_id: 'order_SOMEONE_ELSE' }),
    ],
    [
      'refused',
      async () => {
        server.onVerify = () => json(400, { success: false, message: 'Mismatch.' });
        await nativeSucceeds();
      },
    ],
    [
      'offline',
      async () => {
        server.onVerify = () => json(503, { success: false, message: 'Unavailable' });
        await nativeSucceeds();
      },
    ],
    ['no_result', async () => fireEvent.press(screen.getByTestId('razorpay-release'))],
  ])('%s', async (notice, happen) => {
    await startFreshAttempt();
    await tapPay();
    await happen();

    await waitFor(() => expect(screen.getByTestId(`razorpay-notice-${notice}`)).toBeTruthy());
    expect(screen.getByText(UNRESOLVED_PAYMENT_MESSAGE)).toBeTruthy();
    expectNoFalseAssurance();
    expectNoWayToPay();
  });
});

describe('2A-10 — cash on delivery and the mock provider are unchanged', () => {
  it('cash on delivery opens no gateway, no attempt and no native Checkout', async () => {
    await mount();
    await choose('COD');

    await waitFor(() => expect(screen.getByTestId('cod-notice')).toBeTruthy());
    expect(count(COD)).toBe(1);
    expect(count(INITIATE)).toBe(0);
    expect(mockOpen).not.toHaveBeenCalled();
    expect(screen.queryByTestId('razorpay-pay')).toBeNull();
  });

  it('cash on delivery is not offered beside an unresolved Razorpay attempt', async () => {
    await mountResumed('FAILED', FAILURES.expiredUnconfirmed);

    await waitFor(() => expect(screen.getByTestId('razorpay-unresolved')).toBeTruthy());
    expect(screen.queryByTestId('method-COD')).toBeNull();
    expect(count(COD)).toBe(0);
  });

  it('cash on delivery is offered again once the server confirms every attempt is over', async () => {
    server.recovery = RETRY_CONFIRMED;
    await mountResumed('FAILED', FAILURES.expiredAnswered);

    await choose('COD');
    await waitFor(() => expect(screen.getByTestId('cod-notice')).toBeTruthy());
    expect(count(COD)).toBe(1);
  });

  it('the mock provider keeps its own screen, and never touches the SDK', async () => {
    server.provider = 'mock';
    server.checkout = null;
    await mount();
    await choose('UPI');

    await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());
    expect(screen.getByText(/No hosted checkout is configured/)).toBeTruthy();
    expect(screen.queryByTestId('razorpay-pay')).toBeNull();
    expect(mockOpen).not.toHaveBeenCalled();

    markPaid();
    await fireEvent.press(screen.getByTestId('check-payment'));
    await waitFor(() => expect(screen.getByText('Payment received')).toBeTruthy());
    expect(count(VERIFY)).toBe(0);
  });

  it('the mock provider keeps Cancel, its own wording and Try again', async () => {
    server.provider = 'mock';
    server.checkout = null;
    await mount();
    await choose('UPI');
    await waitFor(() => expect(screen.getByTestId('cancel-payment')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('cancel-payment'));

    await waitFor(() => expect(screen.getByTestId('payment-outcome')).toBeTruthy());
    expect(count(CANCEL)).toBe(1);
    expect(
      screen.getByText('You cancelled this attempt. Your order is still waiting and nothing has been charged.'),
    ).toBeTruthy();
    expect(screen.getByTestId('try-again')).toBeTruthy();
  });

  it('the mock provider’s poll is not bounded by the Razorpay window', async () => {
    CHECKOUT_TIMINGS.pollWindowMs = 5;
    server.provider = 'mock';
    server.checkout = null;
    server.payment = { id: 'pay1', status: 'PENDING' };
    server.nextId = 2;
    await mount();
    await waitFor(() => expect(screen.getByTestId('check-payment')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 20));

    const query = client.getQueryCache().find({ queryKey: ['payment', 'pay1'] })!;
    const interval = query.observers[0].options.refetchInterval as (q: typeof query) => number | false;
    expect(interval(query)).toBe(3000);
  });
});
