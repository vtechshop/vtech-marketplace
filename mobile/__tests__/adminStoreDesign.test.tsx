import React from 'react';
import fs from 'fs';
import path from 'path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  ADMINISTRATORS AND STORE DESIGNS (SaaS S6d) — the website's, on a phone
 * ==========================================================================
 *
 *   the admin store screen shows the store's design while the builder is on
 *     (published sections, menus, About page, revisions, collections), and
 *     nothing about it while the builder is off
 *   removing needs a reason before anything is sent, and sends only it
 *   the preview screen draws the design the server sends, for the view asked
 *   the admin list filters by design and marks a removed one
 *   the seller sees why on their design screens
 *   a removal notification opens the seller's design screen
 *   the same endpoints and test ids as the website
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };
const mockParams: Record<string, string> = {};
const mockPush = jest.fn();

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), setParams: jest.fn() }),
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
jest.mock('../src/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import AdminStoreScreen from '../app/admin/store/[id]';
import AdminStoreDesignScreen from '../app/admin/store/[id]/design';
import AdminStoresScreen from '../app/admin/stores';
import StoreSectionsScreen from '../app/vendor/store-sections';
import { ADMIN_ENDPOINTS } from '../src/features/admin/core/endpoints';
import { PERMISSIONS } from '../src/features/admin/permissions';
import { toAppRoute } from '../src/features/notifications/notificationRoutes';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const ADMIN = {
  id: 'a1',
  firstName: 'Asha',
  roles: ['ADMIN'],
  permissions: [PERMISSIONS.ADMIN_PANEL_ACCESS, PERMISSIONS.STORE_READ_ANY, PERMISSIONS.STORE_MODERATE],
};
const VENDOR = { id: 'u1', firstName: 'Ava', roles: ['VENDOR'], permissions: ['store:read:own', 'store:manage', 'store:publish'] };
const REASON = 'The hero picture shows another shop’s logo.';
const THEME = { preset: 'bold', brand: '#4c1d95', accent: null, headingFont: null, radius: null };

const config = (heading: string) => ({
  theme: THEME,
  homepage: { sections: [{ id: 'sec_aaaaaaaa', type: 'hero', settings: { heading } }] },
  navigation: { header: [{ label: 'Everything', link: { kind: 'catalog' } }], footer: [] },
  pages: { about: { heading: 'Our story', body: 'We pick fruit at dawn.' } },
});

const store = {
  id: 's1',
  slug: 'anbu-fresh',
  path: '/store/anbu-fresh',
  name: 'Anbu Fresh',
  description: '',
  contact: { email: 'shop@example.com', phone: null, addressLine: null, city: null, state: null, pincode: null, showAddress: false },
  branding: { logo: null, banner: null },
  status: 'PUBLISHED',
  slugEditable: false,
  publishedAt: '2026-12-20T00:00:00.000Z',
  pausedAt: null,
  slugRequest: null,
  suspension: null,
  seller: { id: 'sp1', businessName: 'Anbu Fresh', status: 'APPROVED' },
  slugHistory: [],
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
};

type Sent = { method: string; path: string; query: string; body: Record<string, unknown> | undefined };
let server: { sent: Sent[]; builderOn: boolean; removal: Record<string, unknown> | null };

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const designJSON = () => ({
  draft: config('Draft heading'),
  published: server.removal ? null : config('Fresh from our farm'),
  version: 2,
  publishedAt: server.removal ? null : '2026-12-27T00:00:00.000Z',
  draftUpdatedAt: null,
  restoredFrom: null,
  hasUnpublishedChanges: true,
  resolved: { draft: null, published: null },
  canPublish: true,
  removal: server.removal,
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const [route, query = ''] = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: route, query, body });

  if (route === '/platform/features') {
    return json(200, { success: true, data: { features: { stores: true, storeBuilder: server.builderOn } } });
  }
  if (route === '/admin/stores') {
    return json(200, {
      success: true,
      data: [{ ...store, design: { published: !server.removal, version: 2, removed: Boolean(server.removal) } }],
      meta: { pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false }, pendingSlugRequests: 0 },
    });
  }
  if (route === '/admin/stores/s1') return json(200, { success: true, data: { store } });
  if (route === '/admin/stores/s1/design') {
    return json(200, {
      success: true,
      data: {
        store: { id: 's1', slug: 'anbu-fresh', name: 'Anbu Fresh', status: 'PUBLISHED' },
        design: designJSON(),
        references: { products: {} },
        revisions: [
          { version: 2, publishedAt: '2026-12-27T00:00:00.000Z', restoredFrom: null, live: !server.removal },
          { version: 1, publishedAt: '2026-12-26T00:00:00.000Z', restoredFrom: null, live: false },
        ],
        collections: [{ id: 'c1', title: 'Weekly picks', handle: 'weekly-picks', ref: 'weekly-picks', kind: 'MANUAL', category: null, visible: false, productCount: 3 }],
        imageCount: 1,
      },
    });
  }
  if (route === '/admin/stores/s1/design/preview') {
    const view = new URLSearchParams(query).get('view');
    return json(200, {
      success: true,
      data: {
        preview: {
          store: { slug: 'anbu-fresh', path: '/store/anbu-fresh', name: 'Anbu Fresh', description: '', contact: { email: null, phone: null, address: null }, branding: { logo: null, banner: null }, publishedAt: null, theme: null, navigation: { header: [], footer: [], policies: [{ key: 'refunds', label: 'Refund policy', href: '/refund-policy' }] } },
          sections: [{ id: 'sec_aaaaaaaa', type: 'hero', heading: view === 'draft' ? 'Draft heading' : 'Fresh from our farm', subheading: null, image: null, cta: null, align: 'left' }],
          about: { heading: 'Our story', body: 'We pick fruit at dawn.' },
          view,
          version: view === 'draft' ? null : 2,
          status: 'PUBLISHED',
          removal: null,
        },
      },
    });
  }
  if (route === '/admin/stores/s1/design/remove' && method === 'POST') {
    server.removal = { reason: body?.reason, at: '2026-12-29T00:00:00.000Z', by: 'a1', version: 2 };
    return json(200, { success: true, data: { store, design: designJSON() } });
  }
  if (route === '/vendor/store/design' && method === 'GET') {
    return json(200, { success: true, data: { design: designJSON(), themes: [], references: { products: {} } } });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], builderOn: true, removal: null };
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockPush.mockClear();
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

