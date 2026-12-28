import React from 'react';
import fs from 'fs';
import path from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  ADMINISTRATORS AND STORES (SaaS S5) — the website's screens, on a phone
 * ==========================================================================
 *
 * The same endpoints (`/admin/stores`, suspend, unsuspend, the address
 * decision), the same permissions, the same words. Suspending and rejecting
 * need a reason before anything is sent. The console offers Stores only while
 * the `stores` switch is on. A seller asks for a new address from Store
 * settings; an old store address moves to the new one. Parity checked against
 * the website's and the server's files.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };
const mockParams: Record<string, string> = {};
const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
    usePathname: () => '/admin/stores',
    useLocalSearchParams: () => mockParams,
  };
});
jest.mock('expo-image', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: ({ testID }: { testID?: string }) => ReactLib.createElement(View, { testID }) };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-linking', () => ({ openURL: jest.fn() }));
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
import AdminStoresScreen from '../app/admin/stores';
import AdminStoreScreen from '../app/admin/store/[id]';
import StoreSettingsScreen from '../app/vendor/store';
import StoreScreen from '../app/store/[slug]';
import { ADMIN_SECTIONS, PERMISSIONS } from '../src/features/admin/permissions';
import { consoleGroups } from '../src/components/admin/console';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const ADMIN = {
  id: 'a1',
  firstName: 'Asha',
  roles: ['ADMIN'],
  permissions: [
    PERMISSIONS.ADMIN_PANEL_ACCESS,
    PERMISSIONS.STORE_READ_ANY,
    PERMISSIONS.STORE_MODERATE,
    PERMISSIONS.STORE_SLUG_APPROVE,
  ],
};
const VENDOR = {
  id: 'u1',
  firstName: 'Ava',
  roles: ['VENDOR'],
  permissions: ['store:read:own', 'store:manage', 'store:publish'],
};

const baseStore = () => ({
  id: 's1',
  slug: 'anbu-fresh',
  path: '/store/anbu-fresh',
  name: 'Anbu Fresh',
  description: 'Vegetables every morning.',
  contact: {
    email: 'shop@example.com',
    phone: '9876543210',
    addressLine: '1 Main Road',
    city: 'Madurai',
    state: 'Tamil Nadu',
    pincode: '625001',
    showAddress: false,
  },
  branding: { logo: null, banner: null },
  status: 'PUBLISHED' as string,
  slugEditable: false,
  publishedAt: '2026-12-20T00:00:00.000Z',
  pausedAt: null as string | null,
  slugRequest: null as Record<string, unknown> | null,
  suspension: null as Record<string, unknown> | null,
  seller: { id: 'sp1', businessName: 'Anbu Fresh', status: 'APPROVED' },
  slugHistory: [] as { slug: string; changedAt: string }[],
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
});

type Sent = { method: string; path: string; query: string; body: Record<string, unknown> | undefined };
let server: { sent: Sent[]; store: ReturnType<typeof baseStore> };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const pagination = (total: number) => ({
  page: 1,
  limit: 20,
  total,
  totalPages: 1,
  hasNextPage: false,
  hasPrevPage: false,
});

