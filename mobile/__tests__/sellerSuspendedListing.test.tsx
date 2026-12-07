import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  A SUSPENDED LISTING, FROM THE SELLER'S SIDE — the website's editor
 * ==========================================================================
 *
 * The same API and rules as `pages/vendor/VendorProductEditor.jsx`: the seller
 * is told the listing was taken down and why, and that saving a correction
 * moves it to Draft and needs review again. The edit request carries no
 * status — the server moves it — and the screen shows what the server answers:
 * Draft (with "Submit for review") on success, the refusal in its own words
 * otherwise, the listing still suspended.
 *
 * The screens, hooks, API client and query cache are the app's own; the server
 * is a stand-in that moves a corrected listing to DRAFT the way the real one does.
 */
jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    Link: ({ children }: { children: React.ReactNode }) => children,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/product/p1',
    useLocalSearchParams: () => ({}),
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/components/vendor/SellerImagePicker', () => ({ SellerImagePicker: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    user: { id: 'u1', firstName: 'Sam', roles: ['VENDOR'], permissions: ['catalog:manage'] },
    isAuthenticated: true,
    isRestoring: false,
  }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { ProductEditor } from '../src/components/vendor/ProductEditor';
import SellerProductsScreen from '../app/vendor/products';
/* eslint-enable import/first */

type Product = Record<string, unknown> & { id: string; name: string; status: string };

let server: {
  products: Product[];
  suspension: { reason: string; at: string } | null;
  requests: { method: string; path: string; body: unknown }[];
  refuse: { status: number; message: string } | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const product = (id: string, name: string, status: string): Product => ({
  id,
  name,
  sku: `SKU-${id}`,
  brand: 'Voltix',
  category: 'c1',
  description: 'A long enough description for the listing.',
  shortDescription: 'Short',
  warranty: null,
  media: [],
  channels: ['B2C'],
  b2c: { mrp: 29900, retailPrice: 24900, offerPrice: 22900, taxRateBasisPoints: 1800, minimumOrderQuantity: 1, deliveryChargeMinor: 4000, returnWindowDays: 7 },
  b2b: null,
  status,
  updatedAt: '2026-10-29T10:00:00.000Z',
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [path] = full.split('?');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.requests.push({ method, path, body });

  if (method === 'GET' && path === '/catalog/categories') {
    return json(200, { success: true, data: { categories: [{ id: 'c1', name: 'Power tools', depth: 0 }] } });
  }
  if (method === 'GET' && path === '/vendor/products') {
    const items = server.products;
    return json(200, {
      success: true,
      message: 'Products fetched',
      data: items,
      meta: { pagination: { page: 1, limit: 20, total: items.length, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
    });
  }
  const one = /^\/vendor\/products\/([^/]+)$/.exec(path);
  const found = one ? server.products.find((entry) => entry.id === one[1]) : undefined;
  if (one && !found) return json(404, { success: false, message: 'Product not found' });
  if (method === 'GET' && found) {
    return json(200, {
      success: true,
      data: {
        product: found,
        readiness: [],
        suspension: found.status === 'SUSPENDED' ? server.suspension : null,
      },
    });
  }
  if (method === 'PATCH' && found) {
    if (server.refuse) return json(server.refuse.status, { success: false, message: server.refuse.message, errors: [] });
    Object.assign(found, body as object);
    // The server's rule: a correction to a suspended (or live) listing lands in DRAFT.
    if (['SUSPENDED', 'PUBLISHED', 'APPROVED'].includes(found.status)) found.status = 'DRAFT';
    return json(200, { success: true, message: 'Product updated', data: { product: found } });
  }
  return json(404, { success: false, message: `no route for ${method} ${path}` });
};

let client: QueryClient;
beforeEach(() => {
  server = {
    products: [product('p1', 'Welding Gloves', 'SUSPENDED'), product('p2', 'Cordless Drill', 'PUBLISHED')],
    suspension: { reason: 'Counterfeit labels reported by the brand owner.', at: '2026-10-28T10:00:00.000Z' },
    requests: [],
    refuse: null,
  };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const mountEditor = (id = 'p1') =>
  render(
    <QueryClientProvider client={client}>
      <ProductEditor productId={id} />
    </QueryClientProvider>,
  );
const patches = () => server.requests.filter((request) => request.method === 'PATCH');

describe('the editor, for a suspended listing', () => {
  it('says it was taken down and why, and that a correction goes to Draft and needs review', async () => {
    await mountEditor();

    const notice = await screen.findByTestId('product-suspended-notice');
    expect(notice).toHaveTextContent('Suspended by the platform team', { exact: false });
    expect(screen.getByTestId('product-suspended-reason')).toHaveTextContent('Counterfeit labels reported by the brand owner.', { exact: false });
    expect(notice).toHaveTextContent('saving any change moves it to Draft', { exact: false });
    expect(notice).toHaveTextContent('submit it for review', { exact: false });
    // Not offered while it is suspended: the correction comes first.
    expect(screen.queryByTestId('product-submit')).toBeNull();
    expect(screen.queryByTestId('product-live')).toBeNull();
  });

  it('a saved correction sends no status, and shows the Draft the server answers — with Submit for review', async () => {
    await mountEditor();
    await screen.findByTestId('product-suspended-notice');

    await fireEvent.changeText(screen.getByTestId('product-edit-name'), 'Genuine Welding Gloves');
    await fireEvent.press(screen.getByTestId('product-details-save'));

    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0].path).toBe('/vendor/products/p1');
    expect(patches()[0].body).toMatchObject({ name: 'Genuine Welding Gloves' });
    expect(patches()[0].body).not.toHaveProperty('status');

    await waitFor(() => expect(screen.getByTestId('product-status')).toHaveTextContent(/^draft$/i));
    expect(screen.queryByTestId('product-suspended-notice')).toBeNull();
    expect(screen.getByTestId('product-submit')).toBeTruthy();
  });

  it('a refused correction is shown in the server\'s words, and the listing is still suspended', async () => {
    server.refuse = { status: 409, message: 'This product changed while the request was being handled. Reload it and try again.' };
    await mountEditor();
    await screen.findByTestId('product-suspended-notice');

    await fireEvent.changeText(screen.getByTestId('product-edit-name'), 'Genuine Welding Gloves');
    await fireEvent.press(screen.getByTestId('product-details-save'));

    expect(await screen.findByText('This product changed while the request was being handled. Reload it and try again.', { exact: false })).toBeTruthy();
    expect(screen.queryByTestId('product-details-saved')).toBeNull();
    expect(screen.getByTestId('product-status')).toHaveTextContent(/^suspended$/i);
    expect(screen.getByTestId('product-suspended-notice')).toBeTruthy();
  });

  it('a listing that is not suspended has no such notice', async () => {
    await mountEditor('p2');
    await screen.findByTestId('product-live');
    expect(screen.queryByTestId('product-suspended-notice')).toBeNull();
  });
});

describe('the product list', () => {
  it('marks a suspended listing and says how to bring it back — and only that one', async () => {
    await render(
      <QueryClientProvider client={client}>
        <SellerProductsScreen />
      </QueryClientProvider>,
    );

    const hint = await screen.findByTestId('vendor-product-p1-suspended');
    expect(hint).toHaveTextContent('Taken down by the platform team', { exact: false });
    expect(hint).toHaveTextContent('moves to Draft and needs review again', { exact: false });
    expect(screen.queryByTestId('vendor-product-p2-suspended')).toBeNull();
  });
});
