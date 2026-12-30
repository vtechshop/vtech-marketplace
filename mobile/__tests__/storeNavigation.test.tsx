import React from 'react';
import fs from 'fs';
import path from 'path';
import { StyleSheet } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  STORE MENUS, COLLECTION PAGES AND STORE PAGES (SaaS S6c) — on a phone
 * ==========================================================================
 *
 *   the store screen draws the header menu and footer the server resolved,
 *     and the marketplace's policy pages, opened through the app's own screens
 *   nothing is drawn while the builder is off (navigation null)
 *   a collection's own screen: its products in the store's theme, its sorts,
 *     and one "not found" for anything the server will not show
 *   the About page (as text, never markup) and the Contact page
 *   the seller edits menus, the About page, and category collections, in the
 *     server's shape, and the server's problems are shown on their menu item
 *   the same endpoints, limits and handle rule as the website and the server
 */
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockParams: Record<string, string> = {};

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
    usePathname: () => '/vendor/store-navigation',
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
jest.mock('../src/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    user: { id: 'u1', roles: ['VENDOR'], permissions: ['store:read:own', 'store:manage', 'store:publish'] },
    isAuthenticated: true,
    isRestoring: false,
  }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { ENDPOINTS } from '../src/api/endpoints';
import { HANDLE_PATTERN, NAVIGATION_LIMITS, COLLECTION_LIMITS } from '../src/features/stores/sectionCatalog';
import StoreScreen from '../app/store/[slug]';
import StoreCollectionScreen from '../app/store/[slug]/collections/[ref]';
import StoreInfoScreen from '../app/store/[slug]/pages/[page]';
import StoreNavigationScreen from '../app/vendor/store-navigation';
import StorePagesScreen from '../app/vendor/store-pages';
import StoreCollectionsScreen from '../app/vendor/store-collections';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const BRAND = '#4c1d95';
const THEME = {
  preset: 'bold',
  headingFont: 'bricolage',
  radius: { name: 'sharp', control: 2, card: 4, panel: 6 },
  colors: { brand: BRAND, onBrand: '#ffffff', accent: '#fb923c', onAccent: '#121e1f', surface: '#ffffff', ink: '#121e1f' },
  scale: {
    brand: { '50': '#f5f3ff', '200': '#ddd6fe', '600': BRAND, '800': '#2e1065' },
    accent: { '50': '#fff7ed', '400': '#fb923c', '800': '#9a3412' },
  },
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

const POLICIES = [
  { key: 'returns', label: 'Returns and replacement', href: '/return-replacement-policy' },
  { key: 'refunds', label: 'Refund policy', href: '/refund-policy' },
];
const NAVIGATION = {
  header: [
    { label: 'Home', link: { kind: 'storeHome', href: '/store/anbu-fresh' } },
    { label: 'Mangoes', link: { kind: 'collection', href: '/store/anbu-fresh/collections/mangoes' } },
  ],
  footer: [{ label: 'About us', link: { kind: 'page', href: '/store/anbu-fresh/pages/about' } }],
  policies: POLICIES,
};

const STORE = (navigation: unknown) => ({
  slug: 'anbu-fresh',
  path: '/store/anbu-fresh',
  name: 'Anbu Fresh',
  description: '',
  contact: { email: 'shop@example.com', phone: '9876543210', address: null },
  branding: { logo: null, banner: null },
  publishedAt: '2026-12-26T00:00:00.000Z',
  theme: THEME,
  sections: null,
  navigation,
});

type Sent = { method: string; path: string; body: unknown; query: string };
let server: {
  sent: Sent[];
  navigation: unknown;
  draftNavigation: { header: unknown[]; footer: unknown[] } | null;
  draftPages: { about: { heading: string | null; body: string } | null } | null;
  navigationError: unknown | null;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const designJSON = () => ({
  draft: {
    theme: { preset: 'bold', brand: BRAND, accent: null, headingFont: null, radius: null },
    homepage: { sections: [] },
    navigation: server.draftNavigation,
    pages: server.draftPages,
  },
  published: null,
  version: 1,
  publishedAt: null,
  draftUpdatedAt: null,
  restoredFrom: null,
  hasUnpublishedChanges: true,
  resolved: { draft: { ...THEME, contrast: [], readable: true }, published: null },
  canPublish: true,
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const full = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '');
  const [route, query = ''] = full.split('?');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: route, body, query });

  if (route === '/platform/features') return json(200, { success: true, data: { features: { stores: true, storeBuilder: true } } });
  if (route === '/stores/anbu-fresh') return json(200, { success: true, data: { store: STORE(server.navigation) } });
  if (route === '/stores/anbu-fresh/products') {
    return json(200, {
      success: true,
      data: [product('p9', 'Coconut')],
      meta: { pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
    });
  }
  if (route === '/stores/anbu-fresh/collections/mangoes') {
    const sort = new URLSearchParams(query).get('sort') ?? 'featured';
    const list = sort === 'price_asc' ? [product('p2', 'Totapuri'), product('p1', 'Alphonso')] : [product('p1', 'Alphonso'), product('p2', 'Totapuri')];
    return json(200, {
      success: true,
      data: list,
      meta: {
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1, hasNextPage: false, hasPrevPage: false },
        handles: { p1: 'alphonso', p2: 'totapuri' },
        sort,
        collection: { ref: 'mangoes', title: 'Mangoes', description: 'From our farm', kind: 'MANUAL' },
        store: STORE(NAVIGATION),
      },
    });
  }
  if (route.startsWith('/stores/anbu-fresh/collections/')) {
    return json(404, { success: false, code: 'COLLECTION_NOT_FOUND', message: 'Collection not found' });
  }
  if (route === '/stores/anbu-fresh/pages/about') {
    return json(200, {
      success: true,
      data: { page: { key: 'about', heading: 'Our story', body: '**Since 1990** <script>x</script>\n- Fresh' }, store: STORE(NAVIGATION) },
    });
  }
  if (route === '/stores/anbu-fresh/pages/contact') {
    return json(200, {
      success: true,
      data: { page: { key: 'contact', heading: 'Contact', email: 'shop@example.com', phone: '9876543210', address: null }, store: STORE(NAVIGATION) },
    });
  }
  if (route.startsWith('/stores/anbu-fresh/pages/')) {
    return json(404, { success: false, code: 'PAGE_NOT_FOUND', message: 'Page not found' });
  }
  if (route === '/vendor/store/design' && method === 'GET') {
    return json(200, { success: true, data: { design: designJSON(), themes: [], references: { products: {} } } });
  }
  if (route === '/vendor/store/design/navigation' && method === 'PUT') {
    if (server.navigationError) return json(422, server.navigationError);
    server.draftNavigation = body as { header: unknown[]; footer: unknown[] };
    return json(200, { success: true, data: { design: designJSON(), references: { products: {} } } });
  }
  if (route === '/vendor/store/design/pages' && method === 'PUT') {
    server.draftPages = body as { about: { heading: string | null; body: string } | null };
    return json(200, { success: true, data: { design: designJSON(), references: { products: {} } } });
  }
  if (route === '/vendor/store/design/collections' && method === 'GET') {
    return json(200, {
      success: true,
      data: {
        collections: [
          { id: 'c1', title: 'Mangoes', handle: 'mangoes', ref: 'mangoes', kind: 'MANUAL', category: null, visible: true, productCount: 2 },
          { id: 'c2', title: 'Old stock', handle: 'old-stock', ref: 'old-stock', kind: 'MANUAL', category: null, visible: false, productCount: 0 },
        ],
      },
    });
  }
  if (route === '/vendor/store/design/collections' && method === 'POST') {
    return json(201, { success: true, data: { collection: { id: 'c3', ...(body as object), productCount: 0 } } });
  }
  if (route === '/catalog/categories') {
    return json(200, { success: true, data: { categories: [{ id: 'cat1', name: 'Fruits' }] } });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], navigation: NAVIGATION, draftNavigation: null, draftPages: null, navigationError: null };
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockParams.slug = 'anbu-fresh';
  mockPush.mockReset();
  mockReplace.mockReset();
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
const writes = () => server.sent.filter((request) => request.method !== 'GET');
const styleOf = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style) as Record<string, unknown>;
const choose = async (testID: string, value: string) => {
  await fireEvent.press(screen.getByTestId(testID));
  await fireEvent.press(await screen.findByTestId(`${testID}-option-${value}`));
};

