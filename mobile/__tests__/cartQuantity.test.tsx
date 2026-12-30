import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';
import { readTypedQuantity } from '../src/components/customer/QuantityStepper';

/**
 * ==========================================================================
 *  THE CART'S QUANTITY CAN BE TYPED  (CUST-85)
 * ==========================================================================
 *
 * The website's cart has a number box (`pages/Cart.jsx`): type "20", leave the
 * box, and ONE request sets the line to twenty. The app had only − and +, one
 * unit and one request a tap — nineteen taps to get from one to twenty.
 *
 * Now the number between − and + is that box. What is the same as the website:
 * the request (PATCH the line with the quantity), when it is sent (on leaving
 * the box, not per keystroke), and that an empty box or an unchanged number
 * sends nothing. What is narrower, on purpose: a fraction, or a number outside
 * the line's minimum and the cart's maximum, is not sent at all — the website
 * hands those to the server and shows its refusal.
 *
 * Real screen, real hooks, real API client, real query cache. The SERVER is a
 * stand-in that keeps a cart, prices it, and refuses what the real one refuses.
 */
const mockPush = jest.fn();
const mockAuth = { isAuthenticated: true };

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
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

interface Server {
  quantity: number;
  minimum: number;
  unavailable: boolean;
  /** When set, the next change is refused with this — as a stock check would. */
  refuseWith: string | null;
  /** When set, a change does not answer until released. */
  hold: ((value: unknown) => void) | null;
  holding: boolean;
  requests: string[];
  bodies: unknown[];
}
let server: Server;

const UNIT_PRICE = 10000; // ₹100.00
const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const cart = () => ({
  cart: {
    id: 'cart-1',
    lines: [
      {
        id: 'line-1',
        productId: 'p1',
        quantity: server.quantity,
        minimumQuantity: server.minimum,
        status: server.unavailable ? 'UNAVAILABLE' : 'AVAILABLE',
        reason: server.unavailable ? 'No longer sold' : null,
        product: { id: 'p1', name: 'ProDrill', brand: 'ProLine', sku: null, slug: null, image: null, mrp: null, unit: null },
        unitPrice: UNIT_PRICE,
        lineTotal: UNIT_PRICE * server.quantity,
        availability: { inStock: true, availabilityBand: null },
      },
    ],
    summary: {
      itemCount: 1,
      totalQuantity: server.quantity,
      // The SERVER's sum. The app shows it; it never adds anything up.
      subtotal: UNIT_PRICE * server.quantity,
      unavailableCount: server.unavailable ? 1 : 0,
    },
    limits: { maxLines: 50, maxQuantityPerLine: 99 },
  },
});

const answer = async (url: unknown, init?: { method?: string; body?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const method = init?.method ?? 'GET';
  server.requests.push(`${method} ${path}`);

  if (method === 'GET' && path === '/customer/cart') {
    return json(200, { success: true, message: 'ok', data: cart() });
  }
  if (method === 'PATCH' && path === '/customer/cart/items/line-1') {
    const body = JSON.parse(init?.body ?? '{}') as { quantity?: unknown };
    server.bodies.push(body);
    if (server.holding) await new Promise((resolve) => (server.hold = resolve));

    // The real route's own checks (`cart.validation.js`): a whole number, 1 to 99.
    const quantity = Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return json(422, { success: false, message: 'Quantity must be a whole number', code: 'VALIDATION_ERROR' });
    }
    if (server.refuseWith) return json(409, { success: false, message: server.refuseWith, code: 'INSUFFICIENT_STOCK' });

    server.quantity = quantity;
    return json(200, { success: true, message: 'ok', data: cart() });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const patches = () => server.requests.filter((request) => request.startsWith('PATCH ')).length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const mount = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <CartScreen />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('cart-quantity-line-1-input')).toBeTruthy());
};

const box = () => screen.getByTestId('cart-quantity-line-1-input');

