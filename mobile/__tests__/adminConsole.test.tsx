import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';

/**
 * ==========================================================================
 *  THE PLATFORM CONSOLE, AS A CONTROL CENTRE
 * ==========================================================================
 *
 * The real console screen and the real dashboard hook against a stand-in
 * server: one request, `GET /admin/dashboard`, read into the overview band,
 * the queues, health, the snapshot, quick actions, the operations hubs, the
 * money centre and the console's navigation — and, on every other console
 * screen, the "Console" sheet.
 *
 * What an account may open decides what is a link and what is listed. That is
 * presentation only; these tests check the presentation, the server checks
 * the permission.
 */
const mockPush = jest.fn();
const mockRoute = { pathname: '/admin' };
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
    usePathname: () => mockRoute.pathname,
  };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminDashboardScreen from '../app/admin/index';
import { AdminConsoleButton, sectionForPath } from '../src/components/admin/console';

// The first test of this file also pays for loading the whole admin console;
// on a busy CI runner that alone can pass Jest's default 5 seconds.
jest.setTimeout(30_000);
/* eslint-enable import/first */

/* ------------------------------------------------------------------ the stand-in server */

const SUMMARY = {
  generatedAt: '2026-10-15T04:11:00.000Z',
  people: { users: 11, activeUsers: 10, suspendedUsers: 0, sellers: 5, approvedSellers: 2, suspendedSellers: 0, sellersAwaitingDocuments: 1 },
  catalogue: { products: 13, publishedProducts: 10, outOfStockProducts: 0, suspendedProducts: 0, lowStockProducts: 2 },
  commerce: {
    orders: 4, b2cOrders: 3, b2bOrders: 1, refundRequested: 1, failedPayments: 0, awaitingPayment: 1,
    awaitingFulfilment: 2, inTransit: 0, paidOrders: 3, refundedPayments: 0, cancelledOrders: 1,
  },
  procurement: { openDisputes: 0, disputesUnderReview: 0, resolvedDisputes: 3, openRfqs: 4, liveQuotations: 2 },
  growth: { affiliates: 2, activeAffiliates: 1, campaigns: 0, activeCampaigns: 0, pendingCommissions: 1, payableCommissions: 2 },
  finance: {
    seller: { held: 50000, payable: 125000, processing: 0, paid: 300000 },
    platform: { grossSettled: 900000, feesEarned: 45000, reversed: 0 },
    affiliate: { approved: 2000, payable: 34500, paid: 0, reversed: 0 },
    payouts: { SELLER: { failed: 1 }, AFFILIATE: { failed: 0 } },
    reconciliationExceptions: 0,
  },
  actionRequired: { sellers: 2, products: 3, disputes: 1, campaigns: 0, businessBuyers: 0, affiliates: 0, payouts: 0 },
};

const CLEAR = {
  ...SUMMARY,
  commerce: { ...SUMMARY.commerce, refundRequested: 0 },
  actionRequired: { sellers: 0, products: 0, disputes: 0, campaigns: 0, businessBuyers: 0, affiliates: 0, payouts: 0 },
};

let server: { requests: string[]; summary: unknown; fail: boolean; hang: boolean };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(path);
  if (path !== '/admin/dashboard') return json(404, { success: false, message: `no route for ${path}` });
  if (server.hang) return new Promise(() => undefined);
  if (server.fail) return json(503, { success: false, message: 'The dashboard is busy. Try again shortly.' });
  return json(200, { success: true, message: 'ok', data: { summary: server.summary } });
};

/* ------------------------------------------------------------------ accounts */

const ALL = [
  'admin:panel:access', 'user:read:any', 'seller:approve', 'product:approve', 'category:manage', 'content:manage', 'inventory:manage',
  'order:read:any', 'b2b:read:any', 'dispute:manage', 'sponsorship:moderate', 'affiliate:read:any', 'payment:read:any',
  'settlement:read:any', 'payout:read:any', 'reconciliation:manage', 'notification:read:any',
  'notification:template:manage', 'audit:log:read', 'platform:settings:read',
];
/** A catalogue reviewer: the console, products and orders — nothing else. */
const REVIEWER = ['admin:panel:access', 'product:approve', 'order:read:any'];

