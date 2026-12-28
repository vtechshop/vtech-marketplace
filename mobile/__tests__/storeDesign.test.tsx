import React from 'react';
import fs from 'fs';
import path from 'path';
import { StyleSheet } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  STORE DESIGN (SaaS S6a) — the website's /vendor/store/design, on a phone
 * ==========================================================================
 *
 * The same endpoints as the website (`/vendor/store/design`, `/theme`,
 * `/theme/preview`, `/publish`, `/discard`, `/revisions`, `/revisions/:v/
 * restore`), the same refusal while the `storeBuilder` switch is off, and the
 * store screen drawn in the PUBLISHED theme the API sends.
 *
 * Parity with the website and the server is checked against their own files.
 */
const mockAuth: { user: Record<string, unknown> | null } = { user: null };
const mockParams: Record<string, string> = {};

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/store-design',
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
jest.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ user: mockAuth.user, isAuthenticated: true, isRestoring: false }),
}));

/* eslint-disable import/first */
import { setAccessToken } from '../src/api/client';
import { ENDPOINTS } from '../src/api/endpoints';
import StoreDesignScreen from '../app/vendor/store-design';
import StoreScreen from '../app/store/[slug]';
import { lookFor, HEADING_FONT_LABELS, RADIUS_LABELS } from '../src/features/stores/storeTheme';
import { colors, fonts } from '../src/ui/theme';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

type Settings = { preset: string; brand: string | null; accent: string | null; headingFont: string | null; radius: string | null };
type Sent = { method: string; path: string; body: unknown };

const PRESETS: Record<string, { brand: string; accent: string; headingFont: string; radius: string }> = {
  classic: { brand: '#00716c', accent: '#f6ae2f', headingFont: 'bricolage', radius: 'soft' },
  fresh: { brand: '#2e7d32', accent: '#ffd54f', headingFont: 'figtree', radius: 'round' },
  bold: { brand: '#6d28d9', accent: '#fb923c', headingFont: 'bricolage', radius: 'sharp' },
  minimal: { brand: '#262626', accent: '#d4d4d4', headingFont: 'figtree', radius: 'sharp' },
};
const RADII: Record<string, { control: number; card: number; panel: number }> = {
  sharp: { control: 2, card: 4, panel: 6 },
  soft: { control: 8, card: 10, panel: 14 },
  round: { control: 12, card: 16, panel: 22 },
};
/** Too light for white text: the server's checks would refuse it. */
const UNREADABLE = '#9be7e2';

/** A stand-in for the server's resolver: the shape it sends, with a fixed scale. */
function resolve(settings: Settings) {
  const preset = PRESETS[settings.preset];
  const brand = settings.brand ?? preset.brand;
  const accent = settings.accent ?? preset.accent;
  const radiusName = settings.radius ?? preset.radius;
  const brandOk = brand !== UNREADABLE;
  return {
    preset: settings.preset,
    headingFont: settings.headingFont ?? preset.headingFont,
    radius: { name: radiusName, ...RADII[radiusName] },
    colors: { brand, onBrand: '#ffffff', accent, onAccent: '#121e1f', surface: '#ffffff', ink: '#121e1f' },
    scale: {
      brand: { '50': '#f0f0ff', '200': '#ccccff', '600': brand, '800': '#222266' },
      accent: { '50': '#fff8ee', '400': accent, '800': '#664400' },
    },
    contrast: [
      { key: 'brandText', field: 'brand', label: 'White text on your brand colour', ratio: brandOk ? 6.2 : 1.6, min: 4.5, ok: brandOk },
      { key: 'accentText', field: 'accent', label: 'Dark text on your accent colour', ratio: 9, min: 4.5, ok: true },
    ],
    readable: brandOk,
  };
}
const problemsFor = (settings: Settings) =>
  resolve(settings).readable
    ? []
    : [{ field: 'theme.brand', message: 'Not readable enough: White text on your brand colour is 1.60:1, and needs at least 4.5:1.' }];

const blank = (preset = 'classic'): Settings => ({ preset, brand: null, accent: null, headingFont: null, radius: null });

