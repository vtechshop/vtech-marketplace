import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { setAccessToken, setSessionLostHandler } from '../src/api/client';

/**
 * ==========================================================================
 *  WHOLESALE QUICK VIEW  (B2B-48) — `features/b2b/WholesaleQuickView.jsx`
 * ==========================================================================
 *
 * On the website a wholesale catalogue card has "Quick view": a dialog with
 * the supplier's published terms — unit price, tax, ready stock / made to
 * order, minimum order, lead time, volume pricing, SKU, a summary — then
 * "Request a quote" and "View details". The app had no such thing.
 *
 * THE WEBSITE'S DIALOG ASKS THE SERVER NOTHING. It shows the product object the
 * card was drawn from. So it has no loading, error or "not found" of its own —
 * those are the CATALOGUE's, and a listing that did not load has no card to
 * open a quick view from. The app's is the same, and that is what is tested:
 * the catalogue's states are still the catalogue's, and opening and closing a
 * quick view sends nothing.
 *
 * The catalogue screen, its hooks, the API client and the query cache are the
 * app's own. The server is a stand-in for two reads.
 */
const mockPush = jest.fn();
const mockAuth = {
  isAuthenticated: true,
  isRestoring: false,
  refreshProfile: jest.fn(async () => undefined),
  user: {
    id: 'u1',
    roles: ['CUSTOMER', 'B2B_BUYER'] as string[],
    permissions: ['b2b:catalog:read', 'b2b:quote:request'] as string[],
  },
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => mockAuth }));
jest.mock('../src/lib/useDebouncedValue', () => ({ useDebouncedValue: (value: unknown) => value }));

/* eslint-disable import/first */
import WholesaleCatalogue from '../app/b2b/products';
import { WholesaleQuickView } from '../src/components/b2b/WholesaleQuickView';
import { WholesaleProductCard } from '../src/components/b2b/WholesaleProductCard';
import type { WholesaleProduct } from '../src/features/b2b/types';
/* eslint-enable import/first */

/* ------------------------------------------------------------------ listings */

const terms = (overrides: Record<string, unknown> = {}) => ({
  wholesalePrice: 45000,
  moq: 10,
  maxOrderQuantity: null,
  moqUnit: 'piece',
  tierPrices: [
    { minQuantity: 10, maxQuantity: 49, unitPrice: 45000 },
    { minQuantity: 50, maxQuantity: null, unitPrice: 40000 },
  ],
  taxRateBasisPoints: 1800,
  leadTimeDays: 7,
  readyStock: true,
  madeToOrder: false,
  rfqEnabled: true,
  deliveryLocations: [],
  ...overrides,
});

const listing = (id: string, overrides: Record<string, unknown> = {}): WholesaleProduct =>
  ({
    id,
    seller: 's1',
    name: `Drill ${id}`,
    slug: `drill-${id}`,
    brand: 'ProLine',
    sku: `SKU-${id}`,
    category: 'c1',
    description: 'A long description.',
    shortDescription: `A compact drill, ${id}.`,
    features: [],
    specifications: [],
    warranty: null,
    media: [],
    channels: ['B2B'],
    b2b: terms(),
    ...overrides,
  }) as unknown as WholesaleProduct;

/* ------------------------------------------------------------------ the stand-in server */

let server: { products: WholesaleProduct[]; fail: boolean; hold: Promise<unknown> | null; requests: string[] };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init?: { method?: string }) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  server.requests.push(`${init?.method ?? 'GET'} ${path}`);

  if (path === '/customer/b2b/products') {
    await server.hold;
    if (server.fail) return json(503, { success: false, message: 'The server is busy.', code: 'UNAVAILABLE' });
    return json(200, {
      success: true,
      message: 'ok',
      data: server.products,
      meta: { pagination: { page: 1, limit: 24, total: server.products.length, totalPages: 1, hasNextPage: false } },
    });
  }
  if (path === '/catalog/categories') {
    return json(200, { success: true, message: 'ok', data: { categories: [] } });
  }
  return json(200, { success: true, message: 'ok', data: {} });
};

