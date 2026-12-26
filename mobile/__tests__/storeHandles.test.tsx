import React from 'react';
import fs from 'fs';
import path from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  STORE PRODUCT ADDRESSES AND THE STORE DIRECTORY (SaaS S4b)
 * ==========================================================================
 *
 * The website's /store/:slug/products/:ref and /stores, on a phone: the same
 * public endpoints, the same paths (so a khirana.in link opens the matching
 * screen), the directory only while `stores` AND `storeDirectory` are on.
 * Parity checked against the web files.
 */
const mockParams: Record<string, string> = {};
const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
    usePathname: () => '/stores',
    useLocalSearchParams: () => mockParams,
  };
});
jest.mock('expo-image', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: ({ testID }: { testID?: string }) => ReactLib.createElement(View, { testID }) };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

/* eslint-disable import/first */
import { webPathToAppPath } from '../src/lib/webLinks';
import StoreProductScreen from '../app/store/[slug]/products/[ref]';
import StoresDirectoryScreen from '../app/stores';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const STORE = {
  slug: 'anbu-fresh',
  path: '/store/anbu-fresh',
  name: 'Anbu Fresh',
  description: 'Vegetables every morning.',
  contact: { email: null, phone: null, address: null },
  branding: { logo: null, banner: null },
  publishedAt: '2026-12-26T00:00:00.000Z',
};
const DIRECTORY = [
  { slug: 'anbu-fresh', path: '/store/anbu-fresh', name: 'Anbu Fresh', description: 'Vegetables.', logo: null },
  { slug: 'kumar-agencies', path: '/store/kumar-agencies', name: 'Kumar Agencies', description: '', logo: null },
];

type Sent = { method: string; path: string; query: string };
let server: { sent: Sent[]; features: Record<string, boolean>; storeOpen: boolean };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const page = (items: unknown[]) => ({
  pagination: { page: 1, limit: 24, total: items.length, totalPages: 1, hasNextPage: false, hasPrevPage: false },
});

const answer = async (url: unknown, init: { method?: string } = {}) => {
  const [route, query = ''] = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?');
  const method = init.method ?? 'GET';
  server.sent.push({ method, path: route, query });

  if (route === '/platform/features') return json(200, { success: true, data: { features: server.features } });
  if (route === '/stores') {
    if (!server.features.stores || !server.features.storeDirectory) {
      return json(404, { success: false, code: 'NOT_FOUND', message: 'Not found' });
    }
    const q = new URLSearchParams(query).get('q');
    const items = DIRECTORY.filter((store) => !q || store.name.toLowerCase().includes(q.toLowerCase()));
    return json(200, { success: true, data: items, meta: page(items) });
  }
  const match = route.match(/^\/stores\/([^/]+)\/products\/([^/]+)$/);
  if (match) {
    if (match[1] !== 'anbu-fresh' || !server.storeOpen) {
      return json(404, { success: false, code: 'STORE_NOT_FOUND', message: 'Store not found' });
    }
    if (match[2] === 'fresh-tomato' || match[2] === 'p1') {
      return json(200, {
        success: true,
        data: { product: { id: 'p1', name: 'Fresh Tomato' }, handle: 'fresh-tomato', store: STORE },
      });
    }
    return json(404, { success: false, code: 'NOT_FOUND', message: 'Product not found' });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], features: { stores: true, storeDirectory: true }, storeOpen: true };
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockPush.mockClear();
  mockReplace.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => client.clear());

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

/* ========================================================================== *
 * A store's product, by its handle
 * ========================================================================== */