const row = () => {
  const s = server.store;
  return {
    id: s.id,
    slug: s.slug,
    path: s.path,
    name: s.name,
    status: s.status,
    seller: s.seller,
    slugRequest: s.slugRequest,
    publishedAt: s.publishedAt,
    updatedAt: s.updatedAt,
  };
};

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const [route, query = ''] = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: route, query, body });
  const s = server.store;

  if (route === '/platform/features') return json(200, { success: true, data: { features: { stores: true } } });
  if (route === '/admin/stores') {
    const params = new URLSearchParams(query);
    const pendingOnly = params.get('slugRequest') === 'PENDING';
    const q = params.get('q');
    const items = [row()].filter(
      (entry) =>
        (!pendingOnly || entry.slugRequest?.status === 'PENDING') &&
        (!q || entry.name.toLowerCase().includes(q.toLowerCase())),
    );
    return json(200, {
      success: true,
      data: items,
      meta: { pagination: pagination(items.length), pendingSlugRequests: s.slugRequest?.status === 'PENDING' ? 1 : 0 },
    });
  }
  if (route === '/admin/stores/s1') return json(200, { success: true, data: { store: s } });
  if (route === '/admin/stores/s1/suspend' && method === 'POST') {
    server.store = { ...s, status: 'SUSPENDED', suspension: { reason: body?.reason, at: '2026-12-26T01:00:00.000Z', by: 'a1' } };
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/admin/stores/s1/unsuspend' && method === 'POST') {
    server.store = { ...s, status: 'PAUSED', suspension: null };
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/admin/stores/s1/slug-request/decision' && method === 'POST') {
    const wanted = String(s.slugRequest?.slug);
    server.store =
      body?.decision === 'APPROVED'
        ? {
            ...s,
            slug: wanted,
            path: `/store/${wanted}`,
            slugRequest: null,
            slugHistory: [{ slug: s.slug, changedAt: '2026-12-26T02:00:00.000Z' }],
          }
        : { ...s, slugRequest: { ...s.slugRequest, status: 'REJECTED', reason: body?.reason } };
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/vendor/store' && method === 'GET') return json(200, { success: true, data: { store: s } });
  if (route === '/vendor/store/slug-check') {
    const slug = new URLSearchParams(query).get('slug');
    return json(200, { success: true, data: { check: { slug, available: true } } });
  }
  if (route === '/vendor/store/slug-request' && method === 'POST') {
    server.store = {
      ...s,
      slugRequest: { slug: body?.slug, note: body?.note ?? '', status: 'PENDING', requestedAt: '2026-12-26T00:00:00.000Z', decidedAt: null, reason: null },
    };
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/vendor/store/slug-request' && method === 'DELETE') {
    server.store = { ...s, slugRequest: null };
    return json(200, { success: true, data: { store: server.store } });
  }
  if (route === '/stores/anbu-old') {
    return json(200, {
      success: true,
      data: { store: { slug: 'anbu-fresh', path: '/store/anbu-fresh', name: 'Anbu Fresh', description: '', contact: { email: null, phone: null, address: null }, branding: { logo: null, banner: null }, publishedAt: null } },
    });
  }
  if (route.startsWith('/stores/')) return json(200, { success: true, data: [], meta: { pagination: pagination(0) } });
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], store: baseStore() };
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockPush.mockClear();
  mockReplace.mockClear();
  mockAuth.user = ADMIN;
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
const writes = () => server.sent.filter((r) => r.method !== 'GET');

/* ========================================================================== *
 * The list
 * ========================================================================== */

describe('the store list', () => {
  it('shows stores, searches, and has the address requests view', async () => {
    server.store.slugRequest = { slug: 'anbu-veg', note: '', status: 'PENDING', requestedAt: '2026-12-26T00:00:00.000Z', decidedAt: null, reason: null };
    await render(<AdminStoresScreen />, { wrapper });

    await waitFor(() => expect(screen.getAllByTestId('admin-stores-row')).toHaveLength(1), { timeout: 5000 });
    expect(screen.getByText('Anbu Fresh')).toBeTruthy();
    expect(screen.getByText('Address requests (1)')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('admin-stores-search'), 'anbu');
    await fireEvent(screen.getByTestId('admin-stores-search'), 'submitEditing');
    await waitFor(() => expect(server.sent.some((r) => r.path === '/admin/stores' && /q=anbu/.test(r.query))).toBe(true));

    await fireEvent.press(screen.getByTestId('admin-stores-tab-requests'));
    await waitFor(() =>
      expect(server.sent.some((r) => r.path === '/admin/stores' && /slugRequest=PENDING/.test(r.query))).toBe(true),
    );

    await fireEvent.press(screen.getAllByTestId('admin-stores-row')[0]);
    expect(mockPush).toHaveBeenCalledWith('/admin/store/s1');
  });

  it('is offered in the console only while the stores switch is on', () => {
    const shown = (features?: Record<string, boolean>) =>
      consoleGroups(ADMIN as never, features).flatMap((group) => group.sections.map((section) => section.to));
    expect(shown({ stores: true })).toContain('/admin/stores');
    expect(shown({ stores: false })).not.toContain('/admin/stores');
    expect(shown(undefined)).not.toContain('/admin/stores');
  });
});

/* ========================================================================== *
 * One store
 * ========================================================================== */

