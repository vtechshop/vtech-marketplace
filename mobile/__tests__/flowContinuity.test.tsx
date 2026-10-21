import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { decideGate } from '../src/auth/navigationGate';
import { destinationAfterSignIn, returnPath } from '../src/auth/returnPath';
import {
  DEFAULT_SORT,
  chooseShippingAddress,
  clearFilters,
  clearSearchAndFilters,
} from '../src/features/catalog/storefront';

/**
 * ==========================================================================
 *  FLOW CONTINUITY — nobody is dropped somewhere else half-way through
 * ==========================================================================
 *
 *   UX-08  sign in from Cart / Orders / Profile / notification settings, and
 *          come back to it                     ProtectedRoute + Login + GuestRoute
 *   UX-09  the address used at checkout        pages/Checkout.jsx
 *   UX-13  where you are in checkout           components/layout/CheckoutSteps.jsx
 *   UX-19  "Clear all" keeps the search        pages/ProductList.jsx clearAll
 *
 * Each is the website's rule. The navigation itself — what a phone does with
 * the address it is given — is not something these can show; that needs the
 * device. What is pinned down is the address asked for, and the decisions.
 */
const mockPush = jest.fn();
const mockRoute = {
  pathname: '/cart',
  params: {} as Record<string, string>,
  segments: ['(tabs)', 'cart'] as string[],
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => mockRoute.pathname,
  useGlobalSearchParams: () => mockRoute.params,
  useSegments: () => mockRoute.segments,
}));

/* eslint-disable import/first */
import { useGoToSignIn } from '../src/auth/useGoToSignIn';
import { CHECKOUT_STEP, CHECKOUT_STEPS, CheckoutSteps } from '../src/components/customer/CheckoutSteps';
/* eslint-enable import/first */

const ID = '507f1f77bcf86cd799439011';

beforeEach(() => {
  mockPush.mockClear();
  mockRoute.pathname = '/cart';
  mockRoute.params = {};
  mockRoute.segments = ['(tabs)', 'cart'];
});

/* ========================================================================== */

describe('UX-08 — sign in from where you are, and come back to it', () => {
  /** Press "Sign in" on the screen at this address; return where sign-in will lead. */
  const signInFrom = async (pathname: string, segments: string[], params: Record<string, string> = {}) => {
    mockRoute.pathname = pathname;
    mockRoute.segments = segments;
    mockRoute.params = params;

    const { result } = await renderHook(() => useGoToSignIn());
    result.current();

    expect(mockPush).toHaveBeenCalledTimes(1);
    const pushed = mockPush.mock.calls[0][0];
    expect(pushed.pathname).toBe('/(auth)/login');
    return pushed.params.next as string;
  };

  it.each([
    ['Cart', '/cart', ['(tabs)', 'cart']],
    ['Orders', '/orders', ['(tabs)', 'orders']],
    ['Profile', '/profile', ['(tabs)', 'profile']],
    ['notification settings', '/notifications/preferences', ['notifications', 'preferences']],
  ])('signed-out %s → Sign in → %s', async (_name, pathname, segments) => {
    const next = await signInFrom(pathname, segments);

    // What is carried to the sign-in screen…
    expect(next).toBe(pathname);
    // …is where the sign-in screen goes afterwards…
    expect(destinationAfterSignIn(next)).toBe(pathname);
    // …and where the navigation gate would send a signed-in visitor still on it.
    expect(
      decideGate({
        isRestoring: false,
        isAuthenticated: true,
        segments: ['(auth)', 'login'],
        pathname: '/login',
        params: { next },
      }),
    ).toEqual({ kind: 'leave-sign-in', to: pathname });
  });

  it('keeps the query string, and a fragment', async () => {
    const next = await signInFrom('/notifications/preferences', ['notifications', 'preferences'], {
      scope: 'vendor',
      '#': 'push',
    });
    expect(next).toBe('/notifications/preferences?scope=vendor#push');
    expect(destinationAfterSignIn(next)).toBe('/notifications/preferences?scope=vendor#push');
  });

  it('keeps an id that is in the path, without repeating it as a query value', async () => {
    const next = await signInFrom(`/order/${ID}`, ['order', '[id]'], { id: ID });
    expect(next).toBe(`/order/${ID}`);
  });

  it('uses the SAME address builder as the navigation gate', async () => {
    const pathname = '/orders';
    const segments = ['(tabs)', 'orders'];
    const params = { highlight: ID };

    const fromButton = await signInFrom(pathname, segments, params);
    expect(fromButton).toBe(returnPath(pathname, params, segments));
  });

  it.each([
    'https://evil.example/cart',
    '//evil.example/cart',
    '/\\evil.example',
    'marketplace://cart',
    'cart',
  ])('an outside address (%s) is never followed: sign-in goes Home', (next) => {
    expect(destinationAfterSignIn(next)).toBe('/(tabs)');
    expect(
      decideGate({
        isRestoring: false,
        isAuthenticated: true,
        segments: ['(auth)', 'login'],
        pathname: '/login',
        params: { next },
      }),
    ).toEqual({ kind: 'leave-sign-in', to: '/(tabs)' });
  });

  it('a screen the visitor is on can never produce an outside address', async () => {
    // Whatever the router reports as the path, what is carried starts with one "/".
    const next = await signInFrom('//evil.example', ['(tabs)', 'cart']);
    expect(next).toBe('/');
  });
});

/* ========================================================================== */