let server: {
  sent: Sent[];
  builderOn: boolean;
  draft: Settings;
  published: Settings | null;
  version: number;
  revisions: { version: number; config: { theme: Settings }; restoredFrom: number | null }[];
  restoredFrom: number | null;
  publicTheme: ReturnType<typeof resolve> | null;
};

const designJSON = () => ({
  draft: { theme: server.draft },
  published: server.published ? { theme: server.published } : null,
  version: server.version,
  publishedAt: server.version ? '2026-12-28T05:00:00.000Z' : null,
  draftUpdatedAt: null,
  restoredFrom: server.restoredFrom,
  hasUnpublishedChanges: !server.published || JSON.stringify(server.published) !== JSON.stringify(server.draft),
  resolved: { draft: resolve(server.draft), published: server.published ? resolve(server.published) : null },
  canPublish: true,
});

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const route = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: route, body });

  if (route === '/platform/features') return json(200, { success: true, data: { features: { stores: true, storeBuilder: server.builderOn } } });
  if (route === '/vendor/store' && method === 'GET') {
    return json(200, { success: true, data: { store: { name: 'Anbu Fresh', branding: { logo: null, banner: null } } } });
  }
  if (route.startsWith('/vendor/store/design') && !server.builderOn) {
    return json(403, { success: false, code: 'FEATURE_DISABLED', message: 'This feature is switched off' });
  }
  if (route === '/vendor/store/design' && method === 'GET') {
    const themes = Object.entries(PRESETS).map(([name, defaults]) => ({
      name,
      label: name[0].toUpperCase() + name.slice(1),
      description: `${name} theme`,
      defaults,
      tokens: resolve(blank(name)),
    }));
    return json(200, { success: true, data: { design: designJSON(), themes } });
  }
  if (route === '/vendor/store/design/theme/preview') {
    const theme = body as Settings;
    return json(200, { success: true, data: { preview: { theme, resolved: resolve(theme), problems: problemsFor(theme) } } });
  }
  if (route === '/vendor/store/design/theme' && method === 'PUT') {
    server.draft = body as Settings;
    server.restoredFrom = null;
    return json(200, { success: true, data: { design: designJSON() } });
  }
  if (route === '/vendor/store/design/publish') {
    server.version += 1;
    server.published = { ...server.draft };
    server.revisions.unshift({ version: server.version, config: { theme: server.published }, restoredFrom: server.restoredFrom });
    server.restoredFrom = null;
    return json(200, { success: true, data: { design: designJSON() } });
  }
  if (route === '/vendor/store/design/revisions') {
    return json(200, {
      success: true,
      data: {
        revisions: server.revisions.map((revision) => ({
          ...revision,
          publishedAt: '2026-12-28T05:00:00.000Z',
          live: revision.version === server.version,
          resolved: resolve(revision.config.theme),
        })),
      },
    });
  }
  const restore = /^\/vendor\/store\/design\/revisions\/(\d+)\/restore$/.exec(route);
  if (restore) {
    const revision = server.revisions.find((item) => item.version === Number(restore[1]));
    server.draft = { ...(revision as { config: { theme: Settings } }).config.theme };
    server.restoredFrom = Number(restore[1]);
    return json(200, { success: true, data: { design: designJSON() } });
  }
  if (route === '/stores/anbu-fresh') {
    return json(200, {
      success: true,
      data: {
        store: {
          slug: 'anbu-fresh',
          path: '/store/anbu-fresh',
          name: 'Anbu Fresh',
          description: '',
          contact: { email: 'shop@example.com', phone: null, address: null },
          branding: { logo: null, banner: null },
          publishedAt: '2026-12-26T00:00:00.000Z',
          theme: server.publicTheme,
        },
      },
    });
  }
  if (route === '/stores/anbu-fresh/products') {
    return json(200, {
      success: true,
      data: [],
      meta: { pagination: { page: 1, limit: 20, total: 0, totalPages: 0, hasNextPage: false, hasPrevPage: false } },
    });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], builderOn: true, draft: blank(), published: null, version: 0, revisions: [], restoredFrom: null, publicTheme: null };
  mockParams.slug = 'anbu-fresh';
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
const writes = () => server.sent.filter((request) => request.method !== 'GET' && !request.path.endsWith('/preview'));
const loaded = async () => {
  await render(<StoreDesignScreen />, { wrapper });
  await screen.findByTestId('design-editor', {}, { timeout: 5000 });
};