describe("a store's product address", () => {
  it('finds the product by its handle and opens the usual product screen', async () => {
    Object.assign(mockParams, { slug: 'anbu-fresh', ref: 'fresh-tomato' });
    await render(<StoreProductScreen />, { wrapper });

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/product/p1'), { timeout: 5000 });
    expect(server.sent.map((r) => r.path)).toContain('/stores/anbu-fresh/products/fresh-tomato');
  });

  it('says "Product not available" for a product this store does not sell, with a way back', async () => {
    Object.assign(mockParams, { slug: 'anbu-fresh', ref: 'their-onion' });
    await render(<StoreProductScreen />, { wrapper });

    await screen.findByTestId('store-product-not-found', {}, { timeout: 5000 });
    expect(mockReplace).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('store-product-back'));
    expect(mockReplace).toHaveBeenCalledWith('/store/anbu-fresh');
  });

  it('says "Store not found" when the store is hidden', async () => {
    server.storeOpen = false;
    Object.assign(mockParams, { slug: 'anbu-fresh', ref: 'fresh-tomato' });
    await render(<StoreProductScreen />, { wrapper });

    await screen.findByTestId('store-not-found', {}, { timeout: 5000 });
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('opens from a khirana.in/store/<slug>/products/<handle> link: the same path', () => {
    expect(webPathToAppPath('/store/anbu-fresh/products/fresh-tomato')).toBe('/store/anbu-fresh/products/fresh-tomato');
    expect(fs.existsSync(path.join(ROOT, 'mobile/app/store/[slug]/products/[ref].tsx'))).toBe(true);
    expect(read('client/src/app/router.jsx')).toContain("path: 'store/:slug/products/:ref'");
    expect(read('mobile/app/_layout.tsx')).toContain('name="store/[slug]/products/[ref]"');
  });
});

/* ========================================================================== *
 * The directory
 * ========================================================================== */

describe('the store directory', () => {
  it('lists the open stores and opens one', async () => {
    await render(<StoresDirectoryScreen />, { wrapper });

    await waitFor(() => expect(screen.getAllByTestId('stores-directory-item')).toHaveLength(2), { timeout: 5000 });
    expect(screen.getByText('Anbu Fresh')).toBeTruthy();
    expect(server.sent.some((r) => r.path === '/stores' && /sort=newest/.test(r.query))).toBe(true);

    await fireEvent.press(screen.getAllByTestId('stores-directory-item')[1]);
    expect(mockPush).toHaveBeenCalledWith('/store/kumar-agencies');
  });

  it('searches by name, and says when nothing matches', async () => {
    await render(<StoresDirectoryScreen />, { wrapper });
    await screen.findByTestId('stores-directory-search', {}, { timeout: 5000 });
    const search = () => screen.getByTestId('stores-directory-search');

    await fireEvent.changeText(search(), 'kum');
    await fireEvent(search(), 'submitEditing');
    await waitFor(() => expect(screen.getAllByTestId('stores-directory-item')).toHaveLength(1));
    expect(screen.getByText('Kumar Agencies')).toBeTruthy();
    expect(server.sent.some((r) => r.path === '/stores' && /q=kum/.test(r.query))).toBe(true);

    await fireEvent.changeText(search(), 'zzzz');
    await fireEvent(search(), 'submitEditing');
    await screen.findByTestId('stores-directory-empty');
    expect(screen.getByTestId('stores-directory-empty')).toHaveTextContent(/No store matches/);
  });

  it.each([
    ['stores is off', { stores: false, storeDirectory: true }],
    ['storeDirectory is off', { stores: true, storeDirectory: false }],
  ])('shows nothing and asks for nothing while %s', async (_label, features) => {
    server.features = features;
    await render(<StoresDirectoryScreen />, { wrapper });

    await screen.findByTestId('stores-directory-off', {}, { timeout: 5000 });
    expect(server.sent.some((r) => r.path === '/stores')).toBe(false);
  }, 15000);

  it('is offered on Home only while both switches are on, like the website header', () => {
    const home = read('mobile/app/(tabs)/index.tsx');
    expect(home).toContain("useFeatureOn('stores')");
    expect(home).toContain("useFeatureOn('storeDirectory')");
    expect(home).toContain('storesOn && directoryOn');
    expect(home).toContain("router.push('/stores'");
    expect(read('client/src/components/layout/Navbar.jsx')).toContain("features: ['stores', 'storeDirectory']");
    expect(webPathToAppPath('/stores')).toBe('/stores');
    expect(read('mobile/app/_layout.tsx')).toContain('name="stores"');
  });
});

/* ========================================================================== *
 * Parity with the website
 * ========================================================================== */

describe('the same as the website', () => {
  it('calls the same endpoints', () => {
    const web = read('client/src/api/endpoints.js');
    const mobile = read('mobile/src/api/endpoints.ts');
    for (const source of [web, mobile]) {
      expect(source).toContain('`/stores/${encodeURIComponent(slug)}/products/${encodeURIComponent(ref)}`');
      expect(source).toContain("directory: '/stores'");
    }
  });

  it('draws the same parts', () => {
    const webProduct = read('client/src/pages/StoreProductPage.jsx');
    const mobileProduct = read('mobile/app/store/[slug]/products/[ref].tsx');
    for (const id of ['store-product-not-found', 'store-product-error', 'store-not-found']) {
      if (id !== 'store-not-found') expect(webProduct).toContain(`"${id}"`);
      expect(mobileProduct).toContain(`"${id}"`);
    }
    const webDirectory = read('client/src/pages/StoresDirectory.jsx');
    const mobileDirectory = read('mobile/app/stores.tsx');
    for (const id of [
      'stores-directory',
      'stores-directory-off',
      'stores-directory-search',
      'stores-directory-empty',
      'stores-directory-list',
      'stores-directory-item',
    ]) {
      expect(webDirectory).toContain(`"${id}"`);
      expect(mobileDirectory).toContain(`"${id}"`);
    }
  });
});