describe('UX-09 — the address an order goes to (Checkout.jsx)', () => {
  const a = { id: 'a', isDefault: false };
  const b = { id: 'b', isDefault: true };
  const c = { id: 'c', isDefault: false };

  it('is the one the shopper chose', () => {
    expect(chooseShippingAddress([a, b, c], 'c')).toBe('c');
  });

  it('is the default when none was chosen', () => {
    expect(chooseShippingAddress([a, b, c], null)).toBe('b');
  });

  it('is the first when there is no default', () => {
    expect(chooseShippingAddress([a, c], null)).toBe('a');
  });

  it('is the ONLY address, for a shopper who has just added their first one', () => {
    // No address → "Add an address" → saved → back at checkout: already selected.
    expect(chooseShippingAddress([], null)).toBeNull();
    expect(chooseShippingAddress([{ id: 'new', isDefault: true }], null)).toBe('new');
    expect(chooseShippingAddress([{ id: 'new', isDefault: false }], null)).toBe('new');
  });

  it('is not an address that has since been deleted', () => {
    expect(chooseShippingAddress([a, b], 'gone')).toBe('b');
  });
});

/* ========================================================================== */

describe('UX-13 — where you are in checkout (CheckoutSteps.jsx)', () => {
  it('has the website’s three steps, in its order', () => {
    expect([...CHECKOUT_STEPS]).toEqual(['Cart', 'Details', 'Payment']);
    expect(CHECKOUT_STEP).toEqual({ cart: 0, details: 1, payment: 2 });
  });

  it('at checkout: Cart is done, Details is the current step, Payment is ahead', async () => {
    await render(<CheckoutSteps current={CHECKOUT_STEP.details} />);

    expect(screen.getByText('Cart')).toBeTruthy();
    expect(screen.getByText('Details')).toBeTruthy();
    expect(screen.getByText('Payment')).toBeTruthy();

    // One tick (Cart), and the numbers of the other two.
    expect(screen.getAllByText('✓')).toHaveLength(1);
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();

    expect(screen.getByTestId('checkout-step-0').props.accessibilityState).toMatchObject({ selected: false });
    expect(screen.getByTestId('checkout-step-1').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('checkout-step-2').props.accessibilityState).toMatchObject({ selected: false });
    expect(screen.getByTestId('checkout-steps').props.accessibilityLabel).toBe(
      'Checkout progress: step 2 of 3, Details',
    );
  });

  it('at payment: Cart and Details are done, Payment is the current step', async () => {
    await render(<CheckoutSteps current={CHECKOUT_STEP.payment} />);

    expect(screen.getAllByText('✓')).toHaveLength(2);
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByTestId('checkout-step-2').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('checkout-steps').props.accessibilityLabel).toBe(
      'Checkout progress: step 3 of 3, Payment',
    );
  });

  it('cannot be tapped: it shows the step, it does not change it', async () => {
    await render(<CheckoutSteps current={CHECKOUT_STEP.details} />);

    for (const index of [0, 1, 2]) {
      const step = screen.getByTestId(`checkout-step-${index}`);
      expect(step.props.onPress).toBeUndefined();
      expect(step.props.onClick).toBeUndefined();
      await fireEvent.press(step);
    }
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('stays on one line on a narrow phone: the names may shrink and the rules give way', async () => {
    await render(<CheckoutSteps current={CHECKOUT_STEP.details} />);

    const row = StyleSheet.flatten(screen.getByTestId('checkout-steps').props.style);
    expect(row.flexDirection).toBe('row');
    expect(row.flexWrap).toBeUndefined();
    for (const index of [0, 1, 2]) {
      expect(StyleSheet.flatten(screen.getByTestId(`checkout-step-${index}`).props.style).flexShrink).toBe(1);
    }
  });
});

/* ========================================================================== */

describe('UX-19 — "Clear all" keeps the search (ProductList.jsx clearAll)', () => {
  interface Filters {
    category: string;
    brand: string;
    inStockOnly: boolean;
    minPrice: string;
    maxPrice: string;
  }
  const NONE: Filters = { category: '', brand: '', inStockOnly: false, minPrice: '', maxPrice: '' };
  const narrowed: Filters = {
    category: ID,
    brand: 'ProLine',
    inStockOnly: true,
    minPrice: '500',
    maxPrice: '9000',
  };

  it('query "garlic" with filters active → Clear all → the query is still "garlic"', () => {
    const after = clearFilters({ term: 'garlic', sort: 'price_asc', filters: narrowed }, NONE);
    expect(after.term).toBe('garlic');
  });

  it('every filter goes: category, brand, stock, both ends of the price', () => {
    const after = clearFilters({ term: 'garlic', sort: 'price_asc', filters: narrowed }, NONE);
    expect(after.filters).toEqual(NONE);
  });

  it('and the sort goes back to the ordinary order, as the website’s does', () => {
    const after = clearFilters({ term: 'garlic', sort: 'price_asc', filters: narrowed }, NONE);
    expect(after.sort).toBe(DEFAULT_SORT);
    expect(DEFAULT_SORT).toBe('relevance');
  });

  it('with no search term there is still none — nothing is invented', () => {
    expect(clearFilters({ term: '', sort: 'newest', filters: narrowed }, NONE)).toEqual({
      term: '',
      sort: 'relevance',
      filters: NONE,
    });
  });

  it('the term is kept exactly as typed', () => {
    expect(clearFilters({ term: '  Garlic press ', sort: 'relevance', filters: narrowed }, NONE).term).toBe(
      '  Garlic press ',
    );
  });

  it('"Clear search and filters" — the empty state’s own button — is the one that clears the search too', () => {
    expect(clearSearchAndFilters(NONE)).toEqual({ term: '', sort: 'relevance', filters: NONE });
  });
});
