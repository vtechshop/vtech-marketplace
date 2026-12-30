import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { CartDTO, CartLine } from '../src/api/types';

/**
 * ==========================================================================
 *  THE CART — the way to checkout is always in reach
 * ==========================================================================
 *
 * The subtotal and the checkout button are in a bar at the foot of the screen,
 * outside the list of lines, so they are there however many lines the cart
 * holds. These pin that down, along with the rules the bar and the stepper
 * must keep: the server's subtotal, the server's "this cannot be ordered", the
 * server's minimum and maximum, and one change at a time.
 *
 * The cart's hooks are stand-ins that hand the screen a cart; what the screen
 * does with it is what is under test.
 */
const mockPush = jest.fn();
const mockUpdate = jest.fn();
const mockRemove = jest.fn();
const mockState = {
  cart: null as CartDTO | null,
  updating: false,
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => '/cart',
  useGlobalSearchParams: () => ({}),
  useSegments: () => ['(tabs)', 'cart'],
}));
jest.mock('expo-image', () => ({ Image: () => null }));
// The cart asks whether multi-seller checkout is on; off, as in production.
jest.mock('../src/features/platform/usePlatformFeatures', () => ({ useFeatureOn: () => false }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
jest.mock('../src/features/commerce/useCommerce', () => ({
  useCart: () => ({
    data: { cart: mockState.cart },
    isPending: false,
    isError: false,
    refetch: jest.fn(async () => undefined),
  }),
  useUpdateCartItem: () => ({ mutate: mockUpdate, isPending: mockState.updating, error: null }),
  useRemoveCartItem: () => ({ mutate: mockRemove, isPending: false, error: null }),
  useClearCart: () => ({ mutate: jest.fn(), isPending: false, error: null }),
}));

// eslint-disable-next-line import/first
import CartScreen from '../app/(tabs)/cart';

const line = (n: number, overrides: Partial<CartLine> = {}): CartLine =>
  ({
    id: `line-${n}`,
    productId: `product-${n}`,
    quantity: 2,
    minimumQuantity: 1,
    status: 'AVAILABLE',
    reason: null,
    product: { id: `product-${n}`, name: `Product ${n}`, brand: 'Brand', sku: null, slug: null, image: null, mrp: null, unit: null },
    unitPrice: 10000,
    lineTotal: 20000,
    availability: { inStock: true, availabilityBand: null },
    ...overrides,
  }) as CartLine;

const cartOf = (lines: CartLine[], summary: Partial<CartDTO['summary']> = {}): CartDTO => ({
  id: 'cart-1',
  lines,
  summary: {
    itemCount: lines.length,
    totalQuantity: lines.reduce((sum, entry) => sum + entry.quantity, 0),
    subtotal: 123456,
    unavailableCount: 0,
    ...summary,
  },
  limits: { maxLines: 50, maxQuantityPerLine: 99 },
});

beforeEach(() => {
  mockPush.mockClear();
  mockUpdate.mockClear();
  mockRemove.mockClear();
  mockState.updating = false;
});

describe('the checkout bar', () => {
  it('holds the subtotal and the checkout button', async () => {
    mockState.cart = cartOf([line(1)]);
    await render(<CartScreen />);

    expect(screen.getByTestId('cart-checkout-bar')).toBeTruthy();
    expect(screen.getByTestId('cart-subtotal')).toBeTruthy();
    expect(screen.getByTestId('checkout-button')).toBeTruthy();
    expect(screen.getByText('Proceed to checkout')).toBeTruthy();
  });

  it('shows the SERVER’s subtotal — nothing is added up on the phone', async () => {
    // The lines' own totals come to ₹400.00; the server says ₹1,234.56. The server is shown.
    mockState.cart = cartOf([line(1), line(2)], { subtotal: 123456 });
    await render(<CartScreen />);

    expect(screen.getByTestId('cart-subtotal').props.children).toBe('₹1,234.56');
  });

  it('is there however many lines the cart holds', async () => {
    mockState.cart = cartOf(Array.from({ length: 40 }, (_, index) => line(index + 1)));
    await render(<CartScreen />);

    // The list draws only some of forty lines; the bar is not part of the list.
    expect(screen.getByTestId('cart-checkout-bar')).toBeTruthy();
    expect(screen.getByTestId('checkout-button')).toBeTruthy();
    expect(screen.queryByTestId('cart-line-product-40')).toBeNull();
  });

  it('goes to the one checkout', async () => {
    mockState.cart = cartOf([line(1)]);
    await render(<CartScreen />);

    await fireEvent.press(screen.getByTestId('checkout-button'));
    expect(mockPush).toHaveBeenCalledWith('/checkout');
  });

  it('does not offer checkout while the server reports lines it will not sell', async () => {
    mockState.cart = cartOf(
      [line(1), line(2, { status: 'UNAVAILABLE', reason: 'No longer sold' })],
      { unavailableCount: 1 },
    );
    await render(<CartScreen />);

    expect(screen.getByText('Resolve 1 item')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('checkout-button'));
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('an empty cart', () => {
  it('says so in the website’s words and leads to the catalogue', async () => {
    mockState.cart = cartOf([]);
    await render(<CartScreen />);

    expect(screen.getByText('Your cart is empty')).toBeTruthy();
    expect(screen.getByText('Products you add will appear here.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Browse products'));
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/search');
  });
});

describe('a cart line’s quantity', () => {
  it('is one stepper: minus, the quantity, plus', async () => {
    mockState.cart = cartOf([line(1, { quantity: 3 })]);
    await render(<CartScreen />);

    expect(screen.getByTestId('cart-quantity-line-1')).toBeTruthy();
    expect(screen.getByTestId('cart-quantity-line-1-input').props.value).toBe('3');
  });

  it('asks the server for one more or one fewer of that line', async () => {
    mockState.cart = cartOf([line(1, { quantity: 3 })]);
    await render(<CartScreen />);

    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-plus'));
    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-minus'));

    expect(mockUpdate.mock.calls.map(([input]) => input)).toEqual([
      { lineId: 'line-1', quantity: 4 },
      { lineId: 'line-1', quantity: 2 },
    ]);
  });

  it('does not go below the line’s minimum or above the cart’s limit', async () => {
    mockState.cart = cartOf([
      line(1, { quantity: 5, minimumQuantity: 5 }),
      line(2, { quantity: 99 }),
    ]);
    await render(<CartScreen />);

    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-minus'));
    await fireEvent.press(screen.getByTestId('cart-quantity-line-2-plus'));

    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('sends nothing while a change is already on its way', async () => {
    mockState.cart = cartOf([line(1, { quantity: 3 })]);
    mockState.updating = true;
    await render(<CartScreen />);

    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-plus'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('cannot be changed on a line the server will not sell', async () => {
    mockState.cart = cartOf([line(1, { status: 'UNAVAILABLE', reason: 'No longer sold' })], {
      unavailableCount: 1,
    });
    await render(<CartScreen />);

    await fireEvent.press(screen.getByTestId('cart-quantity-line-1-plus'));
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('Remove takes the line out at once, as on the website — no question asked', async () => {
    mockState.cart = cartOf([line(1)]);
    await render(<CartScreen />);

    await fireEvent.press(screen.getByText('Remove'));
    expect(mockRemove).toHaveBeenCalledWith('line-1');
  });
});
