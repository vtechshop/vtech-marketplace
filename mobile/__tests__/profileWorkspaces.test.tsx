import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import * as Clipboard from 'expo-clipboard';

/**
 * ==========================================================================
 *  PROFILE, LED BY THE ACCOUNT'S WORKSPACE
 * ==========================================================================
 *
 * The workspaces Profile leads with, and the website's rule for each
 * (`components/layout/Navbar.jsx` WORKSPACE_LINKS):
 *
 *   Console       `admin:panel:access`
 *   Seller        `GET /vendor/me` says the account is a seller
 *   Earnings      `settlement:read:own` AND a seller
 *   Procurement   `b2b:quote:request`
 *   Affiliate     `GET /affiliate/me` says the account is registered
 *
 * in that order, the first with its shortcuts. These run the real screen and
 * the real role hooks against a stand-in server, and check both what is drawn
 * and which requests were made — an ordinary customer asks for none of the
 * workspace summaries. (Shopping data comes from stand-in hooks; it has its
 * own tests.)
 */
const mockPush = jest.fn();
const mockSignOut = jest.fn(async () => undefined);
const mockAuth: { user: Record<string, unknown> | null; isAuthenticated: boolean } = { user: null, isAuthenticated: true };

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
  useAuth: () => ({ ...mockAuth, signOut: mockSignOut, refreshProfile: jest.fn(async () => undefined) }),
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
import { setAccessToken } from '../src/api/client';
import ProfileScreen from '../app/(tabs)/profile';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

const ADMIN_SUMMARY = {
  generatedAt: '2026-10-15T04:00:00.000Z',
  people: { users: 11, activeUsers: 10, suspendedUsers: 0, sellers: 5, approvedSellers: 2, suspendedSellers: 0 },
  catalogue: { products: 13, publishedProducts: 10, outOfStockProducts: 0, suspendedProducts: 0 },
  commerce: { orders: 4, b2cOrders: 3, b2bOrders: 1, refundRequested: 1, failedPayments: 0 },
  procurement: { openDisputes: 0, disputesUnderReview: 0 },
  growth: { affiliates: 2, activeAffiliates: 1, campaigns: 0, activeCampaigns: 0 },
  actionRequired: { sellers: 2, products: 3, disputes: 1, campaigns: 0, affiliates: 0, payouts: 0 },
};

let server: {
  requests: string[];
  isSeller: boolean;
  affiliateRegistered: boolean;
  /** The application's status, when registered. ACTIVE unless a test says otherwise. */
  affiliateStatus?: string;
  rfqCounts: Record<string, number>;
};

const SELLER = {
  id: 's1',
  businessName: 'Audit Vendor A Industries',
  sellerType: 'MANUFACTURER',
  sellingChannels: ['B2C', 'B2B'],
  status: 'APPROVED',
  canSell: true,
};

const AFFILIATE = {
  id: 'a1',
  displayName: 'Anita Link',
  referralCode: 'EETESTWY',
  referralUrl: 'https://shop.example/r/EETESTWY',
  status: 'ACTIVE',
  clickCount: 4,
  codeLocked: false,
  stats: { referrals: 2, conversions: 1, pendingAmount: 100, approvedAmount: 200, payableAmount: 34500, paidAmount: 0, reversedAmount: 0 },
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, meta?: unknown) => json(200, { success: true, message: 'ok', data, meta });