/* ------------------------------------------------------------- the menus */

describe('The store’s menus', () => {
  it('draws the header menu and footer the server resolved, and opens them in the app', async () => {
    await render(<StoreScreen />, { wrapper });
    expect(await screen.findByTestId('store-menu', {}, { timeout: 15000 })).toBeTruthy();
    expect(screen.getByTestId('store-menu-link-0')).toHaveTextContent(/Home/);
    expect(screen.getByTestId('store-menu-link-1')).toHaveTextContent(/Mangoes/);
    await fireEvent.press(screen.getByTestId('store-menu-link-1'));
    expect(mockPush).toHaveBeenCalledWith('/store/anbu-fresh/collections/mangoes');

    expect(await screen.findByTestId('store-footer')).toBeTruthy();
    expect(screen.getByTestId('store-footer-link-0')).toHaveTextContent(/About us/);
    expect(screen.getByTestId('store-footer-policies')).toHaveTextContent(/Anbu Fresh/);
    // The policies are the marketplace's own screens in the app.
    await fireEvent.press(screen.getByTestId('store-policy-refunds'));
    expect(mockPush).toHaveBeenLastCalledWith('/legal/refund-policy');
  }, 20000);

  it('draws no menus while the store builder is off', async () => {
    server.navigation = null;
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('add-to-cart-p9', {}, { timeout: 5000 });
    expect(screen.queryByTestId('store-menu')).toBeNull();
    expect(screen.queryByTestId('store-footer')).toBeNull();
  });
});

