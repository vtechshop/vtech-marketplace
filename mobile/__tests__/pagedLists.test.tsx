import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';
import {
  firstPageFailed,
  loadNextOnRequest,
  loadNextOnScroll,
  nextPageFailed,
  refreshFailed,
  type PagedQuery,
} from '../src/lib/pagedList';

/**
 * ==========================================================================
 *  PAGED LISTS — a page that fails takes nothing away, and is not asked for twice
 * ==========================================================================
 *
 *   B2B-21    buyer's requests          B2B-110   wholesale orders
 *   SELL-110  seller's products         SELL-111  seller's stock
 *   SOPS-155  seller's requests, orders, disputes, earnings statement, payouts
 *   B2B-201 / AFF-28   a failed page asked for again without anybody asking
 *
 * Each of these lists is one query that loads a page at a time. When a LATER
 * page failed — or a pull-to-refresh did — every one of them threw away the
 * rows it had and drew a full-size error in their place, and nine of the ten
 * then asked for the failed page again by themselves whenever the end of the
 * list was in view. The website does neither: a failed page there is asked for
 * again only by a click.
 *
 * EVERY SCREEN IS TESTED AS A SCREEN. The same cases are run against each of
 * the ten, with the screen's own hook, the real API client and a real query
 * cache; only the network is a stand-in. "The end of the list came into view"
 * and "pulled to refresh" are the list's own signals, fired as the list fires
 * them. What cannot be shown here is how often a real phone fires them — which
 * is the point of the guard: it no longer matters.
 */
const mockPush = jest.fn();
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  user: {
    id: 'u1',
    firstName: 'Asha',
    roles: ['CUSTOMER', 'B2B_BUYER', 'VENDOR', 'AFFILIATE'],
    permissions: ['b2b:quote:request', 'b2b:catalog:read', 'order:read:own', 'inventory:read', 'inventory:manage'],
  },
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/',
  useSegments: () => [],
  useFocusEffect: () => undefined,
  Stack: { Screen: () => null },
  Redirect: () => null,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/lib/useDebouncedValue', () => ({ useDebouncedValue: (value: unknown) => value }));

/* eslint-disable import/first */
import BuyerRfqs from '../app/b2b/rfqs';
import BuyerOrders from '../app/b2b/orders';
import SellerProducts from '../app/vendor/products';
import SellerInventory from '../app/vendor/inventory';
import SellerRfqs from '../app/vendor/rfqs';
import SellerOrders from '../app/vendor/orders';
import SellerDisputes from '../app/vendor/disputes';
import SellerSettlements from '../app/vendor/settlements';
import SellerPayouts from '../app/vendor/payouts';
import AffiliateCommissions from '../app/affiliate/commissions';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ rows */

const NOW = '2026-10-13T08:00:00.000Z';
const token = (n: number) => `Tok${n}Q`;

/** A row with everything any of these lists reads. The token is what a test looks for. */
const row = (n: number) => {
  const t = token(n);
  return {
    id: `row${n}`,
    rfqNumber: t,
    orderNumber: t,
    disputeNumber: t,
    payoutNumber: t,
    name: t,
    sku: `SKU-${n}`,
    slug: t,
    reference: t,
    description: `About ${t}`,
    note: null,
    status: 'OPEN',
    reason: 'OTHER',
    channel: 'B2B',
    type: 'SALE',
    state: 'PAYABLE',
    kind: 'SALE',
    direction: 'CREDIT',
    lines: [{ productId: 'p1', name: t, quantity: 2, image: null, moqUnit: 'unit', sku: `SKU-${n}` }],
    items: [{ productId: 'p1', name: t, quantity: 2, image: null, sku: `SKU-${n}`, unitPrice: 500, lineTotal: 1000 }],
    responses: [],
    media: [],
    channels: ['B2C'],
    progress: { label: 'Awaiting quotation', attention: 'NONE', stage: 'OPEN', tone: 'neutral', detail: null },
    latest: null,
    counterparty: { name: 'Acme Supplies', businessName: 'Acme Supplies' },
    buyer: { name: 'Acme Buyer', businessName: 'Acme Buyer' },
    seller: { name: 'Acme Supplies', businessName: 'Acme Supplies' },
    unreadMessages: 0,
    orderId: `order${n}`,
    order: { id: `order${n}`, orderNumber: t },
    product: { id: `p${n}`, name: t, sku: `SKU-${n}`, image: null, status: 'APPROVED' },
    productId: `p${n}`,
    lastActivityAt: NOW,
    updatedAt: NOW,
    createdAt: NOW,
    openedAt: NOW,
    placedAt: NOW,
    requestedAt: NOW,
    occurredAt: NOW,
    availableAt: NOW,
    totals: { grandTotal: 1000, subtotal: 1000, tax: 0, shipping: 0 },
    amount: 1000,
    netAmount: 1000,
    grandTotal: 1000,
    commissionAmount: 100,
    orderAmount: 1000,
    rate: 500,
    currency: 'INR',
    quantity: 2,
    available: 5,
    onHand: 5,
    reserved: 0,
    lowStockThreshold: 2,
    isLowStock: false,
    trackInventory: true,
    b2c: null,
    b2b: null,
    payment: { method: null },
    paymentStatus: 'PENDING',
    fulfilment: null,
    shipments: [],
    destination: null,
    failure: null,
  };
};

