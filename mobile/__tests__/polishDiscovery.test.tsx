import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { NotificationDTO, ProductDTO } from '../src/api/types';
import {
  CATEGORY_LABELS,
  categoryLabel,
  categoryTone,
  filterByGroup,
  groupChips,
  groupOf,
  readFilterParams,
  relativeTime,
} from '../src/features/notifications/notificationDisplay';

/**
 * ==========================================================================
 *  CUSTOMER-FACING POLISH + DISCOVERY
 * ==========================================================================
 *
 *   UX-16  a notification row, the Read filter, the type chips
 *                                    pages/account/Notifications.jsx, notificationDisplay.js
 *   UX-17  a refresh that fails keeps the list
 *   UX-18  how many orders; how many requests need the buyer
 *                                    pages/Dashboard.jsx, components/layout/Navbar.jsx
 *   UX-20  why a sold-out product cannot be added      features/cart/ProductActions.jsx
 *   UX-21  "Access denied"                             pages/Forbidden.jsx
 *   UX-23  quick view                                  features/catalog/QuickView.jsx
 *   UX-24  Retail | Wholesale on Home                  components/layout/ShoppingMode.jsx
 *
 * The hooks that talk to the server are stand-ins that hand the screens data;
 * what the screens SHOW and ASK FOR is what is under test. How any of it looks
 * on a phone — the sheet's height, the chips wrapping — needs the device.
 */
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockAuth = {
  isAuthenticated: true,
  user: {
    firstName: 'Asha',
    lastName: 'Rao',
    email: 'asha@example.com',
    roles: ['CUSTOMER'] as string[],
    permissions: ['order:read:own', 'b2b:catalog:read'] as string[],
  },
  signOut: jest.fn(),
  refreshProfile: jest.fn(async () => undefined),
};

/* --- notifications --- */
const mockMarkRead = jest.fn();
const mockRefetch = jest.fn(async () => undefined);
const mockInbox = {
  items: [] as NotificationDTO[],
  isError: false,
  isFetchNextPageError: false,
  error: null as unknown,
  asked: [] as { filter?: string; scope?: string }[],
};

/* --- cart / saved / orders / wholesale --- */
const mockAdd = jest.fn();
const mockAddToCart = { mutate: mockAdd, isPending: false, isSuccess: false, error: null as unknown };
const mockOrders = { total: 0, enabled: [] as boolean[] };
const mockSummary = { counts: {} as Record<string, number>, enabled: [] as boolean[] };

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  router: { replace: (...args: unknown[]) => mockReplace(...args) },
  usePathname: () => '/',
  useGlobalSearchParams: () => ({}),
  useLocalSearchParams: () => ({}),
  useSegments: () => ['(tabs)'],
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn(async () => undefined) }),
}));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/features/vendor/sellerProfile', () => ({ useMySeller: () => ({ data: { isSeller: false } }) }));
jest.mock('../src/features/affiliate/useAffiliate', () => ({
  useAffiliateProfile: () => ({ data: { isRegistered: false, affiliate: null } }),
  useAffiliateDashboard: () => ({ data: undefined, isPending: false, isError: false }),
}));
jest.mock('../src/features/notifications/usePush', () => ({
  usePushRegistration: () => ({ register: jest.fn() }),
}));
jest.mock('../src/features/notifications/useNotifications', () => ({
  SCOPE_LABELS: { customer: 'Shopping' },
  notificationKeys: { all: ['notifications'], unread: () => ['notifications', 'unread'] },
  availableScopes: () => ['customer'],
  flattenNotifications: (pages: { items: unknown[] }[] | undefined) => (pages ?? []).flatMap((page) => page.items),
  useNotifications: (options: { filter?: string; scope?: string }) => {
    mockInbox.asked.push(options);
    return {
      isPending: false,
      isError: mockInbox.isError,
      isFetchNextPageError: mockInbox.isFetchNextPageError,
      error: mockInbox.error,
      data: { pages: [{ items: mockInbox.items }] },
      isRefetching: false,
      isFetchingNextPage: false,
      hasNextPage: false,
      refetch: mockRefetch,
      fetchNextPage: jest.fn(),
    };
  },
  useMarkRead: () => ({ mutate: mockMarkRead, isPending: false }),
  useMarkAllRead: () => ({ mutate: jest.fn(), isPending: false, isError: false }),
  useUnreadCount: () => 2,
}));
jest.mock('../src/features/commerce/useCommerce', () => ({
  commerceKeys: { cart: ['cart'], orders: ['orders'] },
  useAddToCart: () => mockAddToCart,
  useCart: () => ({ data: { cart: null }, isPending: false, isError: false, refetch: jest.fn() }),
  useRecentOrders: (enabled = true) => {
    mockOrders.enabled.push(enabled);
    return { data: { items: [], total: mockOrders.total }, isPending: false, isError: false, refetch: jest.fn() };
  },
}));
jest.mock('../src/features/commerce/useCartBadge', () => ({ useCartBadge: () => 0 }));
jest.mock('../src/features/wishlist/useWishlist', () => ({
  wishlistKeys: { all: ['wishlist'] },
  useWishlist: () => ({ data: { items: [], total: 0 }, isPending: false, isError: false, refetch: jest.fn() }),
  useSavedStatus: () => ({ data: { saved: false } }),
  useSaveItem: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  useRemoveSavedItem: () => ({ mutate: jest.fn(), isPending: false, error: null }),
}));
jest.mock('../src/features/b2b/useB2B', () => ({
  useRfqSummary: (enabled = true) => {
    mockSummary.enabled.push(enabled);
    return { data: enabled ? mockSummary.counts : undefined, refetch: jest.fn(async () => undefined) };
  },
}));