/* ------------------------------------------------------ collection pages */

describe('A collection’s own screen', () => {
  it('lists its products in the store’s theme, with its sorts', async () => {
    mockParams.ref = 'mangoes';
    await render(<StoreCollectionScreen />, { wrapper });
    expect(await screen.findByTestId('store-collection-title', {}, { timeout: 5000 })).toHaveTextContent(/Mangoes/);
    expect(screen.getByTestId('store-collection-description')).toHaveTextContent(/From our farm/);
    expect(screen.getByTestId('store-collection-count')).toHaveTextContent(/2/);
    expect(styleOf('add-to-cart-p1').backgroundColor).toBe(BRAND);

    await fireEvent.press(screen.getByTestId('store-collection-sort-price_asc'));
    await waitFor(() =>
      expect(server.sent.some((request) => request.path === '/stores/anbu-fresh/collections/mangoes' && /sort=price_asc/.test(request.query))).toBe(true),
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('one “not found” for a hidden or unknown collection', async () => {
    mockParams.ref = 'old-stock';
    await render(<StoreCollectionScreen />, { wrapper });
    expect(await screen.findByTestId('store-collection-not-found', {}, { timeout: 5000 })).toBeTruthy();
  });
});

/* ----------------------------------------------------------- store pages */

describe('The About and Contact pages', () => {
  it('the About page is drawn as text, never as markup', async () => {
    mockParams.page = 'about';
    await render(<StoreInfoScreen />, { wrapper });
    expect(await screen.findByTestId('store-page-title', {}, { timeout: 5000 })).toHaveTextContent(/Our story/);
    expect(screen.getByTestId('store-page-body')).toHaveTextContent(/Since 1990.*<script>x<\/script>/);
    expect(screen.getByTestId('store-footer')).toBeTruthy();
  });

  it('the Contact page shows the store’s contact details', async () => {
    mockParams.page = 'contact';
    await render(<StoreInfoScreen />, { wrapper });
    expect(await screen.findByTestId('store-page-contact-details', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByTestId('store-page-email')).toHaveTextContent(/shop@example.com/);
    expect(screen.getByTestId('store-page-phone')).toHaveTextContent(/9876543210/);
  });

  it('any other page is not found, without asking the server', async () => {
    mockParams.page = 'returns';
    await render(<StoreInfoScreen />, { wrapper });
    expect(await screen.findByTestId('store-page-not-found', {}, { timeout: 5000 })).toBeTruthy();
    expect(server.sent.some((request) => request.path.includes('/pages/'))).toBe(false);
  });
});

/* ----------------------------------------------------- the seller's side */

describe('The menus editor', () => {
  const loaded = async () => {
    await render(<StoreNavigationScreen />, { wrapper });
    await screen.findByTestId('navigation-header-add', {}, { timeout: 5000 });
  };

  it('adds, names, links and moves menu items, then saves them in the server’s shape', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('navigation-header-add'));
    await fireEvent.changeText(screen.getByTestId('navigation-header-label-0'), 'Home');
    await fireEvent.press(screen.getByTestId('navigation-header-add'));
    await fireEvent.changeText(screen.getByTestId('navigation-header-label-1'), 'Mangoes');
    await choose('navigation-header-link-1-kind', 'collection');
    await choose('navigation-header-link-1-collection', 'c1');
    await fireEvent.press(screen.getByTestId('navigation-header-up-1'));

    await fireEvent.press(screen.getByTestId('navigation-footer-add'));
    await fireEvent.changeText(screen.getByTestId('navigation-footer-label-0'), 'Our story');
    await choose('navigation-footer-link-0-kind', 'page');
    await choose('navigation-footer-link-0-page', 'about');

    await fireEvent.press(screen.getByTestId('navigation-save'));
    expect(await screen.findByTestId('navigation-notice')).toBeTruthy();
    const put = writes().find((request) => request.path === '/vendor/store/design/navigation');
    expect(put?.method).toBe('PUT');
    expect(put?.body).toEqual({
      header: [
        { label: 'Mangoes', link: { kind: 'collection', collectionId: 'c1' } },
        { label: 'Home', link: { kind: 'storeHome' } },
      ],
      footer: [{ label: 'Our story', link: { kind: 'page', page: 'about' } }],
    });

    // A menu item must lead somewhere: "No link" is not offered.
    await fireEvent.press(screen.getByTestId('navigation-header-link-0-kind'));
    expect(screen.queryByTestId('navigation-header-link-0-kind-option-none')).toBeNull();
  });

  it('shows the server’s problems on the menu item they belong to', async () => {
    server.draftNavigation = { header: [{ label: 'Gone', link: { kind: 'collection', collectionId: 'c9' } }], footer: [] };
    server.navigationError = {
      success: false,
      code: 'NAVIGATION_INVALID',
      message: 'Some links need attention.',
      errors: [{ field: 'navigation.header.0.link', message: 'This collection no longer exists.' }],
    };
    await loaded();
    await fireEvent.changeText(screen.getByTestId('navigation-header-label-0'), 'Gone now');
    await fireEvent.press(screen.getByTestId('navigation-save'));
    expect(await screen.findByTestId('navigation-header-problems-0')).toHaveTextContent(/no longer exists/);
    expect(screen.getByTestId('navigation-error')).toHaveTextContent(/Some links need attention/);
  });
});

describe('The About page editor', () => {
  it('saves the About page in the server’s shape, and removes it', async () => {
    await render(<StorePagesScreen />, { wrapper });
    await fireEvent.changeText(await screen.findByTestId('pages-about-body', {}, { timeout: 5000 }), '**Since 1990**');
    expect(screen.getByTestId('pages-about-preview')).toHaveTextContent(/Since 1990/);
    await fireEvent.press(screen.getByTestId('pages-save'));
    expect(await screen.findByTestId('pages-notice')).toBeTruthy();
    expect(writes().find((request) => request.path === '/vendor/store/design/pages')?.body).toEqual({
      about: { heading: null, body: '**Since 1990**' },
    });

    await fireEvent.press(await screen.findByTestId('pages-remove'));
    await waitFor(() => expect(writes().filter((request) => request.path === '/vendor/store/design/pages').at(-1)?.body).toEqual({ about: null }));
  });
});

describe('Collections, S6c', () => {
  it('makes a category collection with its own web address, in the server’s shape', async () => {
    await render(<StoreCollectionsScreen />, { wrapper });
    expect(await screen.findByTestId('collections-hidden', {}, { timeout: 5000 })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('collections-new'));
    await fireEvent.changeText(screen.getByTestId('collections-title'), 'All fruit');
    await fireEvent.changeText(screen.getByTestId('collections-handle'), 'Fruit--');
    expect(screen.getByTestId('collections-save')).toBeDisabled();
    await fireEvent.changeText(screen.getByTestId('collections-handle'), 'all-fruit');
    await choose('collections-kind', 'CATEGORY');
    await choose('collections-category', 'cat1');
    await fireEvent.press(screen.getByTestId('collections-save'));
    await waitFor(() =>
      expect(writes().find((request) => request.path === '/vendor/store/design/collections')?.body).toEqual({
        title: 'All fruit',
        description: '',
        kind: 'CATEGORY',
        visible: true,
        handle: 'all-fruit',
        productIds: [],
        categoryId: 'cat1',
      }),
    );
  });
});

/* --------------------------------------------------------------- parity */

describe('Parity with the website and the server', () => {
  it('uses the same endpoints as the website', () => {
    const web = read('client/src/api/endpoints.js');
    expect(ENDPOINTS.vendor.store.design.navigation).toBe('/vendor/store/design/navigation');
    expect(ENDPOINTS.vendor.store.design.pages).toBe('/vendor/store/design/pages');
    expect(web).toContain("'/vendor/store/design/navigation'");
    expect(web).toContain("'/vendor/store/design/pages'");
    expect(ENDPOINTS.stores.collection('anbu-fresh', 'mangoes')).toBe('/stores/anbu-fresh/collections/mangoes');
    expect(ENDPOINTS.stores.page('anbu-fresh', 'about')).toBe('/stores/anbu-fresh/pages/about');
    expect(web).toMatch(/\/collections\/\$\{/);
    expect(web).toMatch(/\/pages\/\$\{/);
  });

  it('keeps the server’s limits and handle rule', () => {
    const constants = read('server/src/constants/storeSections.js');
    expect(constants).toMatch(new RegExp(`headerMax: ${NAVIGATION_LIMITS.headerMax}\\b`));
    expect(constants).toMatch(new RegExp(`footerMax: ${NAVIGATION_LIMITS.footerMax}\\b`));
    expect(constants).toMatch(new RegExp(`labelMax: ${NAVIGATION_LIMITS.labelMax}\\b`));
    expect(constants).toMatch(new RegExp(`aboutBodyMax: ${NAVIGATION_LIMITS.aboutBodyMax}\\b`));
    expect(constants).toMatch(new RegExp(`handleMax: ${COLLECTION_LIMITS.handleMax}\\b`));
    expect(constants).toContain(HANDLE_PATTERN.source);
    for (const good of ['mangoes', 'a', 'summer-2026']) expect(HANDLE_PATTERN.test(good)).toBe(true);
    for (const bad of ['Mangoes', 'a--b', '-a', 'a-', '']) expect(HANDLE_PATTERN.test(bad)).toBe(false);
  });

  it('keeps the website’s test ids for the menus and the store pages', () => {
    const webNav = read('client/src/pages/vendor/VendorStoreNavigation.jsx');
    const appNav = read('mobile/app/vendor/store-navigation.tsx');
    for (const id of ['navigation-save', 'navigation-publish', 'navigation-notice', 'navigation-error', 'navigation-preview', 'navigation-disabled']) {
      expect(webNav).toContain(id);
      expect(appNav).toContain(id);
    }
    const webPages = read('client/src/pages/vendor/VendorStorePages.jsx');
    const appPages = read('mobile/app/vendor/store-pages.tsx');
    for (const id of ['pages-about-heading', 'pages-about-body', 'pages-save', 'pages-publish', 'pages-remove', 'pages-notice']) {
      expect(webPages).toContain(id);
      expect(appPages).toContain(id);
    }
  });
});