describe('The admin store screen', () => {
  it('shows the store’s design while the builder is on', async () => {
    mockParams.id = 's1';
    await render(<AdminStoreScreen />, { wrapper });
    expect(await screen.findByTestId('admin-store-design-sections', {}, { timeout: 8000 })).toHaveTextContent(/Hero/);
    expect(screen.getByTestId('admin-store-design-menus')).toHaveTextContent(/Everything/);
    expect(screen.getByTestId('admin-store-design-about')).toHaveTextContent(/We pick fruit at dawn/);
    expect(screen.getByTestId('admin-store-design-summary')).toHaveTextContent(/Draft has changes/);
    expect(screen.getByTestId('admin-store-design-revision-2')).toHaveTextContent(/Live/);
    expect(screen.getByTestId('admin-store-design-collections')).toHaveTextContent(/Hidden/);

    await fireEvent.press(screen.getByTestId('admin-store-design-view-draft'));
    expect(mockPush).toHaveBeenCalledWith('/admin/store/s1/design?view=draft');
    await fireEvent.press(screen.getByTestId('admin-store-design-revision-view-1'));
    expect(mockPush).toHaveBeenLastCalledWith('/admin/store/s1/design?view=revision&version=1');
  }, 20000);

  it('removing needs a reason, then sends only it', async () => {
    mockParams.id = 's1';
    await render(<AdminStoreScreen />, { wrapper });
    await fireEvent.press(await screen.findByTestId('admin-store-design-remove', {}, { timeout: 8000 }));
    await fireEvent.changeText(screen.getByTestId('admin-store-design-reason'), 'no');
    await fireEvent.press(screen.getByTestId('admin-store-design-confirm-confirm'));
    expect(writes()).toHaveLength(0);

    await fireEvent.changeText(screen.getByTestId('admin-store-design-reason'), REASON);
    await fireEvent.press(screen.getByTestId('admin-store-design-confirm-confirm'));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toMatchObject({ method: 'POST', path: '/admin/stores/s1/design/remove', body: { reason: REASON } });
    expect(await screen.findByTestId('admin-store-design-removed')).toBeTruthy();
    expect(await screen.findByTestId('admin-store-design-removal')).toHaveTextContent(/another shop’s logo/);
    await waitFor(() => expect(screen.queryByTestId('admin-store-design-remove')).toBeNull());
  });

  it('says nothing about designs while the builder is off', async () => {
    server.builderOn = false;
    mockParams.id = 's1';
    await render(<AdminStoreScreen />, { wrapper });
    await screen.findByTestId('admin-store-history', {}, { timeout: 8000 });
    expect(screen.queryByTestId('admin-store-design')).toBeNull();
    expect(server.sent.some((r) => r.path === '/admin/stores/s1/design')).toBe(false);
  });
});

