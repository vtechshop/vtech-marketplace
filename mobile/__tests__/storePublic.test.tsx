import React from 'react';
import fs from 'fs';
import path from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  PUBLIC STORES (SaaS S4a) — the website's /store/:slug and publish/pause
 * ==========================================================================
 *
 * The same public endpoints as the website (`/stores/:slug`,
 * `/stores/:slug/products`), the same seller actions (`/vendor/store/publish`,
 * `/pause`, both confirmed first), and the same one "Store not found" for
 * every store a shopper may not see. Parity checked against the web files.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };
const mockParams: Record<string, string> = {};
const mockPush = jest.fn();

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/store/anbu-fresh',
    useLocalSearchParams: () => mockParams,
  };
});
jest.mock('expo-image', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: ({ testID }: { testID?: string }) => ReactLib.createElement(View, { testID }) };
});
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: false })),
}));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { ENDPOINTS } from '../src/api/endpoints';
import { webPathToAppPath } from '../src/lib/webLinks';
import StoreScreen from '../app/store/[slug]';
import StoreSettingsScreen from '../app/vendor/store';
import type { MyStore } from '../src/features/stores/useMyStore';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const PUBLIC_STORE = {
  slug: 'anbu-fresh',
  path: '/store/anbu-fresh',
  name: 'Anbu Fresh',
  description: 'Vegetables every morning.',
  contact: { email: 'shop@example.com', phone: '9876543210', address: null },
  branding: { logo: null, banner: null },
  publishedAt: '2026-12-26T00:00:00.000Z',
};

const product = (id: string, name: string) => ({
  id,
  name,
  slug: name.toLowerCase().replace(/\s+/g, '-'),
  media: [],
  channels: ['B2C'],
  b2c: { mrp: 59900, retailPrice: 49900, offerPrice: null, minQty: 1, maxQty: 10 },
  b2b: null,
  availability: { state: 'IN_STOCK' },
});

const OWNER_STORE: Omit<MyStore, 'status'> & { status: string } = {
  id: 's1',
  slug: 'anbu-fresh',
  path: '/store/anbu-fresh',
  name: 'Anbu Fresh',
  description: '',
  contact: { email: null, phone: null, addressLine: null, city: null, state: null, pincode: null, showAddress: false },
  branding: { logo: null, banner: null },
  status: 'DRAFT',
  slugEditable: true,
  publishedAt: null,
  pausedAt: null,
  createdAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
};

type Sent = { method: string; path: string; query: string };
let server: { sent: Sent[]; publicStore: typeof PUBLIC_STORE | null; owner: typeof OWNER_STORE; ready: boolean };