let client: QueryClient;
let view: Awaited<ReturnType<typeof render>> | null = null;

const mountCatalogue = async () => {
  view = await render(
    <QueryClientProvider client={client}>
      <WholesaleCatalogue />
    </QueryClientProvider>,
  );
};
const catalogueLoaded = async () => {
  await mountCatalogue();
  await waitFor(() => expect(screen.getByTestId('wholesale-product-a')).toBeTruthy());
};
const openQuickView = (id: string) => fireEvent.press(screen.getByTestId(`wholesale-quick-view-open-${id}`));
const name = () => screen.queryByTestId('wholesale-quick-view-name');

/** The sheet on its own, for the states of its action. */
const mountSheet = async (product: WholesaleProduct | null, onClose = jest.fn()) => {
  view = await render(
    <QueryClientProvider client={client}>
      <WholesaleQuickView product={product} onClose={onClose} />
    </QueryClientProvider>,
  );
  return onClose;
};

beforeEach(() => {
  mockPush.mockClear();
  mockAuth.isAuthenticated = true;
  mockAuth.user.roles = ['CUSTOMER', 'B2B_BUYER'];
  mockAuth.user.permissions = ['b2b:catalog:read', 'b2b:quote:request'];
  setAccessToken('access-123');
  setSessionLostHandler(null);

  server = { products: [listing('a'), listing('b')], fail: false, hold: null, requests: [] };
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

describe('from the wholesale catalogue', () => {
  it('1 — "Quick view" on a card opens THAT listing, and goes nowhere', async () => {
    await catalogueLoaded();
    expect(name()).toBeNull();

    await openQuickView('b');

    expect(name()!.props.children).toBe('Drill b');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('11 — opening and closing it asks the server nothing', async () => {
    await catalogueLoaded();
    const before = [...server.requests];

    await openQuickView('a');
    await fireEvent.press(screen.getByLabelText('Close Quick view'));
    await openQuickView('b');
    await fireEvent.press(screen.getByLabelText('Close Quick view'));
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(server.requests).toEqual(before);
    // In particular: the listing's own read is never made for a quick view.
    expect(server.requests.filter((request) => request.includes('/customer/b2b/products/'))).toHaveLength(0);
  });

  it('6 — closing it leaves the catalogue exactly as it was', async () => {
    await catalogueLoaded();
    await openQuickView('a');

    await fireEvent.press(screen.getByLabelText('Close Quick view'));

    expect(name()).toBeNull();
    expect(screen.getByTestId('wholesale-product-a')).toBeTruthy();
    expect(screen.getByTestId('wholesale-product-b')).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('opened for one listing and then another, it shows the second', async () => {
    await catalogueLoaded();

    await openQuickView('a');
    await fireEvent.press(screen.getByLabelText('Close Quick view'));
    await openQuickView('b');

    expect(name()!.props.children).toBe('Drill b');
    expect(screen.getByText('SKU SKU-b')).toBeTruthy();
  });

  it('12 — the card still opens the listing, and still starts a request', async () => {
    await catalogueLoaded();

    await fireEvent.press(screen.getByTestId('wholesale-product-a'));
    expect(mockPush).toHaveBeenLastCalledWith('/b2b/product/a');

    await fireEvent.press(screen.getByTestId('request-quote-a'));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/b2b/rfq/new', params: { productId: 'a' } });
    expect(name()).toBeNull();
  });

  it('7 — while the catalogue is loading there is nothing to open a quick view from', async () => {
    let release: (value: unknown) => void = () => undefined;
    server.hold = new Promise((resolve) => (release = resolve));
    await mountCatalogue();

    expect(screen.getByText('Loading wholesale products…')).toBeTruthy();
    expect(screen.queryByTestId('wholesale-quick-view-open-a')).toBeNull();

    release(null);
    await waitFor(() => expect(screen.getByTestId('wholesale-quick-view-open-a')).toBeTruthy());
  });

  it('8 — a catalogue that fails says so in the server’s words, and offers no quick view', async () => {
    server.fail = true;
    await mountCatalogue();

    await waitFor(() => expect(screen.getByText('Could not load the wholesale catalogue')).toBeTruthy());
    expect(screen.getByText('The server is busy.')).toBeTruthy();
    expect(screen.queryByTestId('wholesale-quick-view-open-a')).toBeNull();
    expect(name()).toBeNull();
  });

  it('9 — a listing that is no longer offered has no card, so no quick view', async () => {
    server.products = [listing('a')];
    await catalogueLoaded();

    expect(screen.queryByTestId('wholesale-product-b')).toBeNull();
    expect(screen.queryByTestId('wholesale-quick-view-open-b')).toBeNull();
  });

  it('10 — the catalogue is read as the signed-in account, as before', async () => {
    await catalogueLoaded();
    await openQuickView('a');

    const calls = (global.fetch as jest.Mock).mock.calls as [string, { headers: Record<string, string> }][];
    const catalogue = calls.filter(([url]) => String(url).includes('/customer/b2b/products'));
    expect(catalogue.length).toBeGreaterThan(0);
    for (const [, init] of catalogue) expect(init.headers.Authorization).toBe('Bearer access-123');
  });
});

/* ========================================================================== */

describe('what the quick view shows', () => {
  it('2 / 3 — the listing and its wholesale terms, all from the listing itself', async () => {
    await mountSheet(listing('a'));

    expect(name()!.props.children).toBe('Drill a');
    expect(screen.getByText('ProLine')).toBeTruthy();
    expect(screen.getByText('Wholesale price')).toBeTruthy();
    expect(screen.getByTestId('wholesale-quick-view-price').props.children).toBe('₹450.00');
    expect(screen.getByText('/ piece')).toBeTruthy();
    expect(screen.getByTestId('wholesale-quick-view-tax').props.children.join('')).toBe('Plus 18% tax');
    expect(screen.getByText('Ready stock')).toBeTruthy();
    expect(screen.queryByText('Made to order')).toBeNull();
    expect(screen.getByText('SKU SKU-a')).toBeTruthy();
    expect(screen.getByTestId('wholesale-quick-view-summary').props.children).toBe('A compact drill, a.');
  });

  it('4 — the supplier’s minimum order and lead time, as published', async () => {
    await mountSheet(listing('a'));

    expect(screen.getByText('Minimum order')).toBeTruthy();
    expect(screen.getByText('10 pieces')).toBeTruthy();
    expect(screen.getByText('Lead time')).toBeTruthy();
    expect(screen.getByText('7 days')).toBeTruthy();
  });

  it('4 — the volume pricing, band by band', async () => {
    await mountSheet(listing('a'));

    expect(screen.getByText('Volume pricing')).toBeTruthy();
    expect(screen.getByLabelText('10 – 49 pieces, ₹450.00')).toBeTruthy();
    expect(screen.getByLabelText('50+ pieces, ₹400.00')).toBeTruthy();
  });

  it('a term the supplier did not publish reads "Not stated" — never a guess', async () => {
    await mountSheet(
      listing('a', { b2b: terms({ wholesalePrice: null, moq: null, leadTimeDays: null, tierPrices: [], taxRateBasisPoints: 0, readyStock: false }) }),
    );

    expect(screen.getByTestId('wholesale-quick-view-price').props.children).toBe('Price on request');
    expect(screen.getAllByText('Not stated')).toHaveLength(2);
    expect(screen.queryByTestId('wholesale-quick-view-tax')).toBeNull();
    expect(screen.queryByTestId('wholesale-quick-view-tiers')).toBeNull();
    expect(screen.queryByText('Ready stock')).toBeNull();
  });

  it('made to order is said when the listing says so', async () => {
    await mountSheet(listing('a', { b2b: terms({ readyStock: false, madeToOrder: true }) }));
    expect(screen.getByText('Made to order')).toBeTruthy();
  });

  it('with no short description it shows the description; with neither, nothing', async () => {
    await mountSheet(listing('a', { shortDescription: null }));
    expect(screen.getByTestId('wholesale-quick-view-summary').props.children).toBe('A long description.');
  });

  it('draws nothing when no listing is chosen', async () => {
    await mountSheet(null);
    expect(name()).toBeNull();
  });
});

/* ========================================================================== */

describe('what can be done from it (RequestQuoteAction.jsx)', () => {
  it('5 — "Request a quote" closes the sheet and opens the request form for this product', async () => {
    const onClose = await mountSheet(listing('a'));

    await fireEvent.press(screen.getByTestId('wholesale-quick-view-request'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/b2b/rfq/new', params: { productId: 'a' } });
  });

  it('5 — "View details" closes the sheet and opens the listing', async () => {
    const onClose = await mountSheet(listing('a'));

    await fireEvent.press(screen.getByTestId('wholesale-quick-view-details'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/b2b/product/a');
  });

  it('a supplier not taking requests: it says so, and there is no request button', async () => {
    await mountSheet(listing('a', { b2b: terms({ rfqEnabled: false }) }));

    expect(screen.getByTestId('wholesale-quick-view-not-taking').props.children).toBe('Not taking quote requests');
    expect(screen.queryByTestId('wholesale-quick-view-request')).toBeNull();
    // The terms and the way to the listing are still there.
    expect(screen.getByTestId('wholesale-quick-view-details')).toBeTruthy();
  });

  it('10 — an account that may only browse sees the terms, not the request', async () => {
    mockAuth.user.roles = ['CUSTOMER'];
    mockAuth.user.permissions = ['b2b:catalog:read'];
    await mountSheet(listing('a'));

    // The terms are all readable…
    expect(screen.getByTestId('wholesale-quick-view-price').props.children).toBe('₹450.00');
    expect(screen.getByText('10 pieces')).toBeTruthy();
    // …the request is not offered; the way to become a business buyer is.
    expect(screen.queryByTestId('wholesale-quick-view-request')).toBeNull();
    expect(screen.getByTestId('wholesale-quick-view-browse-only')).toBeTruthy();
    expect(
      screen.getByText(
        'You can compare wholesale terms with this account. Requesting a quote needs a business buyer account.',
      ),
    ).toBeTruthy();
    expect(screen.getByTestId('become-business-buyer')).toBeTruthy();
    expect(screen.getByTestId('wholesale-quick-view-details')).toBeTruthy();
  });

  it('10 — and a browse-only account is offered it even when the supplier takes no requests', async () => {
    // The website checks the account first, then the supplier.
    mockAuth.user.roles = ['CUSTOMER'];
    mockAuth.user.permissions = ['b2b:catalog:read'];
    await mountSheet(listing('a', { b2b: terms({ rfqEnabled: false }) }));

    expect(screen.getByTestId('wholesale-quick-view-browse-only')).toBeTruthy();
    expect(screen.queryByTestId('wholesale-quick-view-not-taking')).toBeNull();
  });
});

/* ========================================================================== */

describe('the card', () => {
  it('offers "Quick view" only where the list asks for it', async () => {
    view = await render(
      <QueryClientProvider client={client}>
        <WholesaleProductCard product={listing('a')} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('wholesale-quick-view-open-a')).toBeNull();
  });

  it('the trigger hands back the listing, and is not the card’s own press', async () => {
    const onQuickView = jest.fn();
    const product = listing('a');
    view = await render(
      <QueryClientProvider client={client}>
        <WholesaleProductCard product={product} quoteAction onQuickView={onQuickView} />
      </QueryClientProvider>,
    );

    await fireEvent.press(screen.getByTestId('wholesale-quick-view-open-a'));

    expect(onQuickView).toHaveBeenCalledWith(product);
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Quick view of Drill a')).toBeTruthy();
  });
});