describe('The design preview screen', () => {
  it('draws the published design, and asks for the view it shows', async () => {
    mockParams.id = 's1';
    await render(<AdminStoreDesignScreen />, { wrapper });
    expect(await screen.findByTestId('store-section-hero', {}, { timeout: 8000 })).toHaveTextContent(/Fresh from our farm/);
    expect(screen.getByTestId('admin-design-preview-about')).toHaveTextContent(/We pick fruit at dawn/);
    expect(screen.getByTestId('store-footer-policies')).toBeTruthy();
    expect(server.sent.find((r) => r.path === '/admin/stores/s1/design/preview')?.query).toBe('view=published');
  });

  it('draws the seller’s draft when asked', async () => {
    mockParams.id = 's1';
    mockParams.view = 'draft';
    await render(<AdminStoreDesignScreen />, { wrapper });
    expect(await screen.findByTestId('store-section-hero', {}, { timeout: 8000 })).toHaveTextContent(/Draft heading/);
    expect(server.sent.find((r) => r.path === '/admin/stores/s1/design/preview')?.query).toBe('view=draft');
  });
});

describe('The admin list', () => {
  it('filters by design and marks a removed one', async () => {
    server.removal = { reason: REASON, at: '2026-12-29T00:00:00.000Z', by: 'a1', version: 2 };
    await render(<AdminStoresScreen />, { wrapper });
    expect(await screen.findByText('Design removed', {}, { timeout: 8000 })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('admin-stores-design-removed'));
    await waitFor(() =>
      expect(server.sent.some((r) => r.path === '/admin/stores' && /design=removed/.test(r.query))).toBe(true),
    );
  });
});

describe('The seller', () => {
  it('sees why on their design screens', async () => {
    mockAuth.user = VENDOR;
    server.removal = { reason: REASON, at: '2026-12-29T00:00:00.000Z', version: 2 };
    await render(<StoreSectionsScreen />, { wrapper });
    expect(await screen.findByTestId('design-removed-notice', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByTestId('design-removed-reason')).toHaveTextContent(/another shop’s logo/);
  });

  it('a removal notification opens their design screen', () => {
    expect(toAppRoute('/vendor/store/design')).toBe('/vendor/store-design');
  });
});

describe('Parity with the website and the server', () => {
  it('uses the same endpoints as the website', () => {
    const web = read('client/src/api/endpoints.js');
    expect(ADMIN_ENDPOINTS.storeDesign('s1')).toBe('/admin/stores/s1/design');
    expect(ADMIN_ENDPOINTS.storeDesignPreview('s1')).toBe('/admin/stores/s1/design/preview');
    expect(ADMIN_ENDPOINTS.removeStoreDesign('s1')).toBe('/admin/stores/s1/design/remove');
    for (const tail of ['/design`', '/design/preview`', '/design/remove`']) expect(web).toContain(`/admin/stores/\${id}${tail}`);
    const routes = read('server/src/modules/admin/admin.routes.js');
    for (const route of ["'/:storeId/design'", "'/:storeId/design/preview'", "'/:storeId/design/remove'"]) {
      expect(routes).toContain(route);
    }
  });

  it('keeps the website’s test ids and the server’s notification link', () => {
    const web = read('client/src/features/admin/AdminStoreDesignCard.jsx');
    const app = read('mobile/src/features/admin/stores/AdminStoreDesignCard.tsx');
    for (const id of [
      'admin-store-design',
      'admin-store-design-sections',
      'admin-store-design-menus',
      'admin-store-design-about',
      'admin-store-design-collections',
      'admin-store-design-revisions',
      'admin-store-design-view',
      'admin-store-design-view-draft',
      'admin-store-design-remove',
      'admin-store-design-reason',
      'admin-store-design-confirm',
      'admin-store-design-removed',
      'admin-store-design-removal',
    ]) {
      expect(web).toContain(`"${id}"`);
      expect(app).toContain(`"${id}"`);
    }
    expect(read('server/src/constants/notifications.js')).toContain("link: () => '/vendor/store/design'");
  });
});