/* eslint-disable import/first */
import NotificationsScreen from '../app/notifications/index';
import ProfileScreen from '../app/(tabs)/profile';
import { ProductCard } from '../src/components/ProductCard';
import { ProductQuickView } from '../src/components/ProductQuickView';
import { ShoppingModeEntry, WHOLESALE_TAGLINE } from '../src/components/ShoppingModeEntry';
import { SOLD_OUT_HELP, SoldOutHelp } from '../src/components/customer/SaveToggle';
import { Forbidden as AdminForbidden } from '../src/components/admin';
import { AccessDenied, ErrorState, isAccessDenied } from '../src/ui';
import { ApiError } from '../src/api/client';
/* eslint-enable import/first */

const NOW = Date.parse('2026-10-13T12:00:00Z');
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

const notification = (id: string, overrides: Partial<NotificationDTO> = {}): NotificationDTO => ({
  id,
  type: 'ORDER_PLACED',
  category: 'ORDER',
  title: `Notification ${id}`,
  body: 'Something happened.',
  link: null,
  readAt: null,
  createdAt: ago(5 * 60),
  ...overrides,
});

const product = (overrides: Partial<ProductDTO> = {}): ProductDTO =>
  ({
    id: 'p1',
    name: 'ProDrill 18V Cordless Drill',
    brand: 'ProLine',
    sku: 'PD-18',
    shortDescription: 'A compact drill for everyday jobs.',
    description: 'Long description.',
    media: [],
    channels: ['B2C'],
    b2c: { mrp: 999900, retailPrice: 899900, offerPrice: 799900, minimumOrderQuantity: 1 },
    b2b: null,
    availability: { inStock: true, availabilityBand: null },
    ...overrides,
  }) as unknown as ProductDTO;

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockMarkRead.mockClear();
  mockRefetch.mockClear();
  mockAdd.mockClear();
  mockAuth.isAuthenticated = true;
  mockAuth.user.roles = ['CUSTOMER'];
  mockAuth.user.permissions = ['order:read:own', 'b2b:catalog:read'];
  mockInbox.items = [];
  mockInbox.isError = false;
  mockInbox.isFetchNextPageError = false;
  mockInbox.error = null;
  mockInbox.asked = [];
  mockAddToCart.isPending = false;
  mockAddToCart.isSuccess = false;
  mockAddToCart.error = null;
  mockOrders.total = 0;
  mockOrders.enabled = [];
  mockSummary.counts = {};
  mockSummary.enabled = [];
});

/* ========================================================================== */

