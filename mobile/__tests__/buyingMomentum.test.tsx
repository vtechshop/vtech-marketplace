import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { CartDTO, ProductDTO } from '../src/api/types';

/**
 * ==========================================================================
 *  BUYING MOMENTUM — the cart badge, the stepper, stock on a card, "it worked"
 * ==========================================================================
 *
 * Four small things on the way from "I want this" to "it is in my cart", each
 * the website's rule on the server's data:
 *
 *   the badge counts UNITS            features/cart/useCart.js  useCartCount
 *   quantity moves inside its limits  pages/Cart.jsx            min / max / disabled
 *   a card says when stock is short   features/catalog/availability.js
 *   adding to the cart is confirmed   features/cart/AddToCartButton.jsx
 *
 * Nothing about the server is faked: the add-to-cart mutation is a stand-in
 * that answers when the test tells it to, so "confirmed only after the server
 * says yes" can be shown.
 */
const mockPush = jest.fn();
const mockMutate = jest.fn();
const mockMutation = { mutate: mockMutate, isPending: false, isSuccess: false, error: null as unknown };
const mockAuth = { isAuthenticated: true };

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/features/commerce/useCommerce', () => ({
  useAddToCart: () => mockMutation,
  commerceKeys: { cart: ['cart'] },
}));

/* eslint-disable import/first */
import { ProductCard } from '../src/components/ProductCard';
import { QuantityStepper } from '../src/components/customer/QuantityStepper';
import { cartBadgeCount } from '../src/features/commerce/useCartBadge';
import { ToastProvider, useToast } from '../src/ui/Toast';
/* eslint-enable import/first */

const product = (overrides: Partial<ProductDTO> = {}): ProductDTO =>
  ({
    id: 'p1',
    name: 'ProDrill 18V Cordless Drill',
    brand: 'ProLine',
    media: [],
    channels: ['B2C'],
    b2c: { mrp: 999900, retailPrice: 799900, offerPrice: null, minimumOrderQuantity: 1 },
    b2b: null,
    availability: { inStock: true, availabilityBand: null },
    ...overrides,
  }) as unknown as ProductDTO;

beforeEach(() => {
  mockPush.mockClear();
  mockMutate.mockReset();
  mockMutation.isPending = false;
  mockMutation.isSuccess = false;
  mockMutation.error = null;
  mockAuth.isAuthenticated = true;
});

/* ========================================================================== */

describe('UX-11 — the number on the cart counts units', () => {
  const cart = (summary: Partial<CartDTO['summary']>): Pick<CartDTO, 'summary'> => ({
    summary: { itemCount: 0, totalQuantity: 0, subtotal: 0, unavailableCount: 0, ...summary },
  });

  it('one line with a quantity of 2 shows 2, not 1', () => {
    expect(cartBadgeCount(cart({ itemCount: 1, totalQuantity: 2 }))).toBe(2);
  });

  it('is the server’s total across every line', () => {
    expect(cartBadgeCount(cart({ itemCount: 3, totalQuantity: 11 }))).toBe(11);
  });

  it('is nothing for an empty cart, or before there is one', () => {
    expect(cartBadgeCount(cart({ itemCount: 0, totalQuantity: 0 }))).toBe(0);
    expect(cartBadgeCount(null)).toBe(0);
    expect(cartBadgeCount(undefined)).toBe(0);
  });
});

/* ========================================================================== */

describe('UX-15 — the quantity stepper', () => {
  it('shows the quantity between a minus and a plus', async () => {
    await render(<QuantityStepper quantity={3} name="Drill" onChange={jest.fn()} testID="qty" />);
    expect(screen.getByText('−')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('+')).toBeTruthy();
  });

  it('asks for one more, and one fewer', async () => {
    const onChange = jest.fn();
    await render(<QuantityStepper quantity={3} minimum={1} maximum={99} name="Drill" onChange={onChange} testID="qty" />);

    await fireEvent.press(screen.getByTestId('qty-plus'));
    await fireEvent.press(screen.getByTestId('qty-minus'));

    expect(onChange.mock.calls).toEqual([[4], [2]]);
  });

  it('does not go below the product’s minimum', async () => {
    const onChange = jest.fn();
    await render(<QuantityStepper quantity={5} minimum={5} maximum={99} name="Gloves" onChange={onChange} testID="qty" />);

    await fireEvent.press(screen.getByTestId('qty-minus'));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('qty-minus').props.accessibilityState).toEqual({ disabled: true });

    // More is still allowed.
    await fireEvent.press(screen.getByTestId('qty-plus'));
    expect(onChange).toHaveBeenCalledWith(6);
  });

  it('does not go above the cart’s limit', async () => {
    const onChange = jest.fn();
    await render(<QuantityStepper quantity={99} minimum={1} maximum={99} name="Drill" onChange={onChange} testID="qty" />);

    await fireEvent.press(screen.getByTestId('qty-plus'));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('qty-plus').props.accessibilityState).toEqual({ disabled: true });
  });

  it('sends nothing while a change is already on its way', async () => {
    const onChange = jest.fn();
    await render(<QuantityStepper quantity={3} minimum={1} maximum={99} disabled name="Drill" onChange={onChange} testID="qty" />);

    await fireEvent.press(screen.getByTestId('qty-plus'));
    await fireEvent.press(screen.getByTestId('qty-minus'));

    expect(onChange).not.toHaveBeenCalled();
  });
});