/** Tap the box, type, and leave it — the website's `onBlur`. */
const type = async (text: string) => {
  await fireEvent(box(), 'focus');
  await fireEvent.changeText(box(), text);
  await fireEvent(box(), 'blur');
};

beforeEach(() => {
  mockPush.mockClear();
  mockAuth.isAuthenticated = true;
  setAccessToken('access-123');
  setSessionLostHandler(null);

  server = {
    quantity: 1,
    minimum: 1,
    unavailable: false,
    refuseWith: null,
    hold: null,
    holding: false,
    requests: [],
    bodies: [],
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

describe('what a typed quantity comes to', () => {
  it('a whole number in range is that number', () => {
    expect(readTypedQuantity('20', 1, 1, 99)).toBe(20);
    expect(readTypedQuantity(' 7 ', 1, 1, 99)).toBe(7);
    expect(readTypedQuantity('99', 1, 1, 99)).toBe(99);
    expect(readTypedQuantity('5', 9, 5, 99)).toBe(5);
  });

  it('an empty box, or the number already there, is nothing to do — as on the website', () => {
    expect(readTypedQuantity('', 3, 1, 99)).toBe('same');
    expect(readTypedQuantity('   ', 3, 1, 99)).toBe('same');
    expect(readTypedQuantity('3', 3, 1, 99)).toBe('same');
    expect(readTypedQuantity('03', 3, 1, 99)).toBe('same');
  });

  it.each(['2.5', '2,5', '-3', '1e2', 'two', '3 4', '+4', '٣'])('"%s" is not a quantity', (text) => {
    expect(readTypedQuantity(text, 1, 1, 99)).toBe('invalid');
  });

  it('a number below the minimum or above the maximum is not one to send', () => {
    expect(readTypedQuantity('0', 3, 1, 99)).toBe('invalid');
    expect(readTypedQuantity('4', 6, 5, 99)).toBe('invalid');
    expect(readTypedQuantity('100', 3, 1, 99)).toBe('invalid');
    expect(readTypedQuantity('250', 3, 1, undefined)).toBe(250);
  });
});

/* ========================================================================== */

describe('− and + still work', () => {
  it('A — plus asks the server for one more', async () => {
    server.quantity = 3;
    await mount();

    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-plus'));

    await waitFor(() => expect(box().props.value).toBe('4'));
    expect(server.bodies).toEqual([{ quantity: 4 }]);
  });

  it('B — minus asks the server for one fewer', async () => {
    server.quantity = 3;
    await mount();

    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-minus'));

    await waitFor(() => expect(box().props.value).toBe('2'));
    expect(server.bodies).toEqual([{ quantity: 2 }]);
  });
});

describe('typing the quantity', () => {
  it('C / D — one to twenty is ONE request for twenty, not nineteen for one each', async () => {
    await mount();

    await type('20');

    await waitFor(() => expect(box().props.value).toBe('20'));
    expect(patches()).toBe(1);
    expect(server.requests).toContain('PATCH /customer/cart/items/line-1');
    expect(server.bodies).toEqual([{ quantity: 20 }]);
  });

  it('nothing is sent while typing — only on leaving the box', async () => {
    await mount();

    await fireEvent(box(), 'focus');
    await fireEvent.changeText(box(), '2');
    await fireEvent.changeText(box(), '20');
    await settle();
    expect(patches()).toBe(0);

    await fireEvent(box(), 'blur');
    await waitFor(() => expect(patches()).toBe(1));
    expect(server.bodies).toEqual([{ quantity: 20 }]);
  });

  it('"Done" on the keyboard sends it too — once, even though the box is then left', async () => {
    await mount();

    await fireEvent(box(), 'focus');
    await fireEvent.changeText(box(), '12');
    await fireEvent(box(), 'submitEditing');
    await fireEvent(box(), 'blur');

    await waitFor(() => expect(box().props.value).toBe('12'));
    expect(patches()).toBe(1);
  });

  it('K — the total shown is the server’s new total', async () => {
    await mount();
    expect(screen.getByTestId('cart-subtotal').props.children).toBe('₹100.00');

    await type('20');

    await waitFor(() => expect(screen.getByTestId('cart-subtotal').props.children).toBe('₹2,000.00'));
  });

  it('a smaller number can be typed as well', async () => {
    server.quantity = 30;
    await mount();

    await type('4');

    await waitFor(() => expect(box().props.value).toBe('4'));
    expect(server.bodies).toEqual([{ quantity: 4 }]);
  });
});

describe('what is not sent', () => {
  it('E — below the line’s minimum: nothing is sent, the quantity stays, and the range is said', async () => {
    server.quantity = 6;
    server.minimum = 5;
    await mount();

    await type('2');
    await settle();

    expect(patches()).toBe(0);
    expect(box().props.value).toBe('6');
    expect(screen.getByTestId('cart-quantity-line-1-hint').props.children).toBe(
      'Enter a whole number from 5 to 99.',
    );
  });

  it('F — above the cart’s maximum: the same', async () => {
    server.quantity = 3;
    await mount();

    await type('150');
    await settle();

    expect(patches()).toBe(0);
    expect(box().props.value).toBe('3');
    expect(screen.getByTestId('cart-quantity-line-1-hint').props.children).toBe(
      'Enter a whole number from 1 to 99.',
    );
  });

  it('G — an empty box sends nothing and goes back to the quantity, without a complaint', async () => {
    server.quantity = 3;
    await mount();

    await type('');
    await settle();

    expect(patches()).toBe(0);
    expect(box().props.value).toBe('3');
    expect(screen.queryByTestId('cart-quantity-line-1-hint')).toBeNull();
  });

  it('G — the same number sends nothing', async () => {
    server.quantity = 3;
    await mount();

    await type('3');
    await settle();

    expect(patches()).toBe(0);
  });

  it.each(['abc', '2.5', '-4', '1e2'])('G / H — "%s" is not sent, and the range is said', async (text) => {
    server.quantity = 3;
    await mount();

    await type(text);
    await settle();

    expect(patches()).toBe(0);
    expect(box().props.value).toBe('3');
    expect(screen.getByTestId('cart-quantity-line-1-hint')).toBeTruthy();
  });

  it('the complaint goes when the box is tapped again', async () => {
    server.quantity = 3;
    await mount();
    await type('150');
    expect(screen.getByTestId('cart-quantity-line-1-hint')).toBeTruthy();

    await fireEvent(box(), 'focus');
    expect(screen.queryByTestId('cart-quantity-line-1-hint')).toBeNull();
  });

  it('the keyboard offered is digits only', async () => {
    await mount();
    expect(box().props.keyboardType).toBe('number-pad');
  });
});

describe('what the server says', () => {
  it('I — a refusal is shown in the server’s words, and the quantity is still the server’s', async () => {
    server.quantity = 2;
    server.refuseWith = 'Only 5 left in stock.';
    await mount();

    await type('20');

    await waitFor(() => expect(screen.getByText('Only 5 left in stock.')).toBeTruthy());
    expect(patches()).toBe(1);
    // Not the twenty that was typed: the cart holds two.
    expect(box().props.value).toBe('2');
    expect(screen.getByTestId('cart-subtotal').props.children).toBe('₹200.00');
  });

  it('J — while a change is on its way, nothing else can be sent', async () => {
    server.holding = true;
    await mount();

    await type('20');
    await waitFor(() => expect(patches()).toBe(1));

    // The box cannot be typed in, and − and + are off. The request leaves
    // before the screen has drawn the change as on its way; asked once it has.
    await waitFor(() => expect(box().props.editable).toBe(false));
    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-plus'));
    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-minus'));
    await type('30');
    await settle();
    expect(patches()).toBe(1);

    server.holding = false;
    server.hold?.(null);
    await waitFor(() => expect(box().props.value).toBe('20'));
    expect(server.bodies).toEqual([{ quantity: 20 }]);
  });

  it('a line the server will not sell cannot be typed into', async () => {
    server.unavailable = true;
    await mount();

    expect(box().props.editable).toBe(false);
    await type('20');
    await settle();
    expect(patches()).toBe(0);
  });
});

/* ========================================================================== */

/**
 * "Proceed to checkout" sits outside the list, so tapping it does not take the
 * cursor out of the quantity box the way a click does on the website. A number
 * typed and not yet saved must reach the server BEFORE checkout is opened —
 * checkout prices, and orders, what the server holds.
 */
describe('a typed quantity and "Proceed to checkout"', () => {
  const checkout = () => screen.getByTestId('checkout-button');
  const openedCheckout = () => mockPush.mock.calls.filter(([to]) => to === '/checkout').length;

  it('with nothing being typed, checkout opens at once', async () => {
    await mount();
    await fireEvent.press(checkout());
    expect(openedCheckout()).toBe(1);
    expect(patches()).toBe(0);
  });

  it('tapped while a number is still in the box: checkout waits, the number is saved, THEN checkout opens', async () => {
    await mount();
    server.holding = true;
    await fireEvent(box(), 'focus');
    await fireEvent.changeText(box(), '20');

    await fireEvent.press(checkout());
    // Not yet: the server still holds 1.
    expect(openedCheckout()).toBe(0);

    // Leaving the box — which the tap asks the keyboard to do — sends the number.
    await fireEvent(box(), 'blur');
    await waitFor(() => expect(patches()).toBe(1));
    expect(server.bodies).toEqual([{ quantity: 20 }]);
    expect(openedCheckout()).toBe(0);

    server.holding = false;
    server.hold?.(null);
    await waitFor(() => expect(openedCheckout()).toBe(1));
    expect(server.quantity).toBe(20);
  });

  it('the number typed is the one already there: nothing to save, checkout opens', async () => {
    await mount();
    await fireEvent(box(), 'focus');
    await fireEvent.press(checkout());
    expect(openedCheckout()).toBe(0);
    await fireEvent(box(), 'blur');
    expect(openedCheckout()).toBe(1);
    expect(patches()).toBe(0);
  });

  it('a number that cannot be ordered keeps the cart open, with the reason', async () => {
    await mount();
    await fireEvent(box(), 'focus');
    await fireEvent.changeText(box(), '500');
    await fireEvent.press(checkout());
    await fireEvent(box(), 'blur');
    await settle();

    expect(openedCheckout()).toBe(0);
    expect(patches()).toBe(0);
    expect(screen.getByTestId('cart-quantity-line-1-hint')).toBeTruthy();

    // And it is not remembered: a later, ordinary change does not open checkout.
    await type('3');
    await waitFor(() => expect(server.quantity).toBe(3));
    await settle();
    expect(openedCheckout()).toBe(0);
  });

  it('a number the server refuses keeps the cart open too', async () => {
    await mount();
    server.refuseWith = 'Only 5 left in stock';
    await fireEvent(box(), 'focus');
    await fireEvent.changeText(box(), '20');
    await fireEvent.press(checkout());
    await fireEvent(box(), 'blur');

    await waitFor(() => expect(screen.getByText('Only 5 left in stock')).toBeTruthy());
    expect(openedCheckout()).toBe(0);
    expect(server.quantity).toBe(1);
  });

  it('while any change is on its way, checkout cannot be opened', async () => {
    await mount();
    server.holding = true;
    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-plus'));
    await waitFor(() => expect(patches()).toBe(1));
    // The request leaves before the screen has drawn the change as on its way;
    // the button says it is disabled once it has. Pressed then, nothing opens.
    await waitFor(() => expect(checkout().props.accessibilityState?.disabled).toBe(true));

    await fireEvent.press(checkout());
    expect(openedCheckout()).toBe(0);

    server.holding = false;
    server.hold?.(null);
    await waitFor(() => expect(server.quantity).toBe(2));
    await waitFor(() => expect(checkout().props.accessibilityState?.disabled).toBeFalsy());
    await fireEvent.press(checkout());
    expect(openedCheckout()).toBe(1);
  });
});