/** S6a. The server's readiness checklist: all ticked, or a logo and email still missing. */
const readiness = (ready: boolean) => ({
  ready,
  checks: [
    { key: 'sellerApproved', label: 'Your seller account is approved', ok: true },
    { key: 'name', label: 'Your store has a name', ok: true },
    { key: 'slug', label: 'Your store has a valid address', ok: true },
    { key: 'logo', label: 'Your store has a logo', ok: ready },
    { key: 'contactEmail', label: 'Your store has a contact email', ok: ready },
    { key: 'publishedProduct', label: 'At least one of your products is on sale', ok: true },
  ],
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init: { method?: string } = {}) => {
  const [route, query = ''] = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?');
  const method = init.method ?? 'GET';
  server.sent.push({ method, path: route, query });

  if (route === '/stores/anbu-fresh' || route === '/stores/anbu-fresh/products') {
    if (!server.publicStore) return json(404, { success: false, code: 'STORE_NOT_FOUND', message: 'Store not found' });
    if (route.endsWith('/products')) {
      const q = new URLSearchParams(query).get('q');
      const items = [product('p1', 'Fresh Tomato'), product('p2', 'Green Chilli')].filter(
        (item) => !q || item.name.toLowerCase().includes(q.toLowerCase()),
      );
      return json(200, {
        success: true,
        data: items,
        meta: { pagination: { page: 1, limit: 20, total: items.length, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
      });
    }
    return json(200, { success: true, data: { store: server.publicStore } });
  }
  if (route.startsWith('/stores/')) return json(404, { success: false, code: 'STORE_NOT_FOUND', message: 'Store not found' });
  if (route === '/vendor/store' && method === 'GET') return json(200, { success: true, data: { store: server.owner } });
  if (route === '/vendor/store/readiness') return json(200, { success: true, data: { readiness: readiness(server.ready) } });
  if (route === '/platform/features') return json(200, { success: true, data: { features: { stores: true } } });
  if (route === '/vendor/store/publish' && method === 'POST') {
    server.owner = { ...server.owner, status: 'PUBLISHED', slugEditable: false, publishedAt: '2026-12-26T01:00:00.000Z' };
    return json(200, { success: true, data: { store: server.owner } });
  }
  if (route === '/vendor/store/pause' && method === 'POST') {
    server.owner = { ...server.owner, status: 'PAUSED', pausedAt: '2026-12-26T02:00:00.000Z' };
    return json(200, { success: true, data: { store: server.owner } });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], publicStore: { ...PUBLIC_STORE }, owner: { ...OWNER_STORE }, ready: true };
  mockParams.slug = 'anbu-fresh';
  mockPush.mockClear();
  mockAuth.user = {
    id: 'u1',
    firstName: 'Ava',
    roles: ['VENDOR'],
    permissions: ['store:read:own', 'store:manage', 'store:publish'],
  };
  setAccessToken('access-1');
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  global.fetch = jest.fn(answer) as unknown as typeof fetch;
});
afterEach(() => {
  client.clear();
  setAccessToken(null);
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const writes = () => server.sent.filter((request) => request.method !== 'GET').map((r) => `${r.method} ${r.path}`);

describe('a store, as shoppers see it', () => {
  it('shows the store and its own products', async () => {
    await render(<StoreScreen />, { wrapper });

    await screen.findByTestId('store-public-name', {}, { timeout: 5000 });
    expect(screen.getByTestId('store-public-name')).toHaveTextContent('Anbu Fresh');
    expect(screen.getByTestId('store-public-description')).toHaveTextContent('Vegetables every morning.');
    expect(within(screen.getByTestId('store-public-contact')).getByText('9876543210')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId('store-public-product')).toHaveLength(2));
    expect(screen.getByTestId('store-public-count')).toHaveTextContent('2 products');
    expect(server.sent.some((r) => r.path === '/stores/anbu-fresh/products' && /sort=newest/.test(r.query))).toBe(true);
  });

  it('searches within the store', async () => {
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('store-public-search', {}, { timeout: 5000 });

    await fireEvent.changeText(screen.getByTestId('store-public-search'), 'tomato');
    await fireEvent(screen.getByTestId('store-public-search'), 'submitEditing');

    await waitFor(() => expect(screen.getAllByTestId('store-public-product')).toHaveLength(1));
    expect(screen.getByText('Fresh Tomato')).toBeTruthy();
  });

  it('shows "Store not found" for a store a shopper may not see', async () => {
    server.publicStore = null;
    await render(<StoreScreen />, { wrapper });

    await screen.findByTestId('store-not-found', {}, { timeout: 5000 });
    expect(screen.queryByTestId('store-public')).toBeNull();
    expect(server.sent.filter((r) => r.path === '/stores/anbu-fresh')).toHaveLength(1);
  });

  it('opens from a khirana.in/store/<slug> link', () => {
    expect(webPathToAppPath('/store/anbu-fresh')).toBe('/store/anbu-fresh');
    expect(read('mobile/app/_layout.tsx')).toContain('name="store/[slug]"');
  });
});

describe('before a store can open (S6a)', () => {
  it('lists what is missing, and Publish stays off until every item is ticked', async () => {
    server.ready = false;
    await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-readiness', {}, { timeout: 5000 });

    expect(screen.getByText('Before your store can open:')).toBeTruthy();
    expect(screen.getByTestId('store-readiness-logo').props.accessibilityLabel).toBe('To do: Your store has a logo');
    expect(screen.getByTestId('store-readiness-publishedProduct').props.accessibilityLabel).toBe(
      'Done: At least one of your products is on sale',
    );
    expect(screen.getByTestId('store-publish').props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByTestId('store-publish'));
    expect(screen.queryByText('Open your store to shoppers?')).toBeNull();
    expect(writes()).toEqual([]);
  }, 15000);

  it('asks the same readiness endpoint as the website', () => {
    expect(ENDPOINTS.vendor.store.readiness).toBe('/vendor/store/readiness');
    expect(read('client/src/api/endpoints.js')).toContain("readiness: '/vendor/store/readiness'");
    expect(read('server/src/modules/vendor/store/vendorStore.routes.js')).toContain("router.get('/readiness'");
  });
});

describe('opening the store from Store settings', () => {
  it('publishes after confirming, then offers Pause and View your store', async () => {
    await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-visibility', {}, { timeout: 5000 });
    expect(screen.getByTestId('store-visibility-status')).toHaveTextContent(/^draft$/i);
    // S6a. The checklist first: everything is ticked.
    await screen.findByTestId('store-readiness', {}, { timeout: 5000 });
    expect(screen.getByText('Your store is ready to open.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('store-publish'));
    expect(screen.getByText('Open your store to shoppers?')).toBeTruthy();
    expect(writes()).toEqual([]);
    await fireEvent.press(screen.getByTestId('store-visibility-dialog-confirm'));

    await waitFor(() => expect(screen.getByTestId('store-visibility-status')).toHaveTextContent(/^open$/i));
    expect(writes()).toEqual(['POST /vendor/store/publish']);
    expect(screen.queryByTestId('store-slug-input')).toBeNull();

    await fireEvent.press(screen.getByTestId('store-view-link'));
    expect(mockPush).toHaveBeenCalledWith('/store/anbu-fresh');

    await fireEvent.press(screen.getByTestId('store-pause'));
    await fireEvent.press(screen.getByTestId('store-visibility-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('store-visibility-status')).toHaveTextContent(/^paused$/i));
    expect(writes()).toEqual(['POST /vendor/store/publish', 'POST /vendor/store/pause']);
    expect(screen.getByTestId('store-publish')).toHaveTextContent(/Reopen store/);
  });

  it('cancelling sends nothing, and without store:publish there is no button', async () => {
    await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-readiness', {}, { timeout: 5000 });
    await fireEvent.press(screen.getByTestId('store-publish'));
    await fireEvent.press(screen.getByTestId('store-visibility-dialog-cancel'));
    expect(writes()).toEqual([]);

    client.clear();
    mockAuth.user = { id: 'u1', roles: ['VENDOR'], permissions: ['store:read:own', 'store:manage'] };
    screen.unmount();
    await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-visibility', {}, { timeout: 5000 });
    expect(screen.queryByTestId('store-publish')).toBeNull();
  });
});

describe('parity with the website and the server', () => {
  it('uses the same endpoints', () => {
    const web = read('client/src/api/endpoints.js');
    expect(ENDPOINTS.stores.bySlug('anbu-fresh')).toBe('/stores/anbu-fresh');
    expect(ENDPOINTS.stores.products('anbu-fresh')).toBe('/stores/anbu-fresh/products');
    expect(web).toContain('`/stores/${encodeURIComponent(slug)}`');
    expect(web).toContain('`/stores/${encodeURIComponent(slug)}/products`');
    for (const value of [ENDPOINTS.vendor.store.publish, ENDPOINTS.vendor.store.pause]) {
      expect(web).toContain(`'${value}'`);
    }
  });

  it('holds the same publish permission as the server and the website', () => {
    for (const file of ['server/src/constants/permissions.js', 'client/src/constants/roles.js']) {
      expect(read(file)).toContain("'store:publish'");
    }
  });

  it('draws the same parts as the website', () => {
    const webPage = read('client/src/pages/StorePage.jsx');
    const webSettings = read('client/src/pages/vendor/VendorStoreSettings.jsx');
    // S6b. The header moved to a shared component (the owner's preview draws it too).
    // S6c. The screen's body too (the store's every-product screen shares it).
    const mobilePage = read('mobile/src/features/stores/StoreFront.tsx') + read('mobile/src/features/stores/StoreHeader.tsx');
    const mobileSettings = read('mobile/app/vendor/store.tsx');
    for (const id of [
      'store-public',
      'store-public-name',
      'store-public-description',
      'store-public-contact',
      'store-public-search',
      'store-public-count',
      'store-public-empty',
      'store-not-found',
    ]) {
      expect(webPage).toContain(`"${id}"`);
      expect(mobilePage).toContain(`"${id}"`);
    }
    for (const id of ['store-visibility', 'store-visibility-status', 'store-publish', 'store-pause', 'store-view-link']) {
      expect(webSettings).toContain(`"${id}"`);
      expect(mobileSettings).toContain(`"${id}"`);
    }
  });
});