const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(path);
  switch (path) {
    case '/admin/dashboard':
      return ok({ summary: ADMIN_SUMMARY });
    case '/vendor/me':
      return ok(server.isSeller ? { isSeller: true, seller: SELLER } : { isSeller: false, seller: null });
    case '/vendor/dashboard':
      return ok({ seller: SELLER, onboarding: {}, actionRequired: [] });
    case '/vendor/settlements/balance':
      return ok({ balance: { available: 125000 } });
    case '/vendor/products':
      return ok([], { pagination: { total: 5 } });
    case '/vendor/inventory':
      return ok([], { pagination: { total: 1 } });
    case '/customer/b2b/rfqs/summary':
      return ok({ counts: server.rfqCounts });
    case '/affiliate/me':
      return ok(
        server.affiliateRegistered
          ? { isRegistered: true, affiliate: { ...AFFILIATE, status: server.affiliateStatus ?? AFFILIATE.status } }
          : { isRegistered: false, affiliate: null },
      );
    case '/affiliate/dashboard':
      return ok({ affiliate: AFFILIATE, effectiveRateBasisPoints: 500, recentReferrals: [], recentCommissions: [] });
    default:
      return json(404, { success: false, message: `no route for ${path}` });
  }
};

/* ------------------------------------------------------------------ accounts */

const CUSTOMER = ['order:read:own', 'b2b:catalog:read'];
const B2B = [...CUSTOMER, 'b2b:quote:request'];
const SELLER_PERMS = ['seller:profile:manage', 'catalog:manage', 'inventory:read', 'settlement:read:own', 'commission:read:own', 'payout:read:own', 'b2b:catalog:read'];
const AFFILIATE_PERMS = [...CUSTOMER, 'commission:read:own', 'payout:read:own'];
const ADMIN = [
  'admin:panel:access',
  'user:read:any',
  'seller:approve',
  'product:approve',
  'order:read:any',
  'b2b:quote:request',
  'seller:profile:manage',
  'settlement:read:own',
  'commission:read:own',
  'b2b:catalog:read',
];

const signIn = (roles: string[], permissions: string[]) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', lastName: 'Admin', email: 'someone@example.com', roles, permissions };
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockSignOut.mockClear();
  (Clipboard.setStringAsync as jest.Mock).mockClear();
  mockAuth.isAuthenticated = true;
  server = { requests: [], isSeller: false, affiliateRegistered: false, rfqCounts: { action: 0, waiting: 0, negotiating: 0, accepted: 0 } };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

const mount = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <ProfileScreen />
    </QueryClientProvider>,
  );
};
const asked = (path: string) => server.requests.includes(path);

/** The workspace cards, in the order they are drawn. */
function workspaceOrder(): string[] {
  const found: string[] = [];
  const walk = (node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null) => {
    if (!node || typeof node === 'string') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const id = (node.props as { testID?: string }).testID;
    if (id && /^profile-(admin|seller|b2b|affiliate)-card$/.test(id)) found.push(id);
    (node.children ?? []).forEach((child) => walk(child as ReactTestRendererJSON));
  };
  walk(screen.toJSON() as ReactTestRendererJSON);
  return found;
}

/* ========================================================================== */

