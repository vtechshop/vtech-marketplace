import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';

/**
 * ==========================================================================
 *  WHICH WORKSPACES AN ACCOUNT SEES — on Profile, and at a screen's address
 * ==========================================================================
 *
 * The owner's rules, on the real Profile screen and the real seller and
 * affiliate stack layouts, against a stand-in server:
 *
 *   Vendor      seller card; NEVER an affiliate card, tile or row — also not
 *               with an old affiliate application
 *   Affiliate   affiliate card; never the seller card or a Sell tile
 *   Customer    no workspace, no Sell tile, no affiliate tile
 *   Applicant   a status row in the Account section, no workspace
 *   B2B buyer   Procurement only
 *   Legacy Vendor + Affiliate   the seller card only; the affiliate screens
 *               show the administrator-review notice and ask for no affiliate data
 *
 * and the two refusals at the address: an Affiliate opening a seller screen,
 * a Vendor opening an affiliate screen. The rule itself, and its parity with
 * the website, is `workspaceAccess.test.ts`.
 */
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockAuth: { user: Record<string, unknown> | null; isAuthenticated: boolean } = { user: null, isAuthenticated: true };
let mockSegments: string[] = ['(tabs)', 'profile'];

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react');
  const { Text: RNText } = jest.requireActual('react-native');
  const Stack = Object.assign(() => ReactLib.createElement(RNText, { testID: 'stack' }, 'stack'), { Screen: () => null });
  return {
    Stack,
    Redirect: ({ href }: { href: string }) => ReactLib.createElement(RNText, { testID: 'redirect' }, href),
    useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
    router: { replace: jest.fn() },
    usePathname: () => '/profile',
    useSegments: () => mockSegments,
  };
});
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
import { setAccessToken } from '../src/api/client';
import ProfileScreen from '../app/(tabs)/profile';
import VendorLayout from '../app/vendor/_layout';
import AffiliateLayout from '../app/affiliate/_layout';
import { WORKSPACE_GUARD_MESSAGES } from '../src/lib/accountType';
/* eslint-enable import/first */

jest.setTimeout(30_000);

/* ------------------------------------------------------------------ the stand-in server */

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

let server: { requests: string[]; isSeller: boolean; affiliateStatus: string | null };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const ok = (data: unknown, meta?: unknown) => json(200, { success: true, message: 'ok', data, meta });

const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(path);
  switch (path) {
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
      return ok({ counts: { action: 0, waiting: 0, negotiating: 0, accepted: 0 } });
    case '/affiliate/me':
      return ok(
        server.affiliateStatus
          ? { isRegistered: true, affiliate: { ...AFFILIATE, status: server.affiliateStatus } }
          : { isRegistered: false, affiliate: null },
      );
    case '/affiliate/dashboard':
      return ok({ affiliate: AFFILIATE, effectiveRateBasisPoints: 500, recentReferrals: [], recentCommissions: [] });
    default:
      return json(404, { success: false, message: `no route for ${path}` });
  }
};

/* ------------------------------------------------------------------ accounts */

const SHOP = ['order:read:own', 'payment:initiate', 'b2b:catalog:read'];
const SELLER_PERMS = [...SHOP, 'seller:profile:manage', 'catalog:manage', 'inventory:read', 'settlement:read:own'];
const AFFILIATE_PERMS = [...SHOP, 'commission:read:own', 'payout:read:own'];
const B2B_PERMS = [...SHOP, 'b2b:quote:request'];

const signIn = (roles: string[], permissions: string[], extra: Record<string, unknown> = {}) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', lastName: 'Rao', email: 'someone@example.com', roles, permissions, ...extra };
};
const asVendor = () => signIn(['CUSTOMER', 'VENDOR'], SELLER_PERMS);
const asAffiliate = () => signIn(['CUSTOMER', 'AFFILIATE'], AFFILIATE_PERMS);
const asCustomer = () => signIn(['CUSTOMER'], SHOP);
const asB2B = () => signIn(['CUSTOMER', 'B2B_BUYER'], B2B_PERMS);
const asLegacy = () =>
  signIn(['CUSTOMER', 'AFFILIATE', 'VENDOR'], [...SELLER_PERMS, ...AFFILIATE_PERMS], { accountType: 'VENDOR', roleConflict: true });

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockAuth.isAuthenticated = true;
  mockSegments = ['(tabs)', 'profile'];
  server = { requests: [], isSeller: false, affiliateStatus: null };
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

const mount = async (element: React.ReactElement) => {
  view = await render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
};
const asked = (path: string) => server.requests.includes(path);
/** Let every request the screen made be answered. */
const settle = async () => {
  await waitFor(() => expect(client.isFetching()).toBe(0));
};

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

