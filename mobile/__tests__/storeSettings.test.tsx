import React from 'react';
import fs from 'fs';
import path from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  STORE SETTINGS (SaaS S3) — the website's /vendor/store, on a phone
 * ==========================================================================
 *
 * The same endpoints as the website (`/vendor/store`, `/slug-check`, `/slug`,
 * `/media/:kind`), the same rules, the same refusal when the platform's
 * `stores` switch is off. The way in (the seller hub) only appears while the
 * switch is on, read from the public `/platform/features`.
 *
 * Parity with the website and the server is checked against their own files.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/store',
    useLocalSearchParams: () => ({}),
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
import StoreSettingsScreen from '../app/vendor/store';
import { useFeatureOn } from '../src/features/platform/usePlatformFeatures';
import { SLUG_FORMAT, STORE_LIMITS } from '../src/features/stores/useMyStore';
import { SELLER_PERMISSIONS } from '../src/features/vendor/sellerProfile';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

type Sent = { method: string; path: string; body: unknown; query: string };

const STORE = {
  id: 's1',
  slug: 'sri-traders',
  path: '/store/sri-traders',
  name: 'Sri Traders',
  description: '',
  contact: { email: null, phone: null, addressLine: null, city: null, state: null, pincode: null, showAddress: false },
  branding: { logo: null, banner: null },
  status: 'DRAFT',
  slugEditable: true,
  createdAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
};

let server: {
  sent: Sent[];
  store: typeof STORE;
  storesOn: boolean;
  featuresFail: boolean;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const [route, query = ''] = String(url)
    .replace(/^https?:\/\/[^/]+/, '')
    .replace(/^\/api\/v1/, '')
    .split('?');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: route, body, query });

  if (route === '/platform/features') {
    if (server.featuresFail) return json(500, { success: false, message: 'down' });
    return json(200, { success: true, data: { features: { stores: server.storesOn, askAi: true } } });
  }
  if (route.startsWith('/vendor/store') && !server.storesOn) {
    return json(403, { success: false, code: 'FEATURE_DISABLED', message: 'This feature is switched off' });
  }
  if (route === '/vendor/store' && method === 'GET') {
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/vendor/store' && method === 'PATCH') {
    const patch = body as { name?: string; description?: string; contact?: Record<string, unknown> };
    server.store = {
      ...server.store,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      contact: { ...server.store.contact, ...(patch.contact as object) } as typeof STORE.contact,
    };
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/vendor/store/slug-check') {
    const slug = new URLSearchParams(query).get('slug') ?? '';
    if (slug === 'admin') {
      return json(200, {
        success: true,
        data: { check: { slug, available: false, problem: 'SLUG_RESERVED', message: 'That address is reserved. Please choose another.' } },
      });
    }
    return json(200, { success: true, data: { check: { slug, available: true } } });
  }
  if (route === '/vendor/store/slug' && method === 'PUT') {
    const { slug } = body as { slug: string };
    server.store = { ...server.store, slug, path: `/store/${slug}` };
    return json(200, { success: true, data: { store: server.store } });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], store: { ...STORE }, storesOn: true, featuresFail: false };
  mockAuth.user = { id: 'u1', firstName: 'Ava', roles: ['VENDOR'], permissions: ['store:read:own', 'store:manage'] };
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
const mount = () => render(<StoreSettingsScreen />, { wrapper });
const loaded = async () => {
  await mount();
  // Generous: the first render of a file can be slow on a loaded machine.
  await screen.findByTestId('store-form', {}, { timeout: 5000 });
};
const writes = () => server.sent.filter((request) => request.method !== 'GET');

