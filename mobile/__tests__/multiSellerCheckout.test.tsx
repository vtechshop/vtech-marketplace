import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  A MULTI-SELLER CHECKOUT — one order per seller, one payment
 * ==========================================================================
 *
 * Where the platform allows it (the summary's `multiSellerCheckout`), a cart
 * spanning several sellers is placed as one order per seller under a checkout,
 * and paid ONCE. The app must say so before placing, show each seller's order
 * with the server's own totals, ask for the split (`splitBySeller`), open the
 * checkout's payment once placed, and from any one of those orders lead back
 * to the checkout and to that same payment. As on the website.
 *
 * The screens, their hooks, the API client and the query cache are the app's
 * own; the server is a stand-in answering as `orders.controller.js` and
 * `checkouts.controller.js` do.
 */
const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
  Redirect: () => null,
}));
jest.mock('expo-linking', () => ({ openURL: jest.fn(async () => undefined) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));

/* eslint-disable import/first */
import CheckoutScreen from '../app/checkout';
import CheckoutDetailScreen from '../app/checkouts/[id]';
import OrderScreen from '../app/order/[id]';
import PaymentScreen from '../app/checkout/payment';
/* eslint-enable import/first */

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const data = (payload: unknown) => json(200, { success: true, message: 'ok', data: payload });

const ADDRESS = {
  id: 'a1',
  recipientName: 'Asha',
  recipientPhone: '9000000000',
  line1: '1 Main Road',
  city: 'Chennai',
  state: 'Tamil Nadu',
  pincode: '600001',
  isDefault: true,
};

const totals = (subtotal: number, deliveryTotal: number) => ({
  subtotal,
  taxTotal: 0,
  deliveryTotal,
  discountTotal: 0,
  grandTotal: subtotal + deliveryTotal,
});

const LINES = [
  { productId: 'p1', name: 'Cordless drill', sellerGroup: 1, price: 10000 },
  { productId: 'p3', name: 'Safety helmet', sellerGroup: 2, price: 5000 },
];

const summary = () => ({
  lines: LINES.map((line) => ({
    productId: line.productId,
    name: line.name,
    sku: null,
    image: null,
    quantity: 1,
    unitPrice: line.price,
    lineSubtotal: line.price,
    taxRateBasisPoints: 0,
    taxAmount: 0,
    lineTotal: line.price,
    sellerGroup: line.sellerGroup,
  })),
  // Seller 2's order carries its own delivery charge; the whole is their sum.
  totals: totals(15000, 4000),
  sellerCount: 2,
  addresses: [ADDRESS],
  blockedReason: null,
  canPlaceOrder: true,
  multiSellerCheckout: true,
  sellerGroups: [
    { sellerGroup: 1, itemCount: 1, totals: totals(10000, 0) },
    { sellerGroup: 2, itemCount: 1, totals: totals(5000, 4000) },
  ],
});

const CHECKOUT_REF = (sellerIndex: number) => ({ id: 'k1', number: 'CHK-0001', sellerIndex, sellerCount: 2 });

const childOrder = (sellerIndex: number) => ({
  id: `o${sellerIndex}`,
  orderNumber: `ORD-000${sellerIndex}`,
  status: 'PENDING',
  paymentStatus: 'PENDING',
  channel: 'B2C',
  placedAt: '2026-12-29T10:00:00.000Z',
  payment: { method: null },
  totals: sellerIndex === 1 ? totals(10000, 0) : totals(5000, 4000),
  items: [
    {
      id: `i${sellerIndex}`,
      productId: LINES[sellerIndex - 1].productId,
      name: LINES[sellerIndex - 1].name,
      sku: null,
      image: null,
      unit: null,
      quantity: 1,
      unitPrice: LINES[sellerIndex - 1].price,
      lineTotal: LINES[sellerIndex - 1].price,
    },
  ],
  shippingAddress: ADDRESS,
  timeline: [],
  checkout: CHECKOUT_REF(sellerIndex),
});

const checkoutView = () => ({
  checkout: {
    id: 'k1',
    checkoutNumber: 'CHK-0001',
    orderIds: ['o1', 'o2'],
    sellerCount: 2,
    totals: totals(15000, 4000),
    currency: 'INR',
    placedAt: '2026-12-29T10:00:00.000Z',
    channel: 'B2C',
    amountDue: 19000,
    awaitingOrderIds: ['o1', 'o2'],
    paymentMethod: null,
  },
  orders: [childOrder(1), childOrder(2)],
  paymentRecovery: null,
  payment: null,
});

let requests: { method: string; path: string; body: unknown }[];

const answer = async (url: unknown, init?: { method?: string; body?: string }) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const path = full.split('?')[0];
  const method = init?.method ?? 'GET';
  requests.push({ method, path: full, body: init?.body ? JSON.parse(init.body) : undefined });

  if (method === 'GET' && path === '/customer/orders/checkout-summary') return data(summary());
  if (method === 'GET' && path === '/customer/addresses') return data({ addresses: [ADDRESS], maxAllowed: 10 });
  if (method === 'GET' && path === '/customer/cart') return data({ cart: { id: 'c1', lines: [] } });
  if (method === 'POST' && path === '/customer/orders') {
    const view = checkoutView();
    return json(201, { success: true, message: 'Orders placed', data: { order: null, checkout: view.checkout, orders: view.orders } });
  }
  if (method === 'GET' && path === '/customer/checkouts/k1') return data(checkoutView());
  if (method === 'GET' && path === '/customer/checkouts/k1/payments') return data({ payments: [] });
  if (method === 'GET' && path === '/customer/checkouts/k1/payment-options') {
    return data({ checkoutId: 'k1', amount: 19000, currency: 'INR', methods: [{ method: 'UPI', available: true, reason: null }] });
  }
  if (method === 'POST' && path === '/customer/checkouts/k1/payments') {
    return data({
      payment: {
        paymentId: 'pay1',
        provider: 'mock',
        status: 'PENDING',
        amount: 19000,
        currency: 'INR',
        redirectUrl: null,
        expiresAt: null,
        reused: false,
      },
    });
  }
  if (method === 'GET' && path === '/customer/orders/o2') {
    return data({ order: childOrder(2), canCancel: true, canConfirmDelivery: false, paymentRecovery: null });
  }
  if (method === 'GET' && path === '/customer/orders/o2/invoices') return data({ invoices: [] });
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const open = async (node: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
};
const isDisabled = (node: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  Boolean(node.props.accessibilityState?.disabled);

beforeEach(() => {
  mockReplace.mockClear();
  mockPush.mockClear();
  mockParams = {};
  requests = [];
  setAccessToken('access-123');
  setSessionLostHandler(null);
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

describe('checkout: a cart from two sellers, where the platform allows it', () => {
  it('asks the server for the split view of the cart', async () => {
    await open(<CheckoutScreen />);
    await screen.findByTestId('checkout-split-notice');
    expect(requests.some((r) => r.path === '/customer/orders/checkout-summary?splitBySeller=true')).toBe(true);
  });

  it('says it becomes one order per seller, paid once — no refusal', async () => {
    await open(<CheckoutScreen />);

    const notice = await screen.findByTestId('checkout-split-notice');
    expect(notice).toHaveTextContent(/Your items will be placed as 2 orders, one for each seller/);
    expect(notice).toHaveTextContent(/You pay for all of them together, in one payment/);
    expect(screen.queryByTestId('checkout-multi-seller')).toBeNull();
    expect(screen.getByText(/you pay for all of them in one payment on the next/)).toBeTruthy();
  });

  it('shows each seller\'s order with the server\'s own totals, numbered, never named', async () => {
    await open(<CheckoutScreen />);
    await screen.findByTestId('checkout-split-notice');

    expect(screen.getByTestId('checkout-seller-group-1')).toHaveTextContent(/Order 1 · Seller 1 · 1 item/);
    expect(screen.getByTestId('checkout-seller-group-2')).toHaveTextContent(/Order 2 · Seller 2 · 1 item/);
    expect(screen.getByTestId('checkout-seller-totals-1')).toHaveTextContent(/Delivery\s*Free/);
    expect(screen.getByTestId('checkout-seller-totals-1')).toHaveTextContent(/Order 1 total\s*₹100(\.00)?/);
    expect(screen.getByTestId('checkout-seller-totals-2')).toHaveTextContent(/Delivery\s*₹40(\.00)?/);
    expect(screen.getByTestId('checkout-seller-totals-2')).toHaveTextContent(/Order 2 total\s*₹90(\.00)?/);
  });

  it('"Place order" asks for the split once and opens the checkout\'s ONE payment', async () => {
    await open(<CheckoutScreen />);
    await screen.findByTestId('checkout-split-notice');
    await waitFor(() => expect(isDisabled(screen.getByTestId('place-order'))).toBe(false));

    await fireEvent.press(screen.getByTestId('place-order'));

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/checkout/payment', params: { checkoutId: 'k1' } }),
    );
    const placements = requests.filter((r) => r.method === 'POST' && r.path === '/customer/orders');
    expect(placements).toHaveLength(1);
    expect(placements[0].body).toEqual(expect.objectContaining({ splitBySeller: true }));
  });
});

describe('the checkout\'s own screen', () => {
  it('lists each seller\'s order and offers the one payment for what is due', async () => {
    mockParams = { id: 'k1' };
    await open(<CheckoutDetailScreen />);

    expect(await screen.findByTestId('checkout-detail')).toHaveTextContent(/CHK-0001/);
    expect(screen.getByTestId('checkout-order-1')).toHaveTextContent(/ORD-0001/);
    expect(screen.getByTestId('checkout-order-2')).toHaveTextContent(/ORD-0002/);
    expect(screen.getByTestId('checkout-awaiting-payment')).toHaveTextContent(/₹190(\.00)? is still to pay, for 2 orders/);

    await fireEvent.press(screen.getByTestId('checkout-pay-now'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/checkout/payment', params: { checkoutId: 'k1' } });

    await fireEvent.press(screen.getByTestId('checkout-order-2'));
    expect(mockPush).toHaveBeenCalledWith('/order/o2');
  });
});

describe('one order of the checkout', () => {
  it('says which it is, links the checkout, and "Pay now" opens the checkout\'s payment', async () => {
    mockParams = { id: 'o2' };
    await open(<OrderScreen />);

    expect(await screen.findByTestId('order-checkout-link')).toHaveTextContent(
      /Order 2 of 2 from checkout CHK-0001/,
    );
    await fireEvent.press(screen.getByTestId('order-open-checkout'));
    expect(mockPush).toHaveBeenCalledWith('/checkouts/k1');

    await fireEvent.press(screen.getByTestId('pay-now'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/checkout/payment', params: { checkoutId: 'k1' } });
  });
});

describe('paying for the checkout', () => {
  it('shows the combined amount due and opens ONE attempt for the checkout, not per order', async () => {
    mockParams = { checkoutId: 'k1' };
    await open(<PaymentScreen />);

    expect(await screen.findByTestId('payment-amount')).toHaveTextContent(/₹190(\.00)?/);
    await fireEvent.press(screen.getByTestId('method-UPI'));
    await fireEvent.press(screen.getByTestId('pay-continue'));

    await waitFor(() =>
      expect(requests.filter((r) => r.method === 'POST' && r.path === '/customer/checkouts/k1/payments')).toHaveLength(1),
    );
    const attempt = requests.find((r) => r.method === 'POST' && r.path === '/customer/checkouts/k1/payments');
    expect(attempt?.body).toEqual(expect.objectContaining({ method: 'UPI', idempotencyKey: expect.any(String) }));
    // Never an attempt per order.
    expect(requests.some((r) => r.method === 'POST' && r.path === '/customer/payments')).toBe(false);
  });
});