/* ------------------------------------------------------------------ the ten lists */

interface ListCase {
  name: string;
  Screen: React.ComponentType;
  /** The list's own endpoint. */
  path: string;
  /** Test ids: `<id>-list`, `<id>-more-error`, `<id>-more-retry`, `<id>-refresh-error`. */
  id: string;
  /** What the full-size error for a failed FIRST page says. */
  firstPageTitle: string;
  /** The retry under a failed later page. */
  retryId: string;
  /** Other reads the screen makes, answered so it can draw. */
  others?: Record<string, unknown>;
  /** The commissions list keeps its own foot (it already kept its rows). */
  ownFoot?: boolean;
}

const BALANCE = {
  balance: {
    currency: 'INR',
    held: 0,
    payable: 1000,
    available: 1000,
    recoverable: 0,
    processing: 0,
    lifetime: { gross: 1000, fees: 0, reversed: 0, paid: 0, net: 1000 },
  },
  terms: {
    platformFeeBasisPoints: 500,
    b2cFeeBasisPoints: 500,
    b2bFeeBasisPoints: 300,
    holdDays: 7,
    minimumPayoutAmount: 10000,
    payoutRequestsOpen: true,
  },
  destination: null,
  payoutsEnabled: true,
  minimumPayout: 100,
  canRequestPayout: false,
  reasons: [],
};

const LISTS: ListCase[] = [
  { name: 'B2B-21 buyer requests', Screen: BuyerRfqs, path: '/customer/b2b/rfqs', id: 'b2b-rfqs', firstPageTitle: 'Could not load your requests', retryId: 'b2b-rfqs-more-retry', others: { '/customer/b2b/rfqs/summary': { counts: { all: 4 } } } },
  { name: 'B2B-110 wholesale orders', Screen: BuyerOrders, path: '/customer/b2b/orders', id: 'b2b-orders', firstPageTitle: 'Could not load your orders', retryId: 'b2b-orders-more-retry' },
  { name: 'SELL-110 seller products', Screen: SellerProducts, path: '/vendor/products', id: 'vendor-products', firstPageTitle: 'Could not load your products', retryId: 'vendor-products-more-retry' },
  { name: 'SELL-111 seller stock', Screen: SellerInventory, path: '/vendor/inventory', id: 'inventory', firstPageTitle: 'Could not load inventory', retryId: 'inventory-more-retry' },
  { name: 'SOPS-155 seller requests', Screen: SellerRfqs, path: '/vendor/b2b/rfqs', id: 'vendor-rfqs', firstPageTitle: 'Could not load your requests', retryId: 'vendor-rfqs-more-retry', others: { '/vendor/b2b/rfqs/summary': { counts: { all: 4 } } } },
  { name: 'SOPS-155 seller orders', Screen: SellerOrders, path: '/vendor/b2b/orders', id: 'vendor-orders', firstPageTitle: 'Could not load your orders', retryId: 'vendor-orders-more-retry' },
  { name: 'SOPS-155 seller disputes', Screen: SellerDisputes, path: '/vendor/b2b/disputes', id: 'vendor-disputes', firstPageTitle: 'Could not load disputes', retryId: 'vendor-disputes-more-retry' },
  { name: 'SOPS-155 earnings statement', Screen: SellerSettlements, path: '/vendor/settlements/history', id: 'statement', firstPageTitle: 'Could not load your statement', retryId: 'statement-more-retry', others: { '/vendor/settlements/balance': BALANCE, '/vendor/payouts': [] } },
  { name: 'SOPS-155 payout history', Screen: SellerPayouts, path: '/vendor/payouts', id: 'vendor-payout-list', firstPageTitle: 'Could not load your payouts', retryId: 'vendor-payout-list-more-retry', others: { '/vendor/settlements/balance': BALANCE } },
  { name: 'AFF-28 affiliate commissions', Screen: AffiliateCommissions, path: '/affiliate/commissions', id: 'commissions', firstPageTitle: 'Could not load your commissions', retryId: 'commissions-load-more-retry', ownFoot: true },
];

