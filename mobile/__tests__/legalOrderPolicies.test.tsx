import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  THE THREE ORDER POLICIES — Return & Replacement, Refund, Cancellation
 * ==========================================================================
 *
 * The website's `/return-replacement-policy`, `/refund-policy` and
 * `/cancellation-policy` (approved 19 December 2026) as screens here: each
 * opens, says what the website says, and links to the other two; Profile's
 * "Help and legal" lists all three, signed out as well; and checkout names
 * them above "Place order".
 */
const mockPush = jest.fn();
const mockAuth: { user: Record<string, unknown> | null; isAuthenticated: boolean } = { user: null, isAuthenticated: false };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  router: { replace: jest.fn() },
  usePathname: () => '/profile',
  useSegments: () => ['(tabs)', 'profile'],
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ ...mockAuth, signOut: jest.fn(), refreshProfile: jest.fn(async () => undefined) }),
}));
jest.mock('../src/auth/useGoToSignIn', () => ({ useGoToSignIn: () => jest.fn() }));
jest.mock('../src/features/notifications/useNotifications', () => ({ useUnreadCount: () => 0 }));
jest.mock('../src/features/commerce/useCartBadge', () => ({ useCartBadge: () => 0 }));
jest.mock('../src/features/commerce/useCommerce', () => ({
  useCart: () => ({ data: { cart: null }, isPending: false, isError: false, refetch: jest.fn() }),
  useRecentOrders: () => ({ data: { items: [], total: 0 }, isPending: false, isError: false, refetch: jest.fn() }),
}));
jest.mock('../src/features/wishlist/useWishlist', () => ({
  useWishlist: () => ({ data: { items: [], total: 0 }, isPending: false, isError: false, refetch: jest.fn() }),
}));

/* eslint-disable import/first */
import ReturnReplacementPolicy from '../app/legal/return-replacement-policy';
import RefundPolicy from '../app/legal/refund-policy';
import CancellationPolicy from '../app/legal/cancellation-policy';
import ProfileScreen from '../app/(tabs)/profile';
import { CheckoutPolicyNotice } from '../src/components/customer/CheckoutPolicyNotice';
import { webPathToAppPath } from '../src/lib/webLinks';
/* eslint-enable import/first */

let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockAuth.user = null;
  mockAuth.isAuthenticated = false;
  // Nothing here should need the server; any request is answered empty.
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ success: true, data: null }), { status: 200 })) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

/** Every word drawn, joined: what a reader sees. */
const shown = () => JSON.stringify(screen.toJSON());

describe('the Return & Replacement Policy screen', () => {
  it('opens with its title, the 7 calendar days, and no promise of approval', async () => {
    view = await render(<ReturnReplacementPolicy />);

    expect(screen.getByTestId('legal-return-replacement-policy')).toBeTruthy();
    expect(screen.getByText('Return & Replacement Policy')).toBeTruthy();
    expect(screen.getByText('7 calendar days')).toBeTruthy();
    expect(screen.getByText('Submitting a Request Is Not Automatic Approval')).toBeTruthy();
    expect(screen.getByText('Last updated:', { exact: false })).toBeTruthy();
    const text = shown();
    expect(text).not.toMatch(/restocking fee|free returns|grievance officer/i);
  });

  it('links to the Refund Policy and the Cancellation Policy as screens here', async () => {
    view = await render(<ReturnReplacementPolicy />);

    await fireEvent.press(screen.getAllByTestId('legal-link-refund-policy')[0]);
    expect(mockPush).toHaveBeenLastCalledWith('/legal/refund-policy');
    await fireEvent.press(screen.getAllByTestId('legal-link-cancellation-policy')[0]);
    expect(mockPush).toHaveBeenLastCalledWith('/legal/cancellation-policy');
  });
});

describe('the Refund Policy screen', () => {
  it('is the Refund Policy now — no longer "Refund & Cancellation" — and links to the other two', async () => {
    view = await render(<RefundPolicy />);

    expect(screen.getByText('Refund Policy')).toBeTruthy();
    expect(shown()).not.toContain('Refund & Cancellation');
    await fireEvent.press(screen.getAllByTestId('legal-link-return-replacement-policy')[0]);
    expect(mockPush).toHaveBeenLastCalledWith('/legal/return-replacement-policy');
    await fireEvent.press(screen.getAllByTestId('legal-link-cancellation-policy')[0]);
    expect(mockPush).toHaveBeenLastCalledWith('/legal/cancellation-policy');
  });
});

describe('the Cancellation Policy screen', () => {
  it('opens with its title and states no fee', async () => {
    view = await render(<CancellationPolicy />);

    expect(screen.getByTestId('legal-cancellation-policy')).toBeTruthy();
    expect(screen.getByText('Cancellation Policy')).toBeTruthy();
    expect(shown()).toContain('The platform does not charge a cancellation fee.');
    await fireEvent.press(screen.getAllByTestId('legal-link-return-replacement-policy')[0]);
    expect(mockPush).toHaveBeenLastCalledWith('/legal/return-replacement-policy');
  });
});

describe('website links to the three policies', () => {
  it.each([
    ['/return-replacement-policy', '/legal/return-replacement-policy'],
    ['/refund-policy', '/legal/refund-policy'],
    ['/cancellation-policy', '/legal/cancellation-policy'],
  ])('%s opens %s', (web, app) => {
    expect(webPathToAppPath(web)).toBe(app);
  });
});

describe('Profile — Help and legal, signed out', () => {
  it('lists Return & replacement, Refund policy and Cancellation policy, each opening its screen', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    view = await render(
      <QueryClientProvider client={client}>
        <ProfileScreen />
      </QueryClientProvider>,
    );

    for (const [id, label, href] of [
      ['profile-help-return-replacement-policy', 'Return & replacement', '/legal/return-replacement-policy'],
      ['profile-help-refund-policy', 'Refund policy', '/legal/refund-policy'],
      ['profile-help-cancellation-policy', 'Cancellation policy', '/legal/cancellation-policy'],
    ]) {
      expect(screen.getByTestId(id)).toBeTruthy();
      expect(screen.getByText(label)).toBeTruthy();
      await fireEvent.press(screen.getByTestId(id));
      expect(mockPush).toHaveBeenLastCalledWith(href);
    }
    client.clear();
  });
});

describe('checkout — the notice above "Place order"', () => {
  it('says what placing the order agrees to, and each policy opens its screen', async () => {
    view = await render(<CheckoutPolicyNotice />);

    expect(screen.getByTestId('checkout-policy-notice')).toHaveTextContent(
      'By placing this order you agree to the Terms & Conditions, and confirm you have read the Cancellation Policy, Refund Policy and Return & Replacement Policy.',
    );
    for (const [id, href] of [
      ['checkout-policy-terms', '/legal/terms'],
      ['checkout-policy-cancellation', '/legal/cancellation-policy'],
      ['checkout-policy-refund', '/legal/refund-policy'],
      ['checkout-policy-return-replacement', '/legal/return-replacement-policy'],
    ]) {
      await fireEvent.press(screen.getByTestId(id));
      expect(mockPush).toHaveBeenLastCalledWith(href);
    }
  });
});