/** Nothing on Profile that leads into the affiliate programme. */
function expectNoAffiliateEntry() {
  expect(screen.queryByTestId('profile-affiliate-card')).toBeNull();
  expect(screen.queryByTestId('profile-workspace-AFFILIATE')).toBeNull();
  expect(screen.queryByTestId('profile-affiliate-application')).toBeNull();
  expect(screen.queryByText('Affiliate application')).toBeNull();
}

/* ========================================================================== *
 * Profile
 * ========================================================================== */

describe('Profile: a Vendor', () => {
  it.each(['PENDING', 'REJECTED', 'CLOSED', 'SUSPENDED'])(
    'with an old %s affiliate application sees the seller card and nothing affiliate',
    async (status) => {
      server.isSeller = true;
      server.affiliateStatus = status;
      asVendor();
      await mount(<ProfileScreen />);

      await waitFor(() => expect(screen.getByTestId('profile-seller-card')).toBeTruthy());
      await settle();
      expect(workspaceOrder()).toEqual(['profile-seller-card']);
      expectNoAffiliateEntry();
      expect(screen.queryByTestId('profile-sell')).toBeNull();
      expect(asked('/affiliate/dashboard')).toBe(false);
    },
  );
});

describe('Profile: an Affiliate', () => {
  it('sees the affiliate card, and no seller card and no Sell tile', async () => {
    server.affiliateStatus = 'ACTIVE';
    asAffiliate();
    await mount(<ProfileScreen />);

    await waitFor(() => expect(screen.getByTestId('profile-affiliate-card')).toBeTruthy());
    await settle();
    expect(workspaceOrder()).toEqual(['profile-affiliate-card']);
    expect(screen.queryByTestId('profile-seller-card')).toBeNull();
    expect(screen.queryByTestId('profile-sell')).toBeNull();
    expect(screen.queryByText(/Sell on/)).toBeNull();
  });
});

describe('Profile: a Customer', () => {
  it('sees no workspace, no Sell tile and no affiliate tile or row', async () => {
    asCustomer();
    await mount(<ProfileScreen />);
    await waitFor(() => expect(asked('/affiliate/me')).toBe(true));
    await settle();

    expect(screen.queryByTestId('profile-workspaces')).toBeNull();
    expect(screen.queryByTestId('profile-sell')).toBeNull();
    expect(screen.queryByText(/Sell on/)).toBeNull();
    expectNoAffiliateEntry();
  });

  it.each([
    ['PENDING', 'Awaiting approval'],
    ['REJECTED', 'Not approved'],
    ['CLOSED', 'Closed'],
  ])('an applicant (%s) gets a status row in Account, and no workspace or tile', async (status, label) => {
    server.affiliateStatus = status;
    asCustomer();
    await mount(<ProfileScreen />);

    const row = await screen.findByTestId('profile-affiliate-application');
    expect(row).toHaveTextContent(/Affiliate application/);
    expect(row).toHaveTextContent(new RegExp(label));
    expect(screen.queryByTestId('profile-workspaces')).toBeNull();
    expect(screen.queryByTestId('profile-affiliate-card')).toBeNull();
    expect(screen.queryByTestId('profile-sell')).toBeNull();

    await fireEvent.press(row);
    expect(mockPush).toHaveBeenCalledWith('/affiliate');
  });
});

describe('Profile: a Business buyer', () => {
  it('sees Procurement only — no Sell tile, no seller or affiliate card', async () => {
    asB2B();
    await mount(<ProfileScreen />);
    await waitFor(() => expect(screen.getByTestId('profile-b2b-card')).toBeTruthy());
    await settle();

    expect(workspaceOrder()).toEqual(['profile-b2b-card']);
    expect(screen.queryByTestId('profile-sell')).toBeNull();
    expectNoAffiliateEntry();
  });
});

describe('Profile: a Vendor with approved B2B buying', () => {
  it('keeps Procurement beside the seller card, and still nothing affiliate', async () => {
    server.isSeller = true;
    signIn(['CUSTOMER', 'B2B_BUYER', 'VENDOR'], [...SELLER_PERMS, 'b2b:quote:request']);
    await mount(<ProfileScreen />);
    await waitFor(() => expect(screen.getByTestId('profile-seller-card')).toBeTruthy());
    await settle();

    expect(workspaceOrder()).toEqual(['profile-seller-card', 'profile-b2b-card']);
    expectNoAffiliateEntry();
  });
});

describe('Profile: a legacy Vendor + Affiliate account', () => {
  it('sees the seller card only, and asks for no affiliate figures', async () => {
    server.isSeller = true;
    server.affiliateStatus = 'ACTIVE';
    asLegacy();
    await mount(<ProfileScreen />);
    await waitFor(() => expect(screen.getByTestId('profile-seller-card')).toBeTruthy());
    await settle();

    expect(workspaceOrder()).toEqual(['profile-seller-card']);
    expectNoAffiliateEntry();
    expect(asked('/affiliate/dashboard')).toBe(false);
  });
});

/* ========================================================================== *
 * The seller screens' address
 * ========================================================================== */