/* ------------------------------------------------------------------ the stand-in server */

type Answer = 'ok' | 'fail';
let server: {
  pages: Record<number, Answer>;
  requests: { path: string; page: number }[];
  /** A page that does not answer until this is released. */
  held: Record<number, Promise<unknown> | undefined>;
};
let current: ListCase;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const PAGES: Record<number, number[]> = { 1: [1, 2], 2: [3, 4] };

const answer = async (url: unknown) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path, queryString = ''] = full.split('?');
  const page = Number(/(?:^|&)page=(\d+)/.exec(queryString)?.[1] ?? 0);

  // The list itself: the path, asked for by page.
  if (path === current.path && page > 0) {
    server.requests.push({ path, page });
    await server.held[page];
    if (server.pages[page] === 'fail') {
      return json(503, { success: false, message: 'The server is busy.', code: 'UNAVAILABLE' });
    }
    return json(200, {
      success: true,
      message: 'ok',
      data: (PAGES[page] ?? []).map(row),
      meta: { pagination: { page, limit: 20, total: 4, hasNextPage: page < 2 } },
    });
  }
  const other = current.others?.[path];
  if (other !== undefined) return json(200, { success: true, message: 'ok', data: other });
  return json(200, { success: true, message: 'ok', data: {} });
};

const asked = (page: number) => server.requests.filter((request) => request.page === page).length;
const shown = (n: number) => screen.queryAllByText(new RegExp(token(n))).length;
const list = () => screen.getByTestId(`${current.id}-list`);
const reachEnd = () => fireEvent(list(), 'endReached');
const pull = () => fireEvent(list(), 'refresh');
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

const releases: ((value: unknown) => void)[] = [];
let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const tree = () => {
  const Screen = current.Screen;
  return (
    <QueryClientProvider client={client}>
      <Screen />
    </QueryClientProvider>
  );
};
const mount = async () => {
  view = await render(tree());
};
const loaded = async () => {
  await mount();
  await waitFor(() => expect(shown(1)).toBeGreaterThan(0));
};

beforeEach(() => {
  mockPush.mockClear();
  setAccessToken('access-123');
  setSessionLostHandler(null);
  server = { pages: { 1: 'ok', 2: 'ok' }, requests: [], held: {} };
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});

afterEach(async () => {
  // Nothing is left waiting on a page that was being held back.
  for (const release of releases.splice(0)) release(null);
  await view?.unmount();
  view = null;
  client.clear();
  setAccessToken(null);
});

/* ========================================================================== */