describe('one store', () => {
  beforeEach(() => {
    mockParams.id = 's1';
  });

  it('suspends only with a reason, then lifts the suspension', async () => {
    await render(<AdminStoreScreen />, { wrapper });
    await screen.findByTestId('admin-store-suspend', {}, { timeout: 5000 });
    expect(screen.getByText('9876543210')).toBeTruthy();
    expect(screen.getByText(/not shown to shoppers/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('admin-store-suspend'));
    await fireEvent.press(screen.getByTestId('admin-store-confirm-confirm'));
    expect(writes()).toEqual([]);

    await fireEvent.changeText(screen.getByTestId('admin-store-reason'), 'Selling counterfeit goods');
    await fireEvent.press(screen.getByTestId('admin-store-confirm-confirm'));
    await screen.findByTestId('admin-store-saved');
    expect(writes()).toEqual([
      expect.objectContaining({ method: 'POST', path: '/admin/stores/s1/suspend', body: { reason: 'Selling counterfeit goods' } }),
    ]);
    expect(screen.getByTestId('admin-store-suspension')).toHaveTextContent(/Selling counterfeit goods/);

    await fireEvent.press(screen.getByTestId('admin-store-unsuspend'));
    await fireEvent.changeText(screen.getByTestId('admin-store-reason'), 'Documents checked');
    await fireEvent.press(screen.getByTestId('admin-store-confirm-confirm'));
    await waitFor(() => expect(screen.getByTestId('admin-store-saved')).toHaveTextContent(/now paused/));
  });

  it('approves an address request, and rejects only with a reason', async () => {
    server.store.slugRequest = { slug: 'anbu-veg', note: 'Renamed', status: 'PENDING', requestedAt: '2026-12-26T00:00:00.000Z', decidedAt: null, reason: null };
    await render(<AdminStoreScreen />, { wrapper });
    await screen.findByTestId('admin-store-request', {}, { timeout: 5000 });

    await fireEvent.press(screen.getByTestId('admin-store-reject'));
    await fireEvent.press(screen.getByTestId('admin-store-confirm-confirm'));
    expect(writes()).toEqual([]);
    await fireEvent.press(screen.getByTestId('admin-store-confirm-cancel'));

    await fireEvent.press(screen.getByTestId('admin-store-approve'));
    await fireEvent.press(screen.getByTestId('admin-store-confirm-confirm'));
    await waitFor(() => expect(screen.getByTestId('admin-store-saved')).toHaveTextContent(/\/store\/anbu-veg/));
    expect(writes()).toEqual([
      expect.objectContaining({ path: '/admin/stores/s1/slug-request/decision', body: { decision: 'APPROVED' } }),
    ]);
    expect(screen.getByTestId('admin-store-history')).toHaveTextContent(/\/store\/anbu-fresh/);
  });

  it('without the moderation permissions, shows the store but no actions', async () => {
    mockAuth.user = { ...ADMIN, permissions: [PERMISSIONS.ADMIN_PANEL_ACCESS, PERMISSIONS.STORE_READ_ANY] };
    server.store.slugRequest = { slug: 'anbu-veg', note: '', status: 'PENDING', requestedAt: '2026-12-26T00:00:00.000Z', decidedAt: null, reason: null };
    await render(<AdminStoreScreen />, { wrapper });
    await screen.findByTestId('admin-store-request', {}, { timeout: 5000 });
    expect(screen.queryByTestId('admin-store-suspend')).toBeNull();
    expect(screen.queryByTestId('admin-store-approve')).toBeNull();
  });
});

/* ========================================================================== *
 * The seller
 * ========================================================================== */

describe('the seller', () => {
  beforeEach(() => {
    mockAuth.user = VENDOR;
  });

  it('asks for a new address, sees it waiting, and withdraws it', async () => {
    await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-slug-request-input', {}, { timeout: 5000 });

    await fireEvent.changeText(screen.getByTestId('store-slug-request-input'), 'anbu-veg');
    await waitFor(() => expect(screen.getByTestId('store-slug-request-check')).toHaveTextContent('Available'), {
      timeout: 3000,
    });
    await fireEvent.changeText(screen.getByTestId('store-slug-request-note'), 'Renamed');
    await fireEvent.press(screen.getByTestId('store-slug-request-submit'));
    await screen.findByTestId('store-slug-request');
    expect(screen.getByTestId('store-slug-request-slug')).toHaveTextContent('/store/anbu-veg');
    expect(writes()).toEqual([
      expect.objectContaining({ method: 'POST', path: '/vendor/store/slug-request', body: { slug: 'anbu-veg', note: 'Renamed' } }),
    ]);

    await fireEvent.press(screen.getByTestId('store-slug-request-withdraw'));
    await screen.findByTestId('store-slug-request-input');
    expect(writes().map((r) => r.method)).toEqual(['POST', 'DELETE']);
  });

  it('sees why a request was turned down, and why the store was suspended', async () => {
    server.store.slugRequest = { slug: 'anbu-veg', note: '', status: 'REJECTED', requestedAt: '2026-12-26T00:00:00.000Z', decidedAt: '2026-12-26T01:00:00.000Z', reason: 'Too close to a brand' };
    const first = await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-slug-request-rejected', {}, { timeout: 5000 });
    expect(screen.getByTestId('store-slug-request-rejected')).toHaveTextContent(/Too close to a brand/);
    await first.unmount();

    client.clear();
    server.store = { ...baseStore(), status: 'SUSPENDED', suspension: { reason: 'Checking documents', at: '2026-12-26T01:00:00.000Z' } };
    await render(<StoreSettingsScreen />, { wrapper });
    await screen.findByTestId('store-suspension', {}, { timeout: 5000 });
    expect(screen.getByTestId('store-suspension')).toHaveTextContent(/Checking documents/);
    expect(screen.queryByTestId('store-publish')).toBeNull();
    expect(screen.queryByTestId('store-slug-request-input')).toBeNull();
  });

  it('an old store address moves to the store’s current one', async () => {
    mockParams.slug = 'anbu-old';
    await render(<StoreScreen />, { wrapper });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/store/anbu-fresh'), { timeout: 5000 });
  });
});

/* ========================================================================== *
 * The same as the website and the server
 * ========================================================================== */

describe('the same as the website', () => {
  it('uses the same permissions and console entry', () => {
    for (const permission of ['store:read:any', 'store:moderate', 'store:slug:approve']) {
      expect(read('server/src/constants/permissions.js')).toContain(`'${permission}'`);
      expect(read('client/src/constants/roles.js')).toContain(`'${permission}'`);
      expect(read('mobile/src/features/admin/permissions.ts')).toContain(`'${permission}'`);
    }
    const section = ADMIN_SECTIONS.find((entry) => entry.to === '/admin/stores');
    expect(section).toMatchObject({ group: 'platform', permission: 'store:read:any', feature: 'stores' });
    expect(read('client/src/components/layout/adminSections.js')).toMatch(/to: '\/admin\/stores'[\s\S]*?feature: 'stores'/);
  });

  it('calls the same endpoints', () => {
    const web = read('client/src/api/endpoints.js');
    const mobile = read('mobile/src/features/admin/core/endpoints.ts') + read('mobile/src/api/endpoints.ts');
    for (const fragment of [
      "'/admin/stores'",
      '/admin/stores/${id}/suspend',
      '/admin/stores/${id}/unsuspend',
      '/admin/stores/${id}/slug-request/decision',
      "'/vendor/store/slug-request'",
    ]) {
      expect(web).toContain(fragment);
      expect(mobile).toContain(fragment);
    }
  });

  it('draws the same parts', () => {
    const pairs: [string, string, string[]][] = [
      [
        'client/src/pages/admin/AdminStores.jsx',
        'mobile/app/admin/stores.tsx',
        ['admin-stores-search', 'admin-stores-row', 'admin-stores-tab-all', 'admin-stores-tab-requests'],
      ],
      [
        'client/src/pages/admin/AdminStoreDetail.jsx',
        'mobile/app/admin/store/[id].tsx',
        [
          'admin-store-status',
          'admin-store-suspend',
          'admin-store-unsuspend',
          'admin-store-suspension',
          'admin-store-request',
          'admin-store-request-slug',
          'admin-store-approve',
          'admin-store-reject',
          'admin-store-reason',
          'admin-store-saved',
          'admin-store-error',
          'admin-store-history',
        ],
      ],
      [
        'client/src/pages/vendor/VendorStoreSettings.jsx',
        'mobile/app/vendor/store.tsx',
        [
          'store-suspension',
          'store-slug-request',
          'store-slug-request-slug',
          'store-slug-request-withdraw',
          'store-slug-request-rejected',
          'store-slug-request-dismiss',
          'store-slug-request-input',
          'store-slug-request-check',
          'store-slug-request-note',
          'store-slug-request-submit',
          'store-slug-request-error',
        ],
      ],
    ];
    for (const [webFile, mobileFile, ids] of pairs) {
      const web = read(webFile);
      const mobile = read(mobileFile);
      for (const id of ids) {
        expect(web).toContain(`"${id}"`);
        expect(mobile).toContain(`"${id}"`);
      }
    }
  });
});