describe('UX-16 — how a notification is named (notificationDisplay.js)', () => {
  it('uses the website’s category names', () => {
    expect(CATEGORY_LABELS.ORDER).toBe('Orders and delivery');
    expect(CATEGORY_LABELS.PAYMENT).toBe('Payments and refunds');
    expect(CATEGORY_LABELS.B2B).toBe('Wholesale enquiries');
    expect(CATEGORY_LABELS.ADMIN_OPS).toBe('Platform operations');
  });

  it('names a category it has never heard of in Title Case, and drops none', () => {
    expect(categoryLabel('LOYALTY_POINTS')).toBe('Loyalty Points');
    expect(groupOf('LOYALTY_POINTS')).toBe('other');
  });

  it('uses the website’s tones', () => {
    expect(categoryTone('ACCOUNT')).toBe('brand');
    expect(categoryTone('PAYMENT')).toBe('success');
    expect(categoryTone('PAYOUT')).toBe('success');
    expect(categoryTone('DISPUTE')).toBe('danger');
    expect(categoryTone('ADMIN_OPS')).toBe('warning');
    expect(categoryTone('ORDER')).toBe('neutral');
  });

  it.each([
    [0, 'just now'],
    [59, 'just now'],
    [60, '1m ago'],
    [59 * 60 + 59, '59m ago'],
    [60 * 60, '1h ago'],
    [23 * 3600 + 3599, '23h ago'],
    [24 * 3600, '1d ago'],
    [6 * 86_400 + 86_399, '6d ago'],
  ])('%i seconds ago reads "%s"', (seconds, expected) => {
    expect(relativeTime(new Date(NOW - seconds * 1000).toISOString(), NOW)).toBe(expected);
  });

  it('after a week it is the date, and a value that is not a time is nothing', () => {
    const old = new Date(NOW - 8 * 86_400 * 1000);
    expect(relativeTime(old.toISOString(), NOW)).toBe(old.toLocaleDateString());
    expect(relativeTime('not a date', NOW)).toBe('');
  });

  it('groups as the website does, in its order, with counts', () => {
    const items = [
      { category: 'PAYOUT' },
      { category: 'ORDER' },
      { category: 'SETTLEMENT' },
      { category: 'DISPUTE' },
      { category: 'ACCOUNT' },
    ];
    expect(groupChips(items)).toEqual([
      { id: 'orders', label: 'Orders', count: 1 },
      { id: 'payments', label: 'Payments', count: 2 },
      { id: 'wholesale', label: 'Wholesale', count: 1 },
      { id: 'other', label: 'Other', count: 1 },
    ]);
    expect(filterByGroup(items, 'payments')).toEqual([{ category: 'PAYOUT' }, { category: 'SETTLEMENT' }]);
    expect(filterByGroup(items, null)).toBe(items);
  });

  it('offers no type chips when there is only one type', () => {
    expect(groupChips([{ category: 'ORDER' }, { category: 'ORDER' }])).toEqual([]);
    expect(groupChips([])).toEqual([]);
  });

  it('asks the server with its own filters, and with neither for "All"', () => {
    expect(readFilterParams('all')).toEqual({});
    expect(readFilterParams('unread')).toEqual({ unreadOnly: 'true' });
    expect(readFilterParams('read')).toEqual({ readOnly: 'true' });
  });
});

