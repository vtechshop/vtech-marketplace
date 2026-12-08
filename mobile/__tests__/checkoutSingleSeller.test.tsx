import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  ONE RETAIL ORDER, ONE SELLER — checkout, as on the website
 * ==========================================================================
 *
 * The server refuses to place a cart spanning several sellers (409,
 * MULTI_SELLER_CART) before any order or stock hold exists, and the checkout
 * summary says so up front (`blockedReason`, `sellerGroup`). This screen must
 * explain it in the website's words, group the items by seller, send the
 * customer to the cart, and never offer "Place order" for such a cart.
 *
 * The screen, its hooks, the API client and the query cache are the app's
 * own; the server is a stand-in answering as `orders.controller.js` does.
 */
const mockReplace = jest.fn();
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));

/* eslint-disable import/first */
import CheckoutScreen from '../app/checkout';
/* eslint-enable import/first */

type Line = { productId: string; name: string; sellerGroup: number };

let server: {
  lines: Line[];
  /** What POST /customer/orders answers. */
  place: { status: number; body: unknown };
  /** When set, the checkout summary itself fails. */
  summaryError: { status: number; message: string } | null;
  requests: string[];
};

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

const summary = () => {
  const sellerCount = new Set(server.lines.map((line) => line.sellerGroup)).size;
  const blockedReason = sellerCount > 1 ? 'MULTI_SELLER_CART' : null;
  return {
    lines: server.lines.map((line) => ({
      productId: line.productId,
      name: line.name,
      sku: null,
      image: null,
      quantity: 1,
      unitPrice: 10000,
      lineSubtotal: 10000,
      taxRateBasisPoints: 0,
      taxAmount: 0,
      lineTotal: 10000,
      sellerGroup: line.sellerGroup,
    })),
    totals: { subtotal: 10000 * server.lines.length, taxTotal: 0, deliveryTotal: 0, discountTotal: 0, grandTotal: 10000 * server.lines.length },
    sellerCount,
    addresses: [ADDRESS],
    blockedReason,
    canPlaceOrder: blockedReason === null,
  };
};

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path}`);

  if (method === 'GET' && path === '/customer/orders/checkout-summary') {
    if (server.summaryError) {
      return json(server.summaryError.status, { success: false, message: server.summaryError.message });
    }
    return data(summary());
  }
  if (method === 'GET' && path === '/customer/addresses') return data({ addresses: [ADDRESS], maxAllowed: 10 });
  if (method === 'GET' && path === '/customer/cart') return data({ cart: { id: 'c1', lines: [] } });
  if (method === 'POST' && path === '/customer/orders') return json(server.place.status, server.place.body);
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const MIXED_REFUSAL = {
  success: false,
  code: 'CONFLICT',
  message:
    'Your cart has items from 2 sellers. For now, each order can contain items from one seller only. '
    + 'Remove the items from all but one seller, place that order, then add the others back and place a second order.',
  errors: [{ field: 'cart', message: 'MULTI_SELLER_CART' }],
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const open = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <CheckoutScreen />
    </QueryClientProvider>,
  );
};
const placeButton = () => screen.getByTestId('place-order');
const isDisabled = (node: { props: { accessibilityState?: { disabled?: boolean } } }) =>
  Boolean(node.props.accessibilityState?.disabled);
const placements = () => server.requests.filter((request) => request === 'POST /customer/orders');

beforeEach(() => {
  mockReplace.mockClear();
  mockPush.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = {
    lines: [
      { productId: 'p1', name: 'Cordless drill', sellerGroup: 1 },
      { productId: 'p2', name: 'Work gloves', sellerGroup: 1 },
      { productId: 'p3', name: 'Safety helmet', sellerGroup: 2 },
    ],
    place: { status: 201, body: { success: true, message: 'Order placed', data: { order: { id: 'o1' } } } },
    summaryError: null,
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

describe('a cart with items from more than one seller', () => {
  it('explains the rule in the website\'s words and says what to do next', async () => {
    await open();

    const notice = await screen.findByTestId('checkout-multi-seller');
    expect(notice).toHaveTextContent('Your cart has items from 2 sellers', { exact: false });
    expect(notice).toHaveTextContent('each order can contain items from one seller only', { exact: false });
    expect(notice).toHaveTextContent('remove the items from all but one seller', { exact: false });
    expect(screen.getByTestId('checkout-count')).toHaveTextContent('3 items from 2 sellers');
  });

  it('groups the items by seller, numbered, without naming any seller', async () => {
    await open();
    await screen.findByTestId('checkout-multi-seller');

    const first = screen.getByTestId('checkout-seller-group-1');
    const second = screen.getByTestId('checkout-seller-group-2');
    expect(first).toHaveTextContent('Seller 1 · 2 items', { exact: false });
    expect(first).toHaveTextContent('Cordless drill', { exact: false });
    expect(first).toHaveTextContent('Work gloves', { exact: false });
    expect(second).toHaveTextContent('Seller 2 · 1 item', { exact: false });
    expect(second).toHaveTextContent('Safety helmet', { exact: false });
  });

  it('does not offer "Place order": the button is disabled and a press sends nothing', async () => {
    await open();
    await screen.findByTestId('checkout-multi-seller');

    expect(isDisabled(placeButton())).toBe(true);
    await fireEvent.press(placeButton());
    expect(placements()).toEqual([]);
    expect(screen.getByText(/Change your cart to continue/)).toBeTruthy();
  });

  it('"Go to cart" opens the cart', async () => {
    await open();
    await fireEvent.press(await screen.findByTestId('checkout-multi-seller-cart'));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/cart');
  });
});

describe('the cart changed elsewhere after the screen loaded', () => {
  it('a refusal on placement reads the summary again and switches to the explanation', async () => {
    // Loaded as one seller's cart…
    server.lines = [{ productId: 'p1', name: 'Cordless drill', sellerGroup: 1 }];
    await open();
    await waitFor(() => expect(isDisabled(placeButton())).toBe(false));
    expect(screen.queryByTestId('checkout-multi-seller')).toBeNull();

    // …then another seller's item was added in another tab.
    server.lines = [...server.lines, { productId: 'p3', name: 'Safety helmet', sellerGroup: 2 }];
    server.place = { status: 409, body: MIXED_REFUSAL };

    await fireEvent.press(placeButton());

    expect(placements()).toHaveLength(1);
    await screen.findByTestId('checkout-multi-seller');
    expect(isDisabled(placeButton())).toBe(true);
    // Explained once, by the notice — not repeated as an error.
    expect(screen.queryByTestId('checkout-place-error')).toBeNull();
    expect(mockReplace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: '/checkout/payment' }));
  });
});

describe('a cart from one seller checks out as before', () => {
  it('no notice, no groups, and "Place order" goes straight to payment', async () => {
    server.lines = [
      { productId: 'p1', name: 'Cordless drill', sellerGroup: 1 },
      { productId: 'p2', name: 'Work gloves', sellerGroup: 1 },
    ];
    await open();
    await waitFor(() => expect(isDisabled(placeButton())).toBe(false));

    expect(screen.queryByTestId('checkout-multi-seller')).toBeNull();
    expect(screen.queryByTestId('checkout-seller-group-1')).toBeNull();
    expect(screen.getByTestId('checkout-count')).toHaveTextContent('2 items');
    expect(screen.getByText(/you pay on the next one/)).toBeTruthy();

    await fireEvent.press(placeButton());

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith({ pathname: '/checkout/payment', params: { orderId: 'o1' } }),
    );
    expect(placements()).toHaveLength(1);
  });

  it('another refusal is still shown in the server\'s words', async () => {
    server.lines = [{ productId: 'p1', name: 'Cordless drill', sellerGroup: 1 }];
    server.place = {
      status: 400,
      body: { success: false, code: 'VALIDATION_ERROR', message: 'Cordless drill does not have enough stock.', errors: [{ field: 'quantity', message: 'Only 0 left' }] },
    };
    await open();
    await waitFor(() => expect(isDisabled(placeButton())).toBe(false));

    await fireEvent.press(placeButton());

    const refusal = await screen.findByTestId('checkout-place-error');
    expect(refusal).toHaveTextContent('Cordless drill does not have enough stock.', { exact: false });
    expect(screen.getByTestId('checkout-review-cart')).toBeTruthy();
    expect(screen.queryByTestId('checkout-multi-seller')).toBeNull();
  });
});

describe('loading', () => {
  it('a summary that fails to load is shown as an error, not as a checkout', async () => {
    server.summaryError = { status: 500, message: 'Something went wrong' };
    await open();

    expect(await screen.findByTestId('checkout-error')).toBeTruthy();
    expect(screen.queryByTestId('place-order')).toBeNull();
    expect(screen.queryByTestId('checkout-multi-seller')).toBeNull();
  });
});