describe('vendor/* at its address', () => {
  it('an Affiliate account sees the refusal, not the seller screens or the application', async () => {
    mockSegments = ['vendor', 'onboarding'];
    server.affiliateStatus = 'ACTIVE';
    asAffiliate();
    await mount(<VendorLayout />);

    expect(await screen.findByTestId('workspace-guard-AFFILIATE_CANNOT_SELL')).toHaveTextContent(
      "This is an affiliate account. An affiliate account can't also register as a seller.",
    );
    expect(screen.queryByTestId('stack')).toBeNull();
    expect(screen.queryByTestId('redirect')).toBeNull();

    await fireEvent.press(screen.getByTestId('workspace-guard-back'));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/profile');
  });

  it('an affiliate applicant awaiting approval sees the refusal too', async () => {
    mockSegments = ['vendor', 'onboarding'];
    server.affiliateStatus = 'PENDING';
    asCustomer();
    await mount(<VendorLayout />);

    expect(await screen.findByTestId('workspace-guard-AFFILIATE_CANNOT_SELL')).toBeTruthy();
    expect(screen.queryByTestId('stack')).toBeNull();
  });

  it.each(['REJECTED', 'CLOSED'])('a %s affiliate application does not stop the seller application (as on the server)', async (status) => {
    mockSegments = ['vendor', 'onboarding'];
    server.affiliateStatus = status;
    asCustomer();
    await mount(<VendorLayout />);

    expect(await screen.findByTestId('stack')).toBeTruthy();
    expect(screen.queryByTestId('workspace-guard')).toBeNull();
  });

  it('a customer with no affiliate record can still open the seller application', async () => {
    mockSegments = ['vendor', 'onboarding'];
    asCustomer();
    await mount(<VendorLayout />);

    expect(await screen.findByTestId('stack')).toBeTruthy();
    expect(screen.queryByTestId('workspace-guard')).toBeNull();
  });

  it('a Vendor opens the seller screens as before', async () => {
    mockSegments = ['vendor', 'products'];
    server.isSeller = true;
    asVendor();
    await mount(<VendorLayout />);

    expect(await screen.findByTestId('stack')).toBeTruthy();
    expect(screen.queryByTestId('workspace-guard')).toBeNull();
  });
});

/* ========================================================================== *
 * The affiliate screens' address
 * ========================================================================== */

describe('affiliate/* at its address', () => {
  it('a Vendor sees the refusal and no affiliate data is asked for', async () => {
    server.isSeller = true;
    server.affiliateStatus = 'CLOSED';
    asVendor();
    await mount(<AffiliateLayout />);

    expect(screen.getByTestId('workspace-guard-SELLER_CANNOT_AFFILIATE')).toHaveTextContent(
      "This is a seller account. A seller account can't also become an affiliate.",
    );
    expect(screen.queryByTestId('stack')).toBeNull();
    await settle();
    expect(asked('/affiliate/me')).toBe(false);
    expect(asked('/affiliate/dashboard')).toBe(false);
  });

  it('a legacy Vendor + Affiliate account sees the review notice, and no affiliate data or actions', async () => {
    server.isSeller = true;
    server.affiliateStatus = 'ACTIVE';
    asLegacy();
    await mount(<AffiliateLayout />);

    expect(screen.getByTestId('workspace-guard-ROLE_CONFLICT')).toHaveTextContent(WORKSPACE_GUARD_MESSAGES.ROLE_CONFLICT);
    expect(screen.getByTestId('workspace-guard-ROLE_CONFLICT')).toHaveTextContent(
      'This account is both a seller and an affiliate. An administrator will review it and keep one. Your affiliate commission history and any unpaid earnings are kept.',
    );
    expect(screen.queryByTestId('stack')).toBeNull();
    await settle();
    for (const path of ['/affiliate/me', '/affiliate/dashboard', '/affiliate/commissions', '/affiliate/payouts']) {
      expect(asked(path)).toBe(false);
    }
  });

  it('an Affiliate opens the affiliate screens as before', async () => {
    server.affiliateStatus = 'ACTIVE';
    asAffiliate();
    await mount(<AffiliateLayout />);
    expect(screen.getByTestId('stack')).toBeTruthy();
    expect(screen.queryByTestId('workspace-guard')).toBeNull();
  });

  it('an applicant opens their own application status', async () => {
    server.affiliateStatus = 'PENDING';
    asCustomer();
    await mount(<AffiliateLayout />);
    expect(await screen.findByTestId('stack')).toBeTruthy();
    expect(screen.queryByTestId('workspace-guard')).toBeNull();
  });

  it('a customer with no affiliate record reaches the existing "no affiliate account" screen', async () => {
    asCustomer();
    await mount(<AffiliateLayout />);
    expect(await screen.findByTestId('stack')).toBeTruthy();
    expect(screen.queryByTestId('workspace-guard')).toBeNull();
  });
});