const signIn = (permissions: string[]) => {
  mockAuth.user = { id: 'u1', firstName: 'Ava', lastName: 'Admin', fullName: 'Ava Admin', email: 'someone@example.com', roles: ['ADMIN'], permissions };
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  mockPush.mockClear();
  mockRoute.pathname = '/admin';
  server = { requests: [], summary: SUMMARY, fail: false, hang: false };
  signIn(ALL);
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

const mount = async (node: React.ReactElement = <AdminDashboardScreen />) => {
  view = await render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
};
const loaded = async () => {
  await mount();
  await screen.findByTestId('admin-headline');
};
const text = (id: string) => {
  const flat = (children: unknown): string =>
    Array.isArray(children) ? children.map(flat).join('') : typeof children === 'string' || typeof children === 'number' ? String(children) : '';
  return flat(screen.getByTestId(id).props.children);
};
const isLink = (id: string) => screen.getByTestId(id).props.accessibilityRole === 'link';

/** The testIDs matching a pattern, in the order they are drawn. */
function order(pattern: RegExp): string[] {
  const found: string[] = [];
  const walk = (node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null) => {
    if (!node || typeof node === 'string') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const id = (node.props as { testID?: string }).testID;
    if (id && pattern.test(id)) found.push(id);
    (node.children ?? []).forEach((child) => walk(child as ReactTestRendererJSON));
  };
  walk(screen.toJSON() as ReactTestRendererJSON);
  return found;
}

/* ========================================================================== */

describe('the overview band', () => {
  it('says who is signed in, how many queues wait, health, failed payouts and when it was counted — from one request', async () => {
    await loaded();

    expect(text('admin-operator')).toBe('Ava Admin · Admin');
    expect(text('admin-headline')).toBe('3 queues need you');
    expect(text('admin-counted-at')).toMatch(/^6 items waiting · counted live \d/);
    expect(screen.getByTestId('admin-health-chip').props.accessibilityLabel).toBe('Health: 3 of 4 checks clear');
    expect(screen.getByText('Payouts failed 1')).toBeTruthy();
    expect(screen.getByTestId('admin-refresh')).toBeTruthy();

    // One console request. The public feature switches are read too (SaaS S5:
    // the Stores link shows only while `stores` is on); that is not the console's.
    expect(server.requests.filter((path) => path !== '/platform/features')).toEqual(['/admin/dashboard']);
  });
});

describe('needs attention', () => {
  it('lays the seven queues out in order; a waiting queue the account may open is a link to it', async () => {
    await loaded();

    expect(order(/^admin-queue-[a-zA-Z]+$/)).toEqual([
      'admin-queue-sellers', 'admin-queue-products', 'admin-queue-disputes',
      'admin-queue-campaigns', 'admin-queue-businessBuyers', 'admin-queue-affiliates', 'admin-queue-payouts',
    ]);
    expect(text('admin-attention-status')).toBe('3 of 7 queues waiting');
    expect(text('admin-queue-sellers-count')).toBe('2');
    expect(screen.getByTestId('admin-queue-sellers').props.accessibilityLabel).toBe(
      'Seller applications: 2, waiting. Awaiting verification review',
    );
    expect(screen.getByTestId('admin-queue-campaigns').props.accessibilityLabel).toMatch(/^Sponsored campaigns: 0, clear\./);

    await fireEvent.press(screen.getByTestId('admin-queue-sellers'));
    expect(mockPush).toHaveBeenCalledWith('/admin/sellers');
  });

  it('keeps a waiting count it may not open, but not as a link', async () => {
    signIn(REVIEWER);
    await loaded();

    expect(text('admin-headline')).toBe('3 queues need you');
    expect(text('admin-counted-at')).toMatch(/^You can open 1 of them/);
    expect(isLink('admin-queue-products')).toBe(true);
    expect(isLink('admin-queue-sellers')).toBe(false);
    expect(screen.getByTestId('admin-queue-sellers').props.accessibilityLabel).toMatch(/You cannot open this queue$/);
    expect(screen.getAllByText('No access')).toHaveLength(2); // sellers and disputes

    await fireEvent.press(screen.getByTestId('admin-queue-sellers'));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('with every queue at zero, says nothing needs them — seven zero chips, no grid', async () => {
    server.summary = CLEAR;
    await loaded();

    expect(text('admin-headline')).toBe('All queues clear');
    expect(text('admin-counted-at')).toMatch(/^Nothing waiting · counted live/);
    expect(screen.getByText('Nothing needs you right now')).toBeTruthy();
    expect(screen.getByText('All 7 queues are at zero.')).toBeTruthy();
    expect(order(/^admin-queue-[a-zA-Z]+$/)).toHaveLength(7);
    expect(screen.queryByTestId('admin-queue-sellers-count')).toBeNull();
    expect(screen.getAllByText('0').length).toBeGreaterThanOrEqual(7);
  });
});

describe('platform health', () => {
  it('opens by itself when a check is flagged, flagged first, and closes on a tap', async () => {
    await loaded();

    expect(text('admin-health-summary')).toBe('Platform health · 3 of 4 clear');
    expect(text('admin-health-published')).toBe('10 of 13 products published');
    expect(screen.getByTestId('admin-health-toggle').props.accessibilityState).toEqual(expect.objectContaining({ expanded: true }));
    expect(order(/^admin-health-(catalogue|orders|accounts|disputes)$/)[0]).toBe('admin-health-orders');
    expect(screen.getByTestId('admin-health-orders').props.accessibilityLabel).toBe('Order exceptions: 1 refund requested');

    await fireEvent.press(screen.getByTestId('admin-health-toggle'));
    expect(screen.queryByTestId('admin-health-checks')).toBeNull();
  });

  it('stays one line when all four are clear, and opens to them', async () => {
    server.summary = CLEAR;
    await loaded();

    expect(text('admin-health-summary')).toBe('Platform health · 4 of 4 clear');
    expect(screen.queryByTestId('admin-health-checks')).toBeNull();
    await fireEvent.press(screen.getByTestId('admin-health-toggle'));
    expect(screen.getByTestId('admin-health-checks')).toBeTruthy();
    expect(order(/^admin-health-(catalogue|orders|accounts|disputes)$/)).toHaveLength(4);
  });
});

describe('the snapshot', () => {
  it('draws six figures; only those the account may open are links', async () => {
    signIn(REVIEWER);
    await loaded();

    expect(order(/^admin-kpi-[a-z]+$/)).toEqual([
      'admin-kpi-users', 'admin-kpi-sellers', 'admin-kpi-products', 'admin-kpi-orders', 'admin-kpi-affiliates', 'admin-kpi-campaigns',
    ]);
    expect(text('admin-kpi-users-value')).toBe('11');
    expect(isLink('admin-kpi-products')).toBe(true);
    expect(isLink('admin-kpi-orders')).toBe(true);
    for (const key of ['users', 'sellers', 'affiliates', 'campaigns']) expect(isLink(`admin-kpi-${key}`)).toBe(false);

    await fireEvent.press(screen.getByTestId('admin-kpi-users'));
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('admin-kpi-orders'));
    expect(mockPush).toHaveBeenCalledWith('/admin/orders');
  });
});

describe('quick actions', () => {
  it('offers eight, with what waits behind each, to a full administrator', async () => {
    await loaded();

    expect(order(/^admin-action-[a-z-]+(?<!-badge)$/)).toEqual([
      'admin-action-sellers', 'admin-action-products', 'admin-action-orders', 'admin-action-disputes',
      'admin-action-ads', 'admin-action-inventory', 'admin-action-settlements', 'admin-action-payouts',
    ]);
    expect(screen.getByTestId('admin-action-products-badge')).toBeTruthy();
    expect(screen.getByTestId('admin-action-products').props.accessibilityLabel).toBe('Review products, 3');
    expect(screen.queryByTestId('admin-action-orders-badge')).toBeNull();

    await fireEvent.press(screen.getByTestId('admin-action-disputes'));
    expect(mockPush).toHaveBeenCalledWith('/admin/disputes');
  });

  it('offers only the ones the account may open', async () => {
    signIn(REVIEWER);
    await loaded();
    expect(order(/^admin-action-[a-z-]+(?<!-badge)$/)).toEqual(['admin-action-products', 'admin-action-orders']);
  });
});

describe('operations', () => {
  it('shows one hub at a time, switched with the chips, keeping every figure', async () => {
    await loaded();

    expect(screen.getByTestId('admin-panel-orders')).toBeTruthy();
    expect(screen.getByLabelText('Awaiting dispatch: 2')).toBeTruthy();
    expect(screen.getByText('Payment verified')).toBeTruthy();
    expect(screen.queryByTestId('admin-panel-catalogue')).toBeNull();
    expect(screen.getByTestId('admin-ops-tab-orders').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));

    await fireEvent.press(screen.getByTestId('admin-ops-tab-catalogue'));
    expect(screen.queryByTestId('admin-panel-orders')).toBeNull();
    expect(screen.getByTestId('admin-panel-catalogue')).toBeTruthy();
    expect(screen.getByText('Low stock')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('admin-ops-tab-procurement'));
    expect(screen.getByText('Open RFQs')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('admin-ops-tab-people'));
    expect(screen.getByText('Awaiting documents')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('admin-ops-tab-growth'));
    expect(screen.getByText('Payable commissions')).toBeTruthy();
    expect(screen.getByTestId('admin-ops-tab-growth').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
  });
});

describe('the money centre', () => {
  it('shows three headline amounts and opens each ledger on a tap', async () => {
    await loaded();

    expect(screen.getByLabelText(/^Seller payable: ₹1,250\.00\. Claimable by sellers now$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Affiliate payable: ₹345\.00\./)).toBeTruthy();
    expect(screen.getByLabelText(/^Platform fees earned: ₹450\.00\./)).toBeTruthy();
    expect(screen.queryByTestId('admin-money-flow-seller-body')).toBeNull();
    expect(screen.getByText('1 payout failed')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('admin-money-flow-seller'));
    expect(screen.getByTestId('admin-money-flow-seller-body')).toBeTruthy();
    expect(screen.getByText('Inside the replacement window or hold period')).toBeTruthy();
    await fireEvent.press(within(screen.getByTestId('admin-money-flow-seller-body')).getByLabelText('Settlement'));
    expect(mockPush).toHaveBeenCalledWith('/admin/settlements');

    await fireEvent.press(screen.getByTestId('admin-money-flow-platform'));
    expect(screen.getByText('Gross settled')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('admin-money-flow-seller'));
    expect(screen.queryByTestId('admin-money-flow-seller-body')).toBeNull();
  });

  it('offers a ledger link only to an account that may open it', async () => {
    signIn(REVIEWER);
    await loaded();
    await fireEvent.press(screen.getByTestId('admin-money-flow-seller'));
    expect(screen.getByText('Inside the replacement window or hold period')).toBeTruthy();
    expect(within(screen.getByTestId('admin-money-flow-seller-body')).queryByLabelText('Settlement')).toBeNull();
  });
});

describe('console navigation', () => {
  it('lists the six groups, Marketplace open and the rest collapsed to a line', async () => {
    await loaded();

    expect(order(/^admin-hub-[a-z]+$/)).toEqual([
      'admin-hub-marketplace', 'admin-hub-commerce', 'admin-hub-money', 'admin-hub-operations', 'admin-hub-platform',
      'admin-hub-system',
    ]);
    expect(order(/^admin-nav-/)).toEqual([
      'admin-nav-users', 'admin-nav-sellers', 'admin-nav-products', 'admin-nav-categories', 'admin-nav-banners', 'admin-nav-inventory',
      'admin-nav-orders', 'admin-nav-replacements',
    ]);
    expect(text('admin-hub-commerce-summary')).toBe('B2B, Disputes, Ads, Ad spaces, Auctions, Ad creative, Affiliates');

    await fireEvent.press(screen.getByTestId('admin-hub-commerce-toggle'));
    expect(screen.getByTestId('admin-nav-ad-content')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('admin-nav-ad-content'));
    expect(mockPush).toHaveBeenCalledWith('/admin/ad-content');
  });

  it('lists only the sections the account may open, and drops a group left empty', async () => {
    signIn(REVIEWER);
    await loaded();

    expect(order(/^admin-hub-[a-z]+$/)).toEqual(['admin-hub-marketplace']);
    expect(order(/^admin-nav-/)).toEqual(['admin-nav-products', 'admin-nav-orders', 'admin-nav-replacements']);
    expect(screen.queryByTestId('admin-nav-users')).toBeNull();
  });

  it('opens the first group there is when Marketplace is not among them', async () => {
    signIn(['admin:panel:access', 'audit:log:read']);
    await loaded();
    expect(order(/^admin-hub-[a-z]+$/)).toEqual(['admin-hub-operations']);
    expect(screen.getByTestId('admin-nav-audit')).toBeTruthy();
  });
});

describe('loading and failure', () => {
  it('draws each section as an outline while loading — never "All queues clear" — and still lists the screens', async () => {
    server.hang = true;
    await mount();

    expect(screen.getByTestId('admin-loading')).toBeTruthy();
    for (const id of ['admin-skeleton-overview', 'admin-skeleton-attention', 'admin-skeleton-kpis', 'admin-skeleton-actions', 'admin-skeleton-money']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    expect(screen.queryByTestId('admin-headline')).toBeNull();
    expect(screen.queryByText(/All queues clear|Nothing needs you/)).toBeNull();
    expect(screen.queryByTestId('admin-attention')).toBeNull();
    expect(screen.getByTestId('admin-nav-users')).toBeTruthy();
  });

  it('when the first load fails: "Counts unavailable", the server\'s words, Try again — and the screens still listed', async () => {
    server.fail = true;
    await mount();

    await screen.findByTestId('admin-dashboard-error');
    expect(text('admin-headline')).toBe('Counts unavailable');
    expect(screen.getByText('The dashboard is busy. Try again shortly.')).toBeTruthy();
    expect(screen.getByTestId('admin-figures-missing')).toBeTruthy();
    expect(screen.queryByTestId('admin-attention')).toBeNull();
    expect(screen.queryByTestId('admin-kpis')).toBeNull();
    expect(screen.getByTestId('admin-nav-users')).toBeTruthy();

    server.fail = false;
    await fireEvent.press(screen.getByTestId('admin-dashboard-retry'));
    await waitFor(() => expect(text('admin-headline')).toBe('3 queues need you'));
    expect(screen.queryByTestId('admin-dashboard-error')).toBeNull();
  });

  it('when a refresh fails, keeps the counts it has and says how old they are', async () => {
    await loaded();

    server.fail = true;
    await fireEvent.press(screen.getByTestId('admin-refresh'));
    await screen.findByTestId('admin-refresh-error');

    expect(screen.getByText(/^Couldn't refresh — showing the counts from \d/)).toBeTruthy();
    expect(text('admin-headline')).toBe('3 queues need you');
    expect(text('admin-queue-sellers-count')).toBe('2');
    expect(screen.queryByTestId('admin-figures-missing')).toBeNull();
    expect(screen.queryByTestId('admin-dashboard-error')).toBeNull();

    server.fail = false;
    await fireEvent.press(screen.getByTestId('admin-refresh-error-retry'));
    await waitFor(() => expect(screen.queryByTestId('admin-refresh-error')).toBeNull());
    expect(server.requests.filter((path) => path === '/admin/dashboard')).toHaveLength(3);
  });
});

describe('the Console sheet on other console screens', () => {
  it('is not offered on the console page itself', async () => {
    mockRoute.pathname = '/admin';
    await mount(<AdminConsoleButton />);
    expect(screen.queryByTestId('header-admin-console')).toBeNull();
  });

  it('lists the permitted sections, grouped, marks the one on screen, and pushes another', async () => {
    mockRoute.pathname = '/admin/seller/s1';
    await mount(<AdminConsoleButton />);

    await fireEvent.press(screen.getByTestId('header-admin-console'));
    expect(screen.getByTestId('admin-console-sheet')).toBeTruthy();
    expect(order(/^admin-console-sheet-group-[a-z]+$/)).toEqual([
      'admin-console-sheet-group-marketplace', 'admin-console-sheet-group-commerce', 'admin-console-sheet-group-money',
      'admin-console-sheet-group-operations', 'admin-console-sheet-group-platform', 'admin-console-sheet-group-system',
    ]);
    expect(screen.getByTestId('admin-nav-sellers').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
    expect(screen.getByTestId('admin-nav-sellers').props.accessibilityLabel).toBe('Sellers, current screen');

    // The screen already shown just closes the sheet.
    await fireEvent.press(screen.getByTestId('admin-nav-sellers'));
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByTestId('admin-nav-sellers')).toBeNull();

    await fireEvent.press(screen.getByTestId('header-admin-console'));
    await fireEvent.press(screen.getByTestId('admin-nav-orders'));
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/admin/orders');
    expect(screen.queryByTestId('admin-nav-orders')).toBeNull();
  });

  it('opens on the group of the screen behind it, and lists only what the account may open', async () => {
    signIn(['admin:panel:access', 'product:approve', 'payout:read:any']);
    mockRoute.pathname = '/admin/payout/p9';
    await mount(<AdminConsoleButton />);

    await fireEvent.press(screen.getByTestId('header-admin-console'));
    expect(order(/^admin-console-sheet-group-[a-z]+$/)).toEqual(['admin-console-sheet-group-marketplace', 'admin-console-sheet-group-money']);
    expect(order(/^admin-nav-/)).toEqual(['admin-nav-payouts']);
    expect(screen.getByTestId('admin-nav-payouts').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));
  });

  it("closes on Android's back without going anywhere", async () => {
    mockRoute.pathname = '/admin/orders';
    await mount(<AdminConsoleButton />);

    await fireEvent.press(screen.getByTestId('header-admin-console'));
    expect(screen.getByTestId('admin-nav-orders')).toBeTruthy();
    // Android's back button reaches a Modal as `onRequestClose`.
    await fireEvent(screen.getByTestId('admin-console-sheet'), 'requestClose');
    expect(screen.queryByTestId('admin-nav-orders')).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByTestId('header-admin-console')).toBeTruthy();
  });

  it('reads a detail screen as its list', () => {
    expect(sectionForPath('/admin/seller/abc')).toBe('/admin/sellers');
    expect(sectionForPath('/admin/product/p1')).toBe('/admin/products');
    expect(sectionForPath('/admin/ad/c1')).toBe('/admin/ads');
    expect(sectionForPath('/admin/dispute/d1')).toBe('/admin/disputes');
    expect(sectionForPath('/admin/affiliate/a1')).toBe('/admin/affiliates');
    expect(sectionForPath('/admin/payout/p1')).toBe('/admin/payouts');
    expect(sectionForPath('/admin/notification-templates')).toBe('/admin/notification-templates');
    expect(sectionForPath('/admin')).toBeNull();
    expect(sectionForPath('/profile')).toBeNull();
  });
});