describe('a customer', () => {
  it('sees a shopping-first Profile — shortcuts with who they are, no workspace — and asks for no workspace summary', async () => {
    signIn(['CUSTOMER'], CUSTOMER);
    await mount();

    expect(screen.getByTestId('profile-account')).toBeTruthy();
    expect(screen.getByTestId('profile-orders')).toBeTruthy();
    expect(screen.getByTestId('profile-addresses')).toBeTruthy();
    expect(screen.getByTestId('profile-recent-orders')).toBeTruthy();
    expect(screen.queryByTestId('profile-workspaces')).toBeNull();
    // Owner's rule: a Customer is shown no Sell invitation (selling starts from
    // Create Account or the onboarding screen) and no affiliate one.
    expect(screen.queryByTestId('profile-sell')).toBeNull();
    // Nobody is invited to join: applying is on Create Account only.
    expect(screen.queryByTestId('profile-affiliate')).toBeNull();
    expect(screen.queryByTestId('profile-affiliate-application')).toBeNull();

    // `/affiliate/me` IS asked, for every signed-in account: an applicant holds
    // no affiliate permission and still needs the way back to their application.
    for (const path of ['/admin/dashboard', '/vendor/me', '/affiliate/dashboard', '/customer/b2b/rfqs/summary']) {
      expect(asked(path)).toBe(false);
    }
  });

  it('keeps every account row, help, the permission list and Sign out', async () => {
    signIn(['CUSTOMER'], CUSTOMER);
    await mount();
    for (const id of ['profile-details', 'profile-security', 'profile-notifications', 'profile-notification-settings', 'profile-help-contact', 'profile-access-toggle', 'sign-out', 'profile-mode-retail', 'profile-mode-wholesale']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    await fireEvent.press(screen.getByTestId('profile-details'));
    expect(mockPush).toHaveBeenCalledWith('/account/profile');
    await fireEvent.press(screen.getByTestId('sign-out'));
    expect(mockSignOut).toHaveBeenCalled();
  });
});

describe('an administrator — `admin:panel:access`', () => {
  it('sees the console card FIRST, with the server’s queues, and opens the full console', async () => {
    signIn(['ADMIN'], ADMIN);
    await mount();

    await waitFor(() => expect(screen.getByTestId('profile-admin-card-title').props.children).toBe('3 queues need you'));
    expect(workspaceOrder()[0]).toBe('profile-admin-card');
    expect(screen.getByTestId('profile-admin-queue-sellers')).toBeTruthy();
    expect(screen.getByTestId('profile-admin-queue-products')).toBeTruthy();
    // A queue this admin may not open keeps its count but is not a link.
    expect(screen.getByTestId('profile-admin-queue-disputes')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-workspace-ADMIN'));
    expect(mockPush).toHaveBeenCalledWith('/admin');
  });

  it('the snapshot and quick actions are the console’s own figures, filtered by permission', async () => {
    signIn(['ADMIN'], ADMIN);
    await mount();
    await waitFor(() => expect(screen.getByTestId('profile-admin-kpi-users-value').props.children).toBe('11'));
    expect(screen.getByTestId('profile-admin-kpi-orders-value').props.children).toBe('4');
    expect(screen.getByTestId('profile-admin-health').props.accessibilityLabel ?? '').toBeDefined();

    expect(screen.getByTestId('profile-admin-action-sellers')).toBeTruthy();
    // No `dispute:manage`, no `sponsorship:moderate`: those ways in are not offered.
    expect(screen.queryByTestId('profile-admin-action-disputes')).toBeNull();
    expect(screen.queryByTestId('profile-admin-action-ads')).toBeNull();
  });

  it('console sections follow the website’s groups and the account’s permissions', async () => {
    signIn(['ADMIN'], ADMIN);
    await mount();
    await waitFor(() => expect(screen.getByTestId('profile-admin-sections')).toBeTruthy());

    // Marketplace is open; only the screens this admin may open are listed.
    expect(screen.getByTestId('profile-admin-nav-users')).toBeTruthy();
    expect(screen.getByTestId('profile-admin-nav-orders')).toBeTruthy();
    expect(screen.queryByTestId('profile-admin-nav-categories')).toBeNull();
    // A group with nothing this admin may open does not appear.
    expect(screen.queryByTestId('profile-admin-group-system')).toBeNull();

    await fireEvent.press(screen.getByTestId('profile-admin-nav-users'));
    expect(mockPush).toHaveBeenCalledWith('/admin/users');
  });

  it('an administrator also holds `b2b:quote:request`, so Procurement follows the console — as in the website’s menu', async () => {
    signIn(['ADMIN'], ADMIN);
    await mount();
    await waitFor(() => expect(screen.getByTestId('profile-b2b-card')).toBeTruthy());
    expect(workspaceOrder()).toEqual(['profile-admin-card', 'profile-b2b-card']);
    // Only the first workspace carries its shortcuts.
    expect(screen.queryByTestId('profile-b2b-actions')).toBeNull();
  });

  it('an account without `admin:panel:access` is not shown the console and never asks for it', async () => {
    signIn(['ADMIN'], ADMIN.filter((permission) => permission !== 'admin:panel:access'));
    await mount();
    expect(screen.queryByTestId('profile-admin-card')).toBeNull();
    expect(asked('/admin/dashboard')).toBe(false);
  });
});

describe('a seller — `GET /vendor/me` says so', () => {
  it('sees the seller card first, with Earnings, the balance and the catalogue figures', async () => {
    server.isSeller = true;
    signIn(['VENDOR'], SELLER_PERMS);
    await mount();

    await waitFor(() => expect(screen.getByTestId('profile-seller-card')).toBeTruthy());
    expect(workspaceOrder()[0]).toBe('profile-seller-card');
    expect(screen.getByText('Audit Vendor A Industries')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('profile-seller-kpi-products-value').props.children).toBe('5'));
    expect(screen.getByTestId('profile-seller-balance-amount')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-seller-earnings'));
    expect(mockPush).toHaveBeenCalledWith('/vendor/settlements');
    await fireEvent.press(screen.getByTestId('profile-workspace-VENDOR'));
    expect(mockPush).toHaveBeenCalledWith('/vendor');
    // A seller is not offered "Sell on Khirana Mart".
    expect(screen.queryByTestId('profile-sell')).toBeNull();
  });

  it('Earnings needs `settlement:read:own`: without it, no Earnings and no balance is asked for', async () => {
    server.isSeller = true;
    signIn(['VENDOR'], SELLER_PERMS.filter((permission) => permission !== 'settlement:read:own'));
    await mount();
    await waitFor(() => expect(screen.getByTestId('profile-seller-card')).toBeTruthy());

    expect(screen.queryByTestId('profile-seller-earnings')).toBeNull();
    expect(screen.queryByTestId('profile-seller-action-earnings')).toBeNull();
    expect(asked('/vendor/settlements/balance')).toBe(false);
  });

  it('`seller:profile:manage` but not a seller: no seller card, and "Sell on Khirana Mart" is offered', async () => {
    server.isSeller = false;
    signIn(['VENDOR'], SELLER_PERMS);
    await mount();
    await waitFor(() => expect(asked('/vendor/me')).toBe(true));
    // The way into the seller workspace once `/vendor/me` has answered "no shop
    // yet" — a Vendor account's own, not an invitation.
    await waitFor(() => expect(screen.getByTestId('profile-sell')).toBeTruthy());
    expect(screen.queryByTestId('profile-seller-card')).toBeNull();
  });
});

describe('a business buyer — `b2b:quote:request`', () => {
  it('sees Procurement first, with the server’s counts, and the ways into wholesale', async () => {
    server.rfqCounts = { action: 1, waiting: 2, negotiating: 0, accepted: 0 };
    signIn(['CUSTOMER', 'B2B_BUYER'], B2B);
    await mount();

    await waitFor(() => expect(screen.getByTestId('profile-b2b-card-title').props.children).toBe('1 request needs your action'));
    expect(workspaceOrder()).toEqual(['profile-b2b-card']);
    expect(screen.getByTestId('profile-b2b-actions')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('profile-b2b-count-waiting'));
    expect(mockPush).toHaveBeenCalledWith('/b2b/rfqs?view=waiting');
    await fireEvent.press(screen.getByTestId('profile-b2b-request-quote'));
    expect(mockPush).toHaveBeenCalledWith('/b2b/rfq/new');
    await fireEvent.press(screen.getByTestId('profile-workspace-B2B_BUYER'));
    expect(mockPush).toHaveBeenCalledWith('/b2b');
    expect(asked('/admin/dashboard')).toBe(false);
    expect(asked('/vendor/me')).toBe(false);
  });

  it('without `b2b:quote:request` there is no Procurement card, and the summary is never asked for', async () => {
    signIn(['CUSTOMER'], CUSTOMER);
    await mount();
    expect(screen.queryByTestId('profile-b2b-card')).toBeNull();
    expect(asked('/customer/b2b/rfqs/summary')).toBe(false);
  });
});

describe('an affiliate — `GET /affiliate/me` says registered', () => {
  it('sees what is cleared to pay, the link with Copy and Share, and the ways into the programme', async () => {
    server.affiliateRegistered = true;
    signIn(['CUSTOMER', 'AFFILIATE'], AFFILIATE_PERMS);
    await mount();

    await waitFor(() => expect(screen.getByTestId('profile-affiliate-card')).toBeTruthy());
    expect(workspaceOrder()).toEqual(['profile-affiliate-card']);
    expect(screen.getByTestId('profile-referral-code').props.children).toBe('EETESTWY');
    expect(screen.getByTestId('profile-referral-stats').props.children).toBe('4 visits · 2 referred · 1 converted');

    await fireEvent.press(screen.getByTestId('profile-copy-referral'));
    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith('https://shop.example/r/EETESTWY'));
    expect(screen.getByTestId('profile-affiliate-actions')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('profile-workspace-AFFILIATE'));
    expect(mockPush).toHaveBeenCalledWith('/affiliate');
    // A registered affiliate is not offered the programme again.
    expect(screen.queryByTestId('profile-affiliate')).toBeNull();
  });

  it('an APPLICANT (pending, no role) sees the application and its status — no workspace, no earnings asked for', async () => {
    server.affiliateRegistered = true;
    server.affiliateStatus = 'PENDING';
    signIn(['CUSTOMER'], CUSTOMER);
    await mount();

    await waitFor(() => expect(screen.getByTestId('profile-affiliate-application')).toBeTruthy());
    expect(screen.getByText('Awaiting approval')).toBeTruthy();
    expect(screen.queryByTestId('profile-affiliate-card')).toBeNull();
    expect(screen.queryByTestId('profile-referral-code')).toBeNull();
    expect(asked('/affiliate/dashboard')).toBe(false);

    await fireEvent.press(screen.getByTestId('profile-affiliate-application'));
    expect(mockPush).toHaveBeenCalledWith('/affiliate');
  });

  it('not registered: no affiliate card, and no invitation to join', async () => {
    server.affiliateRegistered = false;
    signIn(['CUSTOMER'], AFFILIATE_PERMS);
    await mount();
    await waitFor(() => expect(asked('/affiliate/me')).toBe(true));
    expect(screen.queryByTestId('profile-affiliate-card')).toBeNull();
    expect(screen.queryByTestId('profile-affiliate')).toBeNull();
    expect(screen.queryByTestId('profile-affiliate-application')).toBeNull();
    expect(asked('/affiliate/dashboard')).toBe(false);
  });
});

describe('an account with several workspaces', () => {
  it('leads with them in the website’s order — console, seller, procurement, affiliate — the first with its shortcuts', async () => {
    server.isSeller = true;
    server.affiliateRegistered = true;
    signIn(['ADMIN', 'VENDOR', 'B2B_BUYER', 'AFFILIATE'], [...new Set([...ADMIN, ...SELLER_PERMS, ...B2B, ...AFFILIATE_PERMS])]);
    await mount();

    await waitFor(() =>
      expect(workspaceOrder()).toEqual(['profile-admin-card', 'profile-seller-card', 'profile-b2b-card', 'profile-affiliate-card']),
    );
    expect(screen.getByTestId('profile-admin-sections')).toBeTruthy();
    expect(screen.queryByTestId('profile-seller-actions')).toBeNull();
    expect(screen.queryByTestId('profile-b2b-actions')).toBeNull();
    expect(screen.queryByTestId('profile-affiliate-actions')).toBeNull();
    // Shopping stays, under the workspaces.
    expect(screen.getByTestId('profile-your-shopping')).toBeTruthy();
    expect(screen.getByTestId('profile-orders')).toBeTruthy();
    expect(screen.getByTestId('profile-addresses')).toBeTruthy();
  });
});