describe('Store design', () => {
  it('says the design is not switched on while the builder is off', async () => {
    server.builderOn = false;
    await render(<StoreDesignScreen />, { wrapper });
    await screen.findByTestId('design-disabled', {}, { timeout: 5000 });
    expect(screen.queryByTestId('design-editor')).toBeNull();
  });

  it('shows the four themes and the draft, not published yet', async () => {
    await loaded();
    for (const name of Object.keys(PRESETS)) expect(screen.getByTestId(`design-preset-${name}`)).toBeTruthy();
    expect(screen.getByTestId('design-preset-classic').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('design-state')).toHaveTextContent(/Not published yet/);
    expect(screen.getByTestId('design-save').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('names an unreadable colour, refuses to save it, then saves a readable draft in the server’s shape', async () => {
    await loaded();
    await fireEvent.press(screen.getByTestId('design-preset-bold'));
    await fireEvent.changeText(screen.getByTestId('design-brand'), UNREADABLE);

    await screen.findByTestId('design-problems', {}, { timeout: 5000 });
    expect(screen.getByTestId('design-contrast-brandText')).toHaveTextContent(/1\.60:1/);
    expect(screen.getByTestId('design-save').props.accessibilityState).toMatchObject({ disabled: true });

    await fireEvent.changeText(screen.getByTestId('design-brand'), '#4C1D95');
    await waitFor(() => expect(screen.queryByTestId('design-problems')).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(screen.getByTestId('design-save').props.accessibilityState).toMatchObject({ disabled: false }));
    await fireEvent.press(screen.getByTestId('design-save'));

    await screen.findByTestId('design-notice', {}, { timeout: 5000 });
    expect(writes()).toEqual([
      {
        method: 'PUT',
        path: '/vendor/store/design/theme',
        body: { preset: 'bold', brand: '#4c1d95', accent: null, headingFont: null, radius: null },
      },
    ]);
    // A bad hex never reaches the server's preview.
    expect(server.sent.filter((request) => request.path.endsWith('/preview')).every((request) => (request.body as Settings).brand !== '#4C1D9')).toBe(true);
  });

  it('publishes after confirming; the version shows, and a version can be copied back into the draft', async () => {
    server.draft = blank('fresh');
    await loaded();
    expect(screen.getByTestId('design-publish').props.accessibilityState).toMatchObject({ disabled: false });

    await fireEvent.press(screen.getByTestId('design-publish'));
    expect(screen.getByText('Publish your design?')).toBeTruthy();
    expect(writes()).toEqual([]);
    await fireEvent.press(screen.getByTestId('design-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('design-state')).toHaveTextContent(/Published · version 1/), { timeout: 5000 });
    await screen.findByTestId('design-revision-1', {}, { timeout: 5000 });
    expect(screen.getByTestId('design-revision-live')).toBeTruthy();

    // A second version, then version 1 back into the draft.
    server.draft = blank('minimal');
    server.version = 2;
    server.published = blank('minimal');
    server.revisions.unshift({ version: 2, config: { theme: blank('minimal') }, restoredFrom: null });
    await client.invalidateQueries();
    await screen.findByTestId('design-revision-2', {}, { timeout: 5000 });

    await fireEvent.press(screen.getByTestId('design-revision-restore-1'));
    await fireEvent.press(screen.getByTestId('design-restore-dialog-confirm'));
    await waitFor(() => expect(screen.getByTestId('design-state')).toHaveTextContent(/Unpublished changes/), { timeout: 5000 });
    expect(screen.getByTestId('design-preset-fresh').props.accessibilityState).toMatchObject({ selected: true });
    expect(writes().map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /vendor/store/design/publish',
      'POST /vendor/store/design/revisions/1/restore',
    ]);
  });

  it('without store:publish there is no Publish button', async () => {
    mockAuth.user = { id: 'u1', roles: ['VENDOR'], permissions: ['store:read:own', 'store:manage'] };
    await loaded();
    expect(screen.queryByTestId('design-publish')).toBeNull();
  });
});

describe('the store screen in its theme', () => {
  const flat = (style: unknown): Record<string, unknown> =>
    (StyleSheet.flatten(style as Parameters<typeof StyleSheet.flatten>[0]) ?? {}) as Record<string, unknown>;

  it('draws the published theme: header band, heading typeface, links, selected sort', async () => {
    server.publicTheme = resolve({ preset: 'fresh', brand: '#1b5e20', accent: null, headingFont: null, radius: null });
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('store-public-name', {}, { timeout: 5000 });

    expect(flat(screen.getByTestId('store-public').props.style)).toMatchObject({ backgroundColor: '#f0f0ff', borderRadius: 22 });
    expect(flat(screen.getByTestId('store-public-name').props.style).fontFamily).toBe(fonts.sansSemibold);
    expect(flat(screen.getByTestId('store-public-email').props.style).color).toBe('#1b5e20');
    expect(flat(screen.getByTestId('store-public-sort-newest').props.style)).toMatchObject({ backgroundColor: '#1b5e20' });
  });

  it('with no theme (none published, or the builder off) keeps the marketplace look', async () => {
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('store-public-name', {}, { timeout: 5000 });

    expect(flat(screen.getByTestId('store-public').props.style).backgroundColor).toBeUndefined();
    expect(flat(screen.getByTestId('store-public-name').props.style).fontFamily).toBe(fonts.display);
    expect(flat(screen.getByTestId('store-public-email').props.style).color).toBe(colors.primary);
    expect(flat(screen.getByTestId('store-public-sort-newest').props.style)).toMatchObject({ backgroundColor: colors.primary });
  });

  it('reads a missing theme as the platform look', () => {
    expect(lookFor(null).themed).toBe(false);
    expect(lookFor(undefined).brand).toBe(colors.primary);
  });
});

describe('parity with the website and the server', () => {
  it('uses the same endpoints as the website', () => {
    const web = read('client/src/api/endpoints.js');
    for (const value of [
      ENDPOINTS.vendor.store.design.root,
      ENDPOINTS.vendor.store.design.theme,
      ENDPOINTS.vendor.store.design.preview,
      ENDPOINTS.vendor.store.design.publish,
      ENDPOINTS.vendor.store.design.discard,
      ENDPOINTS.vendor.store.design.revisions,
    ]) {
      expect(web).toContain(`'${value}'`);
    }
    expect(ENDPOINTS.vendor.store.design.restore(3)).toBe('/vendor/store/design/revisions/3/restore');
    expect(web).toContain('`/vendor/store/design/revisions/${version}/restore`');
  });

  it('offers the server’s presets, typefaces and corners', () => {
    const server = read('server/src/constants/storeThemes.js');
    for (const [name, preset] of Object.entries(PRESETS)) {
      expect(server).toContain(`brand: '${preset.brand}'`);
      expect(server).toContain(`${name}: Object.freeze({`);
    }
    expect(server).toContain("STORE_HEADING_FONTS = Object.freeze(['bricolage', 'figtree'])");
    expect(Object.keys(HEADING_FONT_LABELS).sort()).toEqual(['bricolage', 'figtree']);
    for (const [name, radii] of Object.entries(RADII)) {
      expect(server).toContain(`${name}: Object.freeze({ control: ${radii.control}, card: ${radii.card}, panel: ${radii.panel} })`);
    }
    expect(Object.keys(RADIUS_LABELS).sort()).toEqual(['round', 'sharp', 'soft']);
  });

  it('has the same parts as the website screen', () => {
    const web = read('client/src/pages/vendor/VendorStoreDesign.jsx');
    const app = read('mobile/app/vendor/store-design.tsx');
    for (const id of [
      'design-editor',
      'design-state',
      'design-save',
      'design-publish',
      'design-discard',
      'design-problems',
      'design-notice',
      'design-preview',
      'design-revisions',
      'design-revision-live',
      'design-disabled',
    ]) {
      expect(web).toContain(id);
      expect(app).toContain(id);
    }
  });
});