describe.each(LISTS)('$name', (listCase) => {
  beforeEach(() => {
    current = listCase;
  });

  /** Page one loaded; page two fails when the end of the list comes into view. */
  const failSecondPage = async () => {
    server.pages[2] = 'fail';
    await loaded();
    await reachEnd();
    await waitFor(() => expect(screen.getByTestId(current.retryId)).toBeTruthy());
  };

  it('1 — the first page loads', async () => {
    await loaded();

    expect(shown(1)).toBeGreaterThan(0);
    expect(shown(2)).toBeGreaterThan(0);
    expect(shown(3)).toBe(0);
    expect(asked(1)).toBe(1);
    expect(asked(2)).toBe(0);
  });

  it('2 / 11 — the next page is asked for once and added, each row once', async () => {
    await loaded();
    const once = shown(1);

    await reachEnd();
    await waitFor(() => expect(shown(4)).toBeGreaterThan(0));

    expect(shown(3)).toBeGreaterThan(0);
    // The rows that were there are still there — and not twice.
    expect(shown(1)).toBe(once);
    expect(shown(2)).toBe(once);
    expect(shown(4)).toBe(once);
    expect(asked(2)).toBe(1);

    // There is no page three, however long the end stays in view.
    await reachEnd();
    await reachEnd();
    await settle();
    expect(asked(2)).toBe(1);
    expect(asked(3)).toBe(0);
  });

  it('3 / 4 — a later page that fails leaves the loaded rows, and says so under them', async () => {
    await failSecondPage();

    expect(shown(1)).toBeGreaterThan(0);
    expect(shown(2)).toBeGreaterThan(0);
    // In the server's own words — nothing is hidden.
    expect(screen.getByText('The server is busy.')).toBeTruthy();
    // And it is not the whole list's error.
    expect(screen.queryByText(current.firstPageTitle)).toBeNull();
    if (!current.ownFoot) {
      expect(screen.getByTestId(`${current.id}-more-error`)).toBeTruthy();
    }
  });

  it('5 / 6 / 7 — the failed page is not asked for again: not by itself, not by scrolling, not by being drawn again', async () => {
    await failSecondPage();
    expect(asked(2)).toBe(1);

    await settle();
    for (let again = 0; again < 5; again += 1) {
      await reachEnd();
      await view!.rerender(tree());
    }
    await settle();

    expect(asked(2)).toBe(1);
    expect(asked(1)).toBe(1);
    expect(shown(1)).toBeGreaterThan(0);
  });

  it('8 / 9 — "Try again" asks once; if that fails too, it stops there', async () => {
    await failSecondPage();

    await fireEvent.press(screen.getByTestId(current.retryId));
    await waitFor(() => expect(asked(2)).toBe(2));
    await waitFor(() => expect(screen.getByTestId(current.retryId)).toBeTruthy());

    await reachEnd();
    await reachEnd();
    await settle();
    expect(asked(2)).toBe(2);
    expect(shown(1)).toBeGreaterThan(0);
  });

  it('10 / 11 — a retry that succeeds adds the page, and nothing is shown twice', async () => {
    await failSecondPage();
    const once = shown(1);

    // The server has recovered; only a person's tap finds that out.
    server.pages[2] = 'ok';
    await fireEvent.press(screen.getByTestId(current.retryId));

    await waitFor(() => expect(shown(4)).toBeGreaterThan(0));
    expect(asked(2)).toBe(2);
    expect(shown(1)).toBe(once);
    expect(shown(3)).toBe(once);
    expect(screen.queryByTestId(current.retryId)).toBeNull();
  });

  it('while a page is on its way, the end of the list asks for nothing more', async () => {
    await loaded();
    let release: (value: unknown) => void = () => undefined;
    server.held[2] = new Promise((resolve) => (release = resolve));
    releases.push(release);

    await reachEnd();
    await waitFor(() => expect(asked(2)).toBe(1));
    await reachEnd();
    await reachEnd();
    await settle();
    expect(asked(2)).toBe(1);

    release(null);
    await waitFor(() => expect(shown(4)).toBeGreaterThan(0));
  });

  it('12 — the FIRST page failing is still the whole list’s error', async () => {
    server.pages[1] = 'fail';
    await mount();

    await waitFor(() => expect(screen.getByText(current.firstPageTitle)).toBeTruthy());
    expect(screen.getByText('The server is busy.')).toBeTruthy();
    expect(screen.queryByTestId(current.retryId)).toBeNull();
    expect(shown(1)).toBe(0);

    // And nothing asks again by itself.
    await reachEnd();
    await settle();
    expect(asked(1)).toBe(1);
    expect(asked(2)).toBe(0);
  });

  it('13 — pulling to refresh reads the list again', async () => {
    await loaded();
    expect(asked(1)).toBe(1);

    await pull();

    await waitFor(() => expect(asked(1)).toBe(2));
    expect(shown(1)).toBeGreaterThan(0);
    expect(shown(2)).toBeGreaterThan(0);
  });

  it('13 — a refresh that fails leaves the rows, and says so', async () => {
    await loaded();

    server.pages[1] = 'fail';
    await pull();
    await waitFor(() => expect(asked(1)).toBe(2));
    await settle();

    // The rows it could not replace are still there…
    expect(shown(1)).toBeGreaterThan(0);
    expect(shown(2)).toBeGreaterThan(0);
    // …it is not the whole list's error…
    expect(screen.queryByText(current.firstPageTitle)).toBeNull();
    // …and the refresh is not tried again by itself.
    await view!.rerender(tree());
    await settle();
    expect(asked(1)).toBe(2);

    if (!current.ownFoot) {
      expect(screen.getByTestId(`${current.id}-refresh-error`)).toBeTruthy();
      expect(screen.getByText('The server is busy.')).toBeTruthy();

      // "Try again" there is a refresh: one more read of the list.
      server.pages[1] = 'ok';
      await fireEvent.press(screen.getByTestId(`${current.id}-refresh-retry`));
      await waitFor(() => expect(asked(1)).toBe(3));
      await waitFor(() => expect(screen.queryByTestId(`${current.id}-refresh-error`)).toBeNull());
    }
  });

  it('14 — every request carries the session’s token, and nothing else is sent', async () => {
    await failSecondPage();

    const calls = (global.fetch as jest.Mock).mock.calls as [string, { method?: string; headers: Record<string, string> }][];
    for (const [, init] of calls) {
      expect(init.headers.Authorization).toBe('Bearer access-123');
      expect(init.method ?? 'GET').toBe('GET');
    }
  });
});

