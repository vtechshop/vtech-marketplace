import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  LISTINGS — every product, and taking ONE down — the website's screen
 * ==========================================================================
 *
 * The same API (`/admin/products`, `/suspend`, `/reinstate`) and the same rules
 * as `pages/admin/AdminListings.jsx`: search, status and channel filters,
 * pages; Suspend only on a live listing and only with `product:suspend`, with a
 * reason the seller is told and a confirmation; Reinstate only where the server
 * says the listing may go back; the server's refusals in its own words; and the
 * list read again after every action.
 *
 * The screen, its hooks, the API client and the query cache are the app's own;
 * the server is a stand-in keeping the listings the way the real one does.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/admin/listings',
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminListingsScreen from '../app/admin/listings';
/* eslint-enable import/first */

type Listing = {
  id: string;
  name: string;
  sku: string;
  brand: string | null;
  status: string;
  channels: string[];
  sellerStatus: string;
  suspension: { reason: string; at: string; by: string } | null;
};

let server: {
  listings: Listing[];
  requests: { method: string; path: string; query: Record<string, string>; body: unknown }[];
  /** Answer every write with this, when set. */
  refuse: { status: number; message: string; errors?: { field: string; message: string }[] } | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const reinstatementOf = (listing: Listing) => {
  if (listing.status !== 'SUSPENDED') return null;
  const problems = listing.sellerStatus === 'APPROVED'
    ? []
    : [{ field: 'seller', message: `The seller's account is ${listing.sellerStatus}. Reinstate the seller before this listing.` }];
  return { eligible: problems.length === 0, problems };
};

const row = (listing: Listing) => ({
  id: listing.id,
  name: listing.name,
  sku: listing.sku,
  brand: listing.brand,
  status: listing.status,
  channels: listing.channels,
  seller: { id: `seller-${listing.id}`, businessName: `${listing.name} Traders`, sellerType: 'BUSINESS', status: listing.sellerStatus },
  suspension: listing.status === 'SUSPENDED' ? listing.suspension : null,
  reinstatement: reinstatementOf(listing),
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path, search = ''] = full.split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.requests.push({ method, path, query, body });

  if (method === 'GET' && path === '/admin/products') {
    let items = server.listings;
    if (query.status) items = items.filter((listing) => listing.status === query.status);
    if (query.channel) items = items.filter((listing) => listing.channels.includes(query.channel));
    if (query.q) items = items.filter((listing) => listing.name.toLowerCase().includes(query.q.toLowerCase()));
    const page = Number(query.page ?? 1);
    const limit = Number(query.limit ?? 20);
    const slice = items.slice((page - 1) * limit, page * limit);
    const totalPages = Math.max(1, Math.ceil(items.length / limit));
    return json(200, {
      success: true,
      message: 'Products',
      data: slice.map(row),
      meta: { pagination: { page, limit, total: items.length, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 } },
    });
  }

  const action = /^\/admin\/products\/([^/]+)\/(suspend|reinstate)$/.exec(path);
  if (method === 'POST' && action) {
    if (server.refuse) {
      return json(server.refuse.status, { success: false, message: server.refuse.message, errors: server.refuse.errors ?? [] });
    }
    const listing = server.listings.find((entry) => entry.id === action[1]);
    if (!listing) return json(404, { success: false, message: 'Product not found' });
    if (action[2] === 'suspend') {
      const reason = (body as { reason?: string })?.reason ?? '';
      if (reason.trim().length < 10) {
        return json(422, { success: false, message: 'Validation failed', errors: [{ field: 'body.reason', message: 'Give the reason the seller will see, in at least 10 characters' }] });
      }
      if (listing.status !== 'PUBLISHED') {
        return json(409, { success: false, message: `This product is ${listing.status}. Only a live (published) listing can be suspended.` });
      }
      listing.status = 'SUSPENDED';
      listing.suspension = { reason: reason.trim(), at: '2026-10-29T10:00:00.000Z', by: 'admin-1' };
      return json(200, { success: true, message: 'Product suspended', data: { product: row(listing), changed: true } });
    }
    if (listing.status !== 'SUSPENDED') {
      return json(409, { success: false, message: `This product is ${listing.status}. Only a suspended listing can be reinstated.` });
    }
    listing.status = 'PUBLISHED';
    listing.suspension = null;
    return json(200, { success: true, message: 'Product reinstated', data: { product: row(listing), changed: true } });
  }

  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

const signIn = (permissions: string[]) => {
  mockAuth.user = { id: 'admin-1', firstName: 'Ava', roles: ['ADMIN'], permissions };
};
const ALL = ['admin:panel:access', 'product:read:any', 'product:suspend'];

let client: QueryClient;
beforeEach(() => {
  server = {
    listings: [
      { id: 'p1', name: 'Cordless Drill', sku: 'SKU-DRILL', brand: 'Voltix', status: 'PUBLISHED', channels: ['B2C'], sellerStatus: 'APPROVED', suspension: null },
      { id: 'p2', name: 'Safety Helmet', sku: 'SKU-HELM', brand: null, status: 'SUSPENDED', channels: ['B2B'], sellerStatus: 'APPROVED', suspension: { reason: 'Unsafe batch — recall notice.', at: '2026-10-20T10:00:00.000Z', by: 'admin-1' } },
      { id: 'p3', name: 'Welding Gloves', sku: 'SKU-GLOVE', brand: null, status: 'SUSPENDED', channels: ['B2C', 'B2B'], sellerStatus: 'SUSPENDED', suspension: { reason: 'Counterfeit labels reported.', at: '2026-10-21T10:00:00.000Z', by: 'admin-1' } },
      { id: 'p4', name: 'Draft Grinder', sku: 'SKU-GRIND', brand: null, status: 'DRAFT', channels: ['B2C'], sellerStatus: 'APPROVED', suspension: null },
    ],
    requests: [],
    refuse: null,
  };
  signIn(ALL);
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <AdminListingsScreen />
    </QueryClientProvider>,
  );
const loaded = async () => {
  await mount();
  await screen.findByTestId('admin-listing-p1');
};
const lists = () => server.requests.filter((request) => request.method === 'GET' && request.path === '/admin/products');
const writes = () => server.requests.filter((request) => request.method === 'POST');
const choose = async (selectId: string, value: string) => {
  await fireEvent.press(screen.getByTestId(selectId));
  await fireEvent.press(screen.getByTestId(`${selectId}-option-${value}`));
};

describe('every listing, across sellers', () => {
  it('shows each listing with its status, channels and seller, and why a suspended one is down', async () => {
    await loaded();

    expect(screen.getByTestId('admin-listing-p1-status')).toHaveTextContent('Live');
    expect(screen.getByTestId('admin-listing-p1-seller')).toHaveTextContent('Seller: Cordless Drill Traders', { exact: false });
    expect(screen.getByTestId('admin-listing-p2-status')).toHaveTextContent('Suspended');
    expect(screen.getByTestId('admin-listing-p2-reason')).toHaveTextContent('Unsafe batch — recall notice.', { exact: false });
    // The server says this one cannot go back yet, and why.
    expect(screen.getByTestId('admin-listing-p3-blocked')).toHaveTextContent("The seller's account is SUSPENDED", { exact: false });
  });

  it('searches, and filters by status and channel — asking the server each time', async () => {
    await loaded();

    await fireEvent.changeText(screen.getByTestId('admin-listings-search'), 'helmet');
    await waitFor(() => expect(lists().at(-1)?.query.q).toBe('helmet'));
    await waitFor(() => expect(screen.queryByTestId('admin-listing-p1')).toBeNull());
    expect(screen.getByTestId('admin-listing-p2')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('admin-listings-search'), '');
    await choose('admin-listings-status', 'SUSPENDED');
    await waitFor(() => expect(lists().at(-1)?.query.status).toBe('SUSPENDED'));
    await choose('admin-listings-channel', 'B2C');
    await waitFor(() => expect(lists().at(-1)?.query).toMatchObject({ status: 'SUSPENDED', channel: 'B2C', page: '1' }));
    await waitFor(() => expect(screen.getByTestId('admin-listing-p3')).toBeTruthy());
    expect(screen.queryByTestId('admin-listing-p2')).toBeNull();
  });

  it('pages', async () => {
    server.listings = Array.from({ length: 25 }, (_, index) => ({
      id: `x${index}`, name: `Listing ${index}`, sku: `SKU-${index}`, brand: null, status: 'PUBLISHED', channels: ['B2C'], sellerStatus: 'APPROVED', suspension: null,
    }));
    await mount();
    await screen.findByTestId('admin-listing-x0');
    expect(screen.queryByTestId('admin-listing-x20')).toBeNull();

    await fireEvent.press(screen.getByTestId('admin-listings-pager-next'));
    await waitFor(() => expect(lists().at(-1)?.query.page).toBe('2'));
    await screen.findByTestId('admin-listing-x20');
  });
});

describe('suspending a listing', () => {
  it('only on a live listing, with a reason and a confirmation — then the list is read again', async () => {
    await loaded();
    // Not offered on what the server would not suspend.
    expect(screen.queryByTestId('admin-listing-p2-suspend')).toBeNull();
    expect(screen.queryByTestId('admin-listing-p4-suspend')).toBeNull();

    await fireEvent.press(screen.getByTestId('admin-listing-p1-suspend'));
    const submit = screen.getByTestId('admin-listing-suspend-submit');
    // Too short a reason: not even sent.
    await fireEvent.changeText(screen.getByTestId('admin-listing-suspend-reason'), 'bad');
    expect(submit.props.accessibilityState?.disabled).toBe(true);

    await fireEvent.changeText(screen.getByTestId('admin-listing-suspend-reason'), 'Counterfeit branding reported by the brand owner.');
    await fireEvent.press(screen.getByTestId('admin-listing-suspend-submit'));
    expect(writes()).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('admin-listing-suspend-dialog-confirm'));

    await waitFor(() => expect(screen.getByTestId('admin-listings-done')).toHaveTextContent('Cordless Drill was suspended', { exact: false }));
    expect(writes()).toEqual([
      { method: 'POST', path: '/admin/products/p1/suspend', query: {}, body: { reason: 'Counterfeit branding reported by the brand owner.' } },
    ]);
    // Read again: the row now says what the server says.
    await waitFor(() => expect(screen.getByTestId('admin-listing-p1-status')).toHaveTextContent('Suspended'));
    expect(screen.getByTestId('admin-listing-p1-reason')).toHaveTextContent('Counterfeit branding', { exact: false });
  });

  it('a refusal is shown in the server\'s words, and nothing is shown as done', async () => {
    server.refuse = { status: 409, message: 'This product changed while the request was being handled. Reload it and try again.' };
    await loaded();

    await fireEvent.press(screen.getByTestId('admin-listing-p1-suspend'));
    await fireEvent.changeText(screen.getByTestId('admin-listing-suspend-reason'), 'Counterfeit branding reported by the brand owner.');
    await fireEvent.press(screen.getByTestId('admin-listing-suspend-submit'));
    await fireEvent.press(screen.getByTestId('admin-listing-suspend-dialog-confirm'));

    expect(await screen.findByTestId('admin-listing-suspend-error')).toHaveTextContent('This product changed while the request was being handled.', { exact: false });
    expect(screen.queryByTestId('admin-listings-done')).toBeNull();
    expect(screen.getByTestId('admin-listing-p1-status')).toHaveTextContent('Live');
  });

  it('a permission refusal from the server is shown, not hidden', async () => {
    server.refuse = { status: 403, message: 'You do not have permission to perform this action' };
    await loaded();

    await fireEvent.press(screen.getByTestId('admin-listing-p1-suspend'));
    await fireEvent.changeText(screen.getByTestId('admin-listing-suspend-reason'), 'Counterfeit branding reported by the brand owner.');
    await fireEvent.press(screen.getByTestId('admin-listing-suspend-submit'));
    await fireEvent.press(screen.getByTestId('admin-listing-suspend-dialog-confirm'));

    expect(await screen.findByTestId('admin-listing-suspend-error')).toHaveTextContent('You do not have permission', { exact: false });
  });
});

describe('reinstating a listing', () => {
  it('only where the server says it may go back — then it is live again', async () => {
    await loaded();
    // Its seller is suspended: the server says no, so it is not offered.
    expect(screen.queryByTestId('admin-listing-p3-reinstate')).toBeNull();

    await fireEvent.press(screen.getByTestId('admin-listing-p2-reinstate'));
    await fireEvent.changeText(screen.getByTestId('admin-listing-reinstate-note'), 'Recall lifted.');
    await fireEvent.press(screen.getByTestId('admin-listing-reinstate-submit'));
    await fireEvent.press(screen.getByTestId('admin-listing-reinstate-dialog-confirm'));

    await waitFor(() => expect(screen.getByTestId('admin-listings-done')).toHaveTextContent('Safety Helmet is live again', { exact: false }));
    expect(writes()).toEqual([{ method: 'POST', path: '/admin/products/p2/reinstate', query: {}, body: { note: 'Recall lifted.' } }]);
    await waitFor(() => expect(screen.getByTestId('admin-listing-p2-status')).toHaveTextContent('Live'));
    // Live again, so it may be suspended again.
    expect(screen.getByTestId('admin-listing-p2-suspend')).toBeTruthy();
  });
});

describe('without permission to suspend', () => {
  it('can see the listings, but is offered neither action', async () => {
    signIn(['admin:panel:access', 'product:read:any']);
    await loaded();

    expect(screen.queryByTestId('admin-listing-p1-suspend')).toBeNull();
    expect(screen.queryByTestId('admin-listing-p2-reinstate')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('without permission to read listings, the screen is not shown and nothing is asked', async () => {
    signIn(['admin:panel:access', 'product:approve']);
    await mount();

    await waitFor(() => expect(screen.queryByTestId('admin-listing-p1')).toBeNull());
    expect(lists()).toEqual([]);
  });
});