/* ========================================================================== */

describe('UX-10 — a card says when stock is short', () => {
  it('"Only a few left" when the server’s band is LOW', async () => {
    await render(<ProductCard product={product({ availability: { inStock: true, availabilityBand: 'LOW' } })} />);
    expect(screen.getByText('Only a few left')).toBeTruthy();
    // It can still be bought.
    expect(screen.getByText('Add to cart')).toBeTruthy();
  });

  it('"Out of stock" when the server says it is not in stock — and it cannot be added', async () => {
    await render(<ProductCard product={product({ availability: { inStock: false, availabilityBand: null } })} />);

    // On the picture, and on the button.
    expect(screen.getAllByText('Out of stock').length).toBeGreaterThanOrEqual(2);

    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('says nothing extra for the ordinary case, in stock', async () => {
    await render(<ProductCard product={product()} />);
    expect(screen.queryByText('In stock')).toBeNull();
    expect(screen.queryByText('Only a few left')).toBeNull();
    expect(screen.queryByText('Out of stock')).toBeNull();
  });

  it('invents no state when the server sent no availability at all', async () => {
    await render(<ProductCard product={product({ availability: null })} />);
    expect(screen.queryByText('Only a few left')).toBeNull();
    expect(screen.queryByText('Out of stock')).toBeNull();
    expect(screen.getByText('Add to cart')).toBeTruthy();
  });

  it('a product sold only by quotation still has no cart button', async () => {
    await render(<ProductCard product={product({ b2c: null, channels: ['B2B'] as never })} />);
    expect(screen.queryByTestId('add-to-cart-p1')).toBeNull();
  });
});

/* ========================================================================== */

describe('UX-05 — adding to the cart is confirmed', () => {
  const card = () => (
    <ToastProvider>
      <ProductCard product={product()} />
    </ToastProvider>
  );

  /** The server's "yes", delivered when the test says so. */
  const serverAccepts = async () => {
    const options = mockMutate.mock.calls[0][1] as { onSuccess?: () => void };
    await act(async () => options.onSuccess?.());
  };

  it('asks the server once, with the product and its minimum quantity', async () => {
    await render(card());
    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));

    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockMutate.mock.calls[0][0]).toEqual({ productId: 'p1', quantity: 1 });
  });

  it('confirms NOTHING until the server has answered', async () => {
    await render(card());
    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));

    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('then says it was added, names the product, and offers the cart', async () => {
    await render(card());
    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));
    await serverAccepts();

    expect(screen.getByTestId('toast')).toBeTruthy();
    expect(screen.getByTestId('toast-message').props.children).toBe('Added to cart');
    expect(screen.getAllByText('ProDrill 18V Cordless Drill').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('toast-action')).toBeTruthy();
  });

  it('does not go to the cart by itself', async () => {
    await render(card());
    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));
    await serverAccepts();

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('"View cart" goes to the cart, and the confirmation goes away', async () => {
    await render(card());
    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));
    await serverAccepts();

    await fireEvent.press(screen.getByTestId('toast-action'));

    expect(mockPush).toHaveBeenCalledWith('/(tabs)/cart');
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('a second tap while the first is in flight sends nothing more', async () => {
    mockMutation.isPending = true;
    await render(card());

    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('a signed-out shopper is sent to sign in, and nothing is confirmed', async () => {
    mockAuth.isAuthenticated = false;
    await render(card());

    await fireEvent.press(screen.getByTestId('add-to-cart-p1'));

    expect(mockMutate).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(auth)/login', params: { next: '/product/p1' } });
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('a refusal is shown on the card in the server’s words — not as a confirmation', async () => {
    mockMutation.error = { message: 'Only 3 left in stock.' };
    await render(card());

    expect(screen.getByText('Only 3 left in stock.')).toBeTruthy();
    expect(screen.queryByTestId('toast')).toBeNull();
  });

  it('leaves by itself after a few seconds', async () => {
    jest.useFakeTimers();
    try {
      const Trigger = () => {
        const toast = useToast();
        React.useEffect(() => toast.show({ message: 'Added to cart' }), [toast]);
        return null;
      };
      await render(
        <ToastProvider>
          <Trigger />
        </ToastProvider>,
      );
      expect(screen.getByTestId('toast')).toBeTruthy();

      await act(async () => {
        jest.advanceTimersByTime(4000);
      });
      expect(screen.queryByTestId('toast')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