describe('UX-16 — the inbox', () => {
  it('a row says what it is about and how long ago', async () => {
    mockInbox.items = [notification('n1', { category: 'PAYMENT', createdAt: ago(5 * 60) })];
    await render(<NotificationsScreen />);

    expect(screen.getByText('Payments and refunds')).toBeTruthy();
    expect(screen.getByTestId('notification-time-n1').props.children).toBe('5m ago');
  });

  it('"Mark read" marks THAT notification read and goes nowhere', async () => {
    mockInbox.items = [notification('n1', { link: '/orders' }), notification('n2')];
    await render(<NotificationsScreen />);

    await fireEvent.press(screen.getByTestId('notification-mark-read-n2'));

    expect(mockMarkRead).toHaveBeenCalledTimes(1);
    expect(mockMarkRead).toHaveBeenCalledWith('n2');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('nothing is marked read by being shown', async () => {
    mockInbox.items = [notification('n1'), notification('n2')];
    await render(<NotificationsScreen />);
    expect(mockMarkRead).not.toHaveBeenCalled();
  });

  it('a notification already read has no "Mark read"', async () => {
    mockInbox.items = [notification('n1', { readAt: ago(60) })];
    await render(<NotificationsScreen />);
    expect(screen.queryByTestId('notification-mark-read-n1')).toBeNull();
  });

  it('All / Unread / Read each ask the server for that list', async () => {
    mockInbox.items = [notification('n1')];
    await render(<NotificationsScreen />);
    expect(mockInbox.asked.at(-1)).toMatchObject({ filter: 'all', scope: 'customer' });

    await fireEvent.press(screen.getByTestId('notifications-read'));
    expect(mockInbox.asked.at(-1)).toMatchObject({ filter: 'read' });

    await fireEvent.press(screen.getByTestId('notifications-unread'));
    expect(mockInbox.asked.at(-1)).toMatchObject({ filter: 'unread' });
    expect(screen.getByText('Unread (2)')).toBeTruthy();
  });

  it('type chips narrow what is loaded, without asking the server again', async () => {
    mockInbox.items = [
      notification('n1', { category: 'ORDER' }),
      notification('n2', { category: 'PAYMENT' }),
      notification('n3', { category: 'PAYOUT' }),
    ];
    await render(<NotificationsScreen />);

    expect(screen.getByText('All types (3)')).toBeTruthy();
    expect(screen.getByText('Orders (1)')).toBeTruthy();
    expect(screen.getByText('Payments (2)')).toBeTruthy();

    const asked = mockInbox.asked.length;
    await fireEvent.press(screen.getByTestId('notifications-type-payments'));

    expect(screen.queryByTestId('notification-n1')).toBeNull();
    expect(screen.getByTestId('notification-n2')).toBeTruthy();
    expect(screen.getByTestId('notification-n3')).toBeTruthy();
    // Drawn again, but with the same question: the filter is the phone's.
    expect(mockInbox.asked.slice(asked).every((options) => options.filter === 'all')).toBe(true);
  });

  it('an empty inbox uses the website’s words, for All and for Unread', async () => {
    await render(<NotificationsScreen />);
    expect(screen.getByText('Nothing yet')).toBeTruthy();
    expect(screen.getByText('We will tell you when something happens on your account.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('notifications-unread'));
    expect(screen.getByText('Nothing unread')).toBeTruthy();
  });

  it('with one type there are no type chips', async () => {
    mockInbox.items = [notification('n1'), notification('n2')];
    await render(<NotificationsScreen />);
    expect(screen.queryByTestId('notifications-type-all')).toBeNull();
  });
});

/* ========================================================================== */

describe('UX-17 — a refresh that fails keeps the list', () => {
  it('says so above the list, with the server’s words and a way to try again', async () => {
    mockInbox.items = [notification('n1'), notification('n2')];
    mockInbox.isError = true;
    mockInbox.error = new ApiError({ message: 'The network is unavailable.', status: 0, isNetworkError: true });
    await render(<NotificationsScreen />);

    expect(screen.getByTestId('notifications-refresh-error')).toBeTruthy();
    expect(screen.getByText('Could not load notifications')).toBeTruthy();
    expect(screen.getByText('The network is unavailable.')).toBeTruthy();
    // The list is still there.
    expect(screen.getByTestId('notification-n1')).toBeTruthy();
    expect(screen.getByTestId('notification-n2')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('notifications-refresh-retry'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('is not shown for a NEXT page that failed — the foot of the list says that', async () => {
    mockInbox.items = [notification('n1')];
    mockInbox.isError = true;
    mockInbox.isFetchNextPageError = true;
    mockInbox.error = new ApiError({ message: 'Timed out.', status: 0, isNetworkError: true });
    await render(<NotificationsScreen />);

    expect(screen.queryByTestId('notifications-refresh-error')).toBeNull();
    expect(screen.getByTestId('notifications-more-error')).toBeTruthy();
  });

  it('and is not shown when nothing failed', async () => {
    mockInbox.items = [notification('n1')];
    await render(<NotificationsScreen />);
    expect(screen.queryByTestId('notifications-refresh-error')).toBeNull();
  });
});

/* ========================================================================== */

describe('UX-18 — the counts on Profile', () => {
  it('Orders shows the server’s total', async () => {
    mockOrders.total = 12;
    await render(<ProfileScreen />);

    expect(screen.getByTestId('profile-orders-count')).toBeTruthy();
    expect(screen.getByTestId('profile-orders').props.accessibilityLabel).toBe('Orders, 12 orders');
  });

  it('no orders, no badge — nothing is made up', async () => {
    mockOrders.total = 0;
    await render(<ProfileScreen />);
    expect(screen.queryByTestId('profile-orders-count')).toBeNull();
    expect(screen.getByTestId('profile-orders').props.accessibilityLabel).toBe('Orders');
  });

  it('an account that cannot read orders is not shown the row, and does not ask', async () => {
    mockAuth.user.roles = ['VENDOR'];
    mockAuth.user.permissions = ['b2b:catalog:read'];
    await render(<ProfileScreen />);

    expect(screen.queryByTestId('profile-orders')).toBeNull();
    expect(mockOrders.enabled).not.toContain(true);
  });

  it('Wholesale shows how many requests need the buyer’s action', async () => {
    mockAuth.user.roles = ['CUSTOMER', 'B2B_BUYER'];
    mockAuth.user.permissions = ['order:read:own', 'b2b:catalog:read', 'b2b:quote:request'];
    mockSummary.counts = { action: 3, all: 9 };
    await render(<ProfileScreen />);

    expect(screen.getByTestId('profile-workspace-B2B_BUYER-count')).toBeTruthy();
    expect(screen.getByTestId('profile-workspace-B2B_BUYER').props.accessibilityLabel).toBe(
      'Wholesale, 3 requests need your action',
    );
  });

  it('one request "needs", as the website says it', async () => {
    mockAuth.user.roles = ['CUSTOMER', 'B2B_BUYER'];
    mockAuth.user.permissions = ['order:read:own', 'b2b:catalog:read', 'b2b:quote:request'];
    mockSummary.counts = { action: 1 };
    await render(<ProfileScreen />);
    expect(screen.getByTestId('profile-workspace-B2B_BUYER').props.accessibilityLabel).toBe(
      'Wholesale, 1 request needs your action',
    );
  });

  it('an account that cannot raise requests never asks for the summary', async () => {
    await render(<ProfileScreen />);
    expect(mockSummary.enabled.length).toBeGreaterThan(0);
    expect(mockSummary.enabled).not.toContain(true);
  });
});

/* ========================================================================== */

describe('UX-20 — why a sold-out product cannot be added (ProductActions.jsx)', () => {
  it('says the website’s sentence', async () => {
    await render(<SoldOutHelp soldOut />);
    expect(SOLD_OUT_HELP).toBe(
      'This product can’t be added to your cart right now. Save it for later to find it again.',
    );
    expect(screen.getByText(SOLD_OUT_HELP)).toBeTruthy();
  });

  it('says nothing about a product that can be bought', async () => {
    await render(<SoldOutHelp soldOut={false} />);
    expect(screen.queryByTestId('sold-out-help')).toBeNull();
  });
});

/* ========================================================================== */

describe('UX-21 — "Access denied" (Forbidden.jsx)', () => {
  const refused = new ApiError({ message: 'This account has been suspended', status: 403, code: 'FORBIDDEN' });

  it('knows a refusal from a failure', () => {
    expect(isAccessDenied(refused)).toBe(true);
    expect(isAccessDenied(new ApiError({ message: 'Gone', status: 404 }))).toBe(false);
    expect(isAccessDenied(new ApiError({ message: 'Sign in', status: 401 }))).toBe(false);
    expect(isAccessDenied(new ApiError({ message: 'Down', status: 500 }))).toBe(false);
    expect(isAccessDenied(null)).toBe(false);
    expect(isAccessDenied(undefined)).toBe(false);
  });

  it('uses the website’s words, and leads back to the account’s hub', async () => {
    await render(<AccessDenied />);

    expect(screen.getByText('403')).toBeTruthy();
    expect(screen.getByText('Access denied')).toBeTruthy();
    expect(
      screen.getByText(
        'Your account does not have permission to view this page. If you think that is wrong, contact an administrator.',
      ),
    ).toBeTruthy();

    await fireEvent.press(screen.getByText('Back to dashboard'));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/profile');
  });

  it('a load the server REFUSED is shown as access denied — with no "Try again"', async () => {
    await render(
      <ErrorState error={refused} title="Could not load your orders" message={refused.message} onRetry={jest.fn()} />,
    );

    expect(screen.getByText('Access denied')).toBeTruthy();
    expect(screen.getByText('This account has been suspended')).toBeTruthy();
    expect(screen.queryByText('Could not load your orders')).toBeNull();
    expect(screen.queryByText('Try again')).toBeNull();
  });

  it('a load that merely FAILED is still an ordinary error, with its retry', async () => {
    const down = new ApiError({ message: 'The server is busy.', status: 503 });
    const onRetry = jest.fn();
    await render(<ErrorState error={down} title="Could not load your orders" message={down.message} onRetry={onRetry} />);

    expect(screen.getByText('Could not load your orders')).toBeTruthy();
    expect(screen.queryByText('Access denied')).toBeNull();
    await fireEvent.press(screen.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('without the error it behaves exactly as before', async () => {
    await render(<ErrorState title="Something else" message="As it was." />);
    expect(screen.getByText('Something else')).toBeTruthy();
    expect(screen.queryByText('Access denied')).toBeNull();
  });

  it('the admin console’s page is the same one, under the id its flows look for', async () => {
    await render(<AdminForbidden />);
    expect(screen.getByTestId('admin-forbidden')).toBeTruthy();
    expect(screen.getByTestId('admin-forbidden-back')).toBeTruthy();
    expect(screen.getByText('Access denied')).toBeTruthy();
  });
});

/* ========================================================================== */

describe('UX-23 — quick view (QuickView.jsx)', () => {
  it('a card offers it only where the list asks for it', async () => {
    await render(<ProductCard product={product()} />);
    expect(screen.queryByTestId('quick-view-open-p1')).toBeNull();
  });

  it('the trigger opens the quick view and does NOT open the product or add it', async () => {
    const onQuickView = jest.fn();
    const item = product();
    await render(<ProductCard product={item} onQuickView={onQuickView} />);

    await fireEvent.press(screen.getByTestId('quick-view-open-p1'));

    expect(onQuickView).toHaveBeenCalledWith(item);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('shows what the list already holds: name, brand, price, MRP, discount, SKU, summary', async () => {
    await render(<ProductQuickView product={product()} onClose={jest.fn()} />);

    expect(screen.getByTestId('quick-view-name').props.children).toBe('ProDrill 18V Cordless Drill');
    expect(screen.getByText('ProLine')).toBeTruthy();
    expect(screen.getByTestId('quick-view-price').props.children).toBe('₹7,999.00');
    expect(screen.getByText('MRP ₹9,999.00')).toBeTruthy();
    expect(screen.getByText('20% off')).toBeTruthy();
    expect(screen.getByText('SKU PD-18')).toBeTruthy();
    expect(screen.getByTestId('quick-view-summary').props.children).toBe('A compact drill for everyday jobs.');
  });

  it('draws nothing when no product is chosen', async () => {
    await render(<ProductQuickView product={null} onClose={jest.fn()} />);
    expect(screen.queryByTestId('quick-view-name')).toBeNull();
  });

  it('adds through the one add-to-cart rule: this product, the chosen quantity', async () => {
    await render(<ProductQuickView product={product()} onClose={jest.fn()} />);

    await fireEvent.press(screen.getByTestId('quick-view-quantity-plus'));
    await fireEvent.press(screen.getByTestId('quick-view-add'));

    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd.mock.calls[0][0]).toEqual({ productId: 'p1', quantity: 2 });
  });

  it('starts at the product’s minimum and will not go below it', async () => {
    await render(
      <ProductQuickView
        product={product({ b2c: { mrp: 1000, retailPrice: 1000, offerPrice: null, minimumOrderQuantity: 6 } as never })}
        onClose={jest.fn()}
      />,
    );

    expect(screen.getByText('This product sells in minimums of 6.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('quick-view-quantity-minus'));
    await fireEvent.press(screen.getByTestId('quick-view-add'));
    expect(mockAdd.mock.calls[0][0]).toEqual({ productId: 'p1', quantity: 6 });
  });

  it('a sold-out product cannot be added, and says why', async () => {
    await render(
      <ProductQuickView
        product={product({ availability: { inStock: false, availabilityBand: null } })}
        onClose={jest.fn()}
      />,
    );

    // On the picture's stock label and on the button itself.
    expect(screen.getAllByText('Out of stock').length).toBeGreaterThanOrEqual(1);
    await fireEvent.press(screen.getByTestId('quick-view-add'));
    expect(mockAdd).not.toHaveBeenCalled();
    expect(screen.getByTestId('quick-view-sold-out-help')).toBeTruthy();
    // Saving it for later is still offered.
    expect(screen.getByTestId('quick-view-save')).toBeTruthy();
  });

  it('sends nothing while an add is already on its way', async () => {
    mockAddToCart.isPending = true;
    await render(<ProductQuickView product={product()} onClose={jest.fn()} />);

    await fireEvent.press(screen.getByTestId('quick-view-add'));
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('shows the server’s refusal as it was given', async () => {
    mockAddToCart.error = new ApiError({ message: 'Only 1 left in stock.', status: 409 });
    await render(<ProductQuickView product={product()} onClose={jest.fn()} />);
    expect(screen.getByTestId('quick-view-error').props.children).toBe('Only 1 left in stock.');
  });

  it('signed out: adding closes the sheet and goes to sign in — nothing is sent', async () => {
    mockAuth.isAuthenticated = false;
    const onClose = jest.fn();
    await render(<ProductQuickView product={product()} onClose={onClose} />);

    await fireEvent.press(screen.getByTestId('quick-view-add'));

    expect(mockAdd).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(auth)/login', params: { next: '/product/p1' } });
  });

  it('a product sold only wholesale has no cart button here', async () => {
    await render(<ProductQuickView product={product({ b2c: null })} onClose={jest.fn()} />);
    expect(screen.queryByTestId('quick-view-add')).toBeNull();
  });

  it('"View details" closes the sheet and opens the product', async () => {
    const onClose = jest.fn();
    await render(<ProductQuickView product={product()} onClose={onClose} />);

    await fireEvent.press(screen.getByTestId('quick-view-details'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/product/p1');
  });
});

/* ========================================================================== */

describe('UX-24 — Retail | Wholesale on Home (ShoppingMode.jsx)', () => {
  it('is shown to a signed-in account, whatever its roles — the website’s rule', async () => {
    mockAuth.user.roles = ['CUSTOMER'];
    await render(<ShoppingModeEntry />);

    expect(screen.getByTestId('home-shopping-mode')).toBeTruthy();
    expect(screen.getByText('Retail')).toBeTruthy();
    expect(screen.getByText('Wholesale')).toBeTruthy();
    expect(WHOLESALE_TAGLINE).toBe('Bulk pricing • RFQ • Negotiation');
    // Compact: the tagline is not drawn, but a screen reader is still told it.
    expect(screen.queryByText(WHOLESALE_TAGLINE)).toBeNull();
    expect(screen.getByTestId('home-mode-wholesale').props.accessibilityHint).toContain(WHOLESALE_TAGLINE);
  });

  it('is not shown to a signed-out visitor', async () => {
    mockAuth.isAuthenticated = false;
    await render(<ShoppingModeEntry />);
    expect(screen.queryByTestId('home-shopping-mode')).toBeNull();
  });

  it('Wholesale goes to the wholesale side’s existing home', async () => {
    await render(<ShoppingModeEntry />);
    await fireEvent.press(screen.getByTestId('home-mode-wholesale'));
    expect(mockPush).toHaveBeenCalledWith('/b2b');
  });

  it('Retail is where you are: it is marked current and goes nowhere', async () => {
    await render(<ShoppingModeEntry />);

    const retail = screen.getByTestId('home-mode-retail');
    expect(retail.props.accessibilityState).toMatchObject({ selected: true });
    expect(retail.props.onPress).toBeUndefined();
    await fireEvent.press(retail);
    expect(mockPush).not.toHaveBeenCalled();
  });
});