describe('Store settings', () => {
  it('says stores are not switched on, and draws no form, while the switch is off', async () => {
    server.storesOn = false;
    await mount();

    await screen.findByTestId('store-disabled', {}, { timeout: 5000 });
    expect(screen.queryByTestId('store-form')).toBeNull();
    expect(screen.queryByTestId('store-load-error')).toBeNull();
  });

  it('shows the draft store: its status, its address and its details', async () => {
    await loaded();

    expect(screen.getByTestId('store-status')).toHaveTextContent(/^draft$/i);
    expect(screen.getByTestId('store-path')).toHaveTextContent('/store/sri-traders');
    expect(screen.getByTestId('store-visibility-status')).toHaveTextContent(/^draft$/i);
    expect(screen.getByTestId('store-name').props.value).toBe('Sri Traders');
    // S6a. The screen also reads /platform/features (the design link waits for `storeBuilder`).
    expect(
      server.sent.filter((request) => request.path !== '/platform/features').map((request) => `${request.method} ${request.path}`),
    ).toEqual(['GET /vendor/store']);
  });

  it('saves the details with one PATCH, in the shape the server takes', async () => {
    await loaded();

    await fireEvent.changeText(screen.getByTestId('store-name'), '  Fresh Greens ');
    await fireEvent.changeText(screen.getByTestId('store-description'), 'Vegetables every morning.');
    await fireEvent.changeText(screen.getByTestId('store-city'), 'Madurai');
    await fireEvent.press(screen.getByTestId('store-show-address'));
    await fireEvent.press(screen.getByTestId('store-save'));

    await screen.findByTestId('store-saved');
    expect(writes()).toEqual([
      {
        method: 'PATCH',
        path: '/vendor/store',
        query: '',
        body: {
          name: 'Fresh Greens',
          description: 'Vegetables every morning.',
          contact: { email: '', phone: '', addressLine: '', city: 'Madurai', state: '', pincode: '', showAddress: true },
        },
      },
    ]);
  });

  it('stops a bad name before sending anything', async () => {
    await loaded();

    await fireEvent.changeText(screen.getByTestId('store-name'), 'x');
    await fireEvent.press(screen.getByTestId('store-save'));

    expect(await screen.findByText(/Store name must be at least 2 characters/)).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('checks the address while typing, explains a refusal, and saves a free one', async () => {
    await loaded();

    await fireEvent.changeText(screen.getByTestId('store-slug-input'), 'Bad Address!');
    expect(screen.getByTestId('store-slug-check')).toHaveTextContent(/lowercase letters/);

    await fireEvent.changeText(screen.getByTestId('store-slug-input'), 'admin');
    await waitFor(() => expect(screen.getByTestId('store-slug-check')).toHaveTextContent(/reserved/), { timeout: 3000 });

    await fireEvent.changeText(screen.getByTestId('store-slug-input'), 'fresh-corner');
    await waitFor(() => expect(screen.getByTestId('store-slug-check')).toHaveTextContent(/^Available$/), { timeout: 3000 });
    await fireEvent.press(screen.getByTestId('store-slug-save'));

    await screen.findByTestId('store-slug-saved');
    expect(screen.getByTestId('store-path')).toHaveTextContent('/store/fresh-corner');
    expect(writes()).toEqual([{ method: 'PUT', path: '/vendor/store/slug', query: '', body: { slug: 'fresh-corner' } }]);
    // Bad formats never reach the server.
    expect(server.sent.filter((r) => r.path === '/vendor/store/slug-check').map((r) => r.query)).not.toContain(
      'slug=bad%20address!',
    );
  });

  it('offers no address change once the store is not a draft', async () => {
    server.store = { ...STORE, status: 'PUBLISHED', slugEditable: false };
    await loaded();

    expect(screen.queryByTestId('store-slug-input')).toBeNull();
    expect(screen.getByText(/can only be changed by an administrator/)).toBeTruthy();
  });
});

describe('the way in', () => {
  it('is off until /platform/features says stores is on', async () => {
    const { result } = await renderHook(() => useFeatureOn('stores'), { wrapper });
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it('stays off when stores is off, or when the flags cannot be read', async () => {
    server.storesOn = false;
    const off = await renderHook(() => useFeatureOn('stores'), { wrapper });
    await waitFor(() => expect(server.sent.some((r) => r.path === '/platform/features')).toBe(true));
    expect(off.result.current).toBe(false);
    await off.unmount();

    client.clear();
    server.featuresFail = true;
    server.sent = [];
    const failing = await renderHook(() => useFeatureOn('stores'), { wrapper });
    await waitFor(() => expect(client.getQueryState(['platform', 'features'])?.status).toBe('error'));
    expect(server.sent.map((r) => r.path)).toContain('/platform/features');
    expect(failing.result.current).toBe(false);
  });

  it('the seller hub links to Store settings only behind the switch and store:manage', () => {
    const hub = read('mobile/app/vendor/index.tsx');
    expect(hub).toMatch(/show: storesOn && access\.store/);
    expect(hub).toContain("href: '/vendor/store'");
    expect(SELLER_PERMISSIONS.STORE_MANAGE).toBe('store:manage');
  });
});

describe('parity with the website and the server', () => {
  it('uses the same endpoints as the website', () => {
    const web = read('client/src/api/endpoints.js');
    expect(ENDPOINTS.platform.features).toBe('/platform/features');
    expect(web).toContain("features: '/platform/features'");
    for (const value of [ENDPOINTS.vendor.store.root, ENDPOINTS.vendor.store.slugCheck, ENDPOINTS.vendor.store.slug]) {
      expect(web).toContain(`'${value}'`);
    }
    expect(ENDPOINTS.vendor.store.media('logo')).toBe('/vendor/store/media/logo');
    expect(web).toContain('`/vendor/store/media/${kind}`');
  });

  it('applies the server’s limits and address format', () => {
    const constants = read('server/src/constants/stores.js');
    expect(constants).toContain(`SLUG_PATTERN = ${SLUG_FORMAT.source.replace(/^/, '/')}/;`);
    for (const [name, value] of Object.entries(STORE_LIMITS)) {
      expect(constants).toMatch(new RegExp(`${name}: ${value},`));
    }
  });

  it('holds the same permission strings as the server and the website', () => {
    const server = read('server/src/constants/permissions.js');
    const web = read('client/src/constants/roles.js');
    for (const value of ['store:read:own', 'store:manage']) {
      expect(server).toContain(`'${value}'`);
      expect(web).toContain(`'${value}'`);
    }
  });

  it('has the same fields as the website screen', () => {
    const web = read('client/src/pages/vendor/VendorStoreSettings.jsx');
    const mobile = read('mobile/app/vendor/store.tsx');
    for (const id of [
      'store-disabled',
      'store-status',
      'store-path',
      'store-slug-input',
      'store-slug-check',
      'store-slug-save',
      'store-name',
      'store-description',
      'store-email',
      'store-phone',
      'store-address',
      'store-city',
      'store-state',
      'store-pincode',
      'store-show-address',
      'store-save',
      'store-saved',
      'store-banner-alt',
    ]) {
      expect(web).toContain(`"${id}"`);
      expect(mobile).toContain(`"${id}"`);
    }
  });
});