/* ========================================================================== */

describe('the rule itself', () => {
  const query = (overrides: Partial<PagedQuery> = {}): PagedQuery => ({
    data: { pages: [] },
    error: null,
    isPending: false,
    isError: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    isRefetching: false,
    hasNextPage: true,
    fetchNextPage: jest.fn(),
    refetch: jest.fn(),
    ...overrides,
  });

  it('tells the three failures apart', () => {
    const first = query({ data: undefined, isError: true });
    expect([firstPageFailed(first), nextPageFailed(first), refreshFailed(first)]).toEqual([true, false, false]);

    const later = query({ isError: true, isFetchNextPageError: true });
    expect([firstPageFailed(later), nextPageFailed(later), refreshFailed(later)]).toEqual([false, true, false]);

    const refresh = query({ isError: true });
    expect([firstPageFailed(refresh), nextPageFailed(refresh), refreshFailed(refresh)]).toEqual([false, false, true]);

    const fine = query();
    expect([firstPageFailed(fine), nextPageFailed(fine), refreshFailed(fine)]).toEqual([false, false, false]);
  });

  it('scrolling asks only when there is a next page, none is loading, and the last did not fail', () => {
    const ok = query();
    loadNextOnScroll(ok);
    expect(ok.fetchNextPage).toHaveBeenCalledTimes(1);
    // Asked in a way that keeps a request already in flight, rather than replacing it.
    expect(ok.fetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false });

    for (const blocked of [
      query({ isFetchingNextPage: true }),
      query({ isError: true, isFetchNextPageError: true }),
      query({ hasNextPage: false }),
      query({ hasNextPage: undefined }),
    ]) {
      loadNextOnScroll(blocked);
      expect(blocked.fetchNextPage).not.toHaveBeenCalled();
    }
  });

  it('a person may ask again after a failure — but not while a page is loading', () => {
    const failed = query({ isError: true, isFetchNextPageError: true });
    loadNextOnRequest(failed);
    expect(failed.fetchNextPage).toHaveBeenCalledTimes(1);

    const loading = query({ isFetchingNextPage: true });
    loadNextOnRequest(loading);
    expect(loading.fetchNextPage).not.toHaveBeenCalled();
  });
});
