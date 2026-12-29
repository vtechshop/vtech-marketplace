import React from 'react';
import fs from 'fs';
import path from 'path';
import { StyleSheet } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  STORE HOME PAGE SECTIONS (SaaS S6b) — the website's, on a phone
 * ==========================================================================
 *
 *   product cards and the quick view inside a store wear the store's theme
 *     (its brand on Add to cart, its accent on the discount), and keep the
 *     marketplace's look everywhere else
 *   the store screen draws the PUBLISHED sections the API sends, all ten kinds
 *   the seller adds, moves, removes and saves sections (the server's shape),
 *     and the server's problems are shown on their section
 *   the owner's preview reads the owner-only preview route
 *   collections: created in the server's shape; "in use" refused in its words
 *   the same endpoints and the same text rules as the website
 */
const mockPush = jest.fn();
const mockParams: Record<string, string> = {};

jest.mock('expo-router', () => {
  const Stack = Object.assign(() => null, { Screen: () => null });
  return {
    Stack,
    Redirect: () => null,
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
    usePathname: () => '/vendor/store-sections',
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
import { ProductCard } from '../src/components/ProductCard';
import { ProductQuickView } from '../src/components/ProductQuickView';
import { StoreThemeProvider, type StoreTheme } from '../src/features/stores/storeTheme';
import { inlineParts, parseBlocks, settingsPayload, trustBadgeText } from '../src/features/stores/sectionCatalog';
import StoreScreen from '../app/store/[slug]';
import StoreSectionsScreen from '../app/vendor/store-sections';
import StorePreviewScreen from '../app/vendor/store-preview';
import StoreCollectionsScreen from '../app/vendor/store-collections';
import { colors } from '../src/ui/theme';
/* eslint-enable import/first */

const ROOT = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const BRAND = '#4c1d95';
const BRAND_DEEP = '#2e1065';
const ACCENT = '#fb923c';
const THEME: StoreTheme = {
  preset: 'bold',
  headingFont: 'bricolage',
  radius: { name: 'sharp', control: 2, card: 4, panel: 6 },
  colors: { brand: BRAND, onBrand: '#ffffff', accent: ACCENT, onAccent: '#121e1f', surface: '#ffffff', ink: '#121e1f' },
  scale: {
    brand: { '50': '#f5f3ff', '200': '#ddd6fe', '600': BRAND, '800': BRAND_DEEP },
    accent: { '50': '#fff7ed', '400': ACCENT, '800': '#9a3412' },
  },
};

const product = (id: string, name: string, discounted = false) => ({
  id,
  name,
  slug: name.toLowerCase().replace(/\s+/g, '-'),
  media: [],
  channels: ['B2C'],
  b2c: discounted
    ? { mrp: 59900, retailPrice: 59900, offerPrice: 49900, minQty: 1, maxQty: 10 }
    : { mrp: 59900, retailPrice: 49900, offerPrice: null, minQty: 1, maxQty: 10 },
  b2b: null,
  availability: { state: 'IN_STOCK' },
});

const styleOf = (testID: string) => StyleSheet.flatten(screen.getByTestId(testID).props.style) as Record<string, unknown>;

type Sent = { method: string; path: string; body: unknown };
let server: {
  sent: Sent[];
  draft: unknown[];
  version: number;
  publishedSections: unknown[] | null;
  saveError: unknown | null;
  collections: { id: string; title: string; productCount: number }[];
  deleteInUse: boolean;
};

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

const RENDERED = [
  { id: 'sec_aaaaaaaa', type: 'hero', heading: 'Welcome to Anbu Fresh', subheading: 'Picked this morning', image: null, cta: { label: 'Shop now', link: { kind: 'storeSearch', q: 'mango', href: '/store/anbu-fresh?q=mango' } }, align: 'left' },
  { id: 'sec_bbbbbbbb', type: 'featuredCollection', title: 'Our picks', description: null, layout: 'grid', products: [product('p1', 'Alphonso Mango', true)], handles: { p1: 'alphonso-mango' } },
  { id: 'sec_cccccccc', type: 'productGrid', title: 'Newest', source: 'newest', products: [product('p2', 'Banana')], handles: {} },
  { id: 'sec_dddddddd', type: 'imageWithText', image: { url: 'https://res.cloudinary.com/x/image/upload/a.jpg', alt: 'Farm' }, heading: 'Our farm', body: 'Since 1990', imageSide: 'left' },
  { id: 'sec_eeeeeeee', type: 'richText', heading: null, body: '**Fresh** stock\n- Daily\n- *Local*' },
  { id: 'sec_ffffffff', type: 'banner', image: { url: 'https://res.cloudinary.com/x/image/upload/b.jpg', alt: null }, link: null },
  { id: 'sec_gggggggg', type: 'testimonials', title: null, items: [{ quote: 'Lovely', name: 'Meena' }] },
  { id: 'sec_hhhhhhhh', type: 'faq', title: null, items: [{ question: 'Do you deliver?', answer: 'Yes, every day.' }] },
  { id: 'sec_iiiiiiii', type: 'contact', title: null, email: 'shop@example.com', phone: null, address: null },
  { id: 'sec_jjjjjjjj', type: 'trustBadges', title: null, badges: [{ key: 'replacement', days: 7 }] },
];

const designJSON = () => ({
  draft: { theme: { preset: 'bold', brand: BRAND, accent: null, headingFont: null, radius: null }, homepage: { sections: server.draft } },
  published: null,
  version: server.version,
  publishedAt: null,
  draftUpdatedAt: null,
  restoredFrom: null,
  hasUnpublishedChanges: true,
  resolved: { draft: { ...THEME, contrast: [], readable: true }, published: null },
  canPublish: true,
});

const answer = async (url: unknown, init: { method?: string; body?: unknown } = {}) => {
  const route = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api\/v1/, '').split('?')[0];
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  server.sent.push({ method, path: route, body });

  if (route === '/platform/features') return json(200, { success: true, data: { features: { stores: true, storeBuilder: true } } });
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
          theme: THEME,
          sections: server.publishedSections,
        },
      },
    });
  }
  if (route === '/stores/anbu-fresh/products') {
    return json(200, {
      success: true,
      data: [product('p9', 'Coconut', true)],
      meta: { pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false } },
    });
  }
  if (route === '/vendor/store/design' && method === 'GET') {
    return json(200, { success: true, data: { design: designJSON(), themes: [], references: { products: { p1: { name: 'Alphonso Mango', sku: 'M1', status: 'PUBLISHED' } } } } });
  }
  if (route === '/vendor/store/design/sections' && method === 'PUT') {
    if (server.saveError) return json(422, server.saveError);
    server.draft = (body as { sections: unknown[] }).sections.map((section, index) => ({ id: `sec_saved00${index}`, ...(section as object) }));
    return json(200, { success: true, data: { design: designJSON(), references: { products: {} } } });
  }
  if (route === '/vendor/store/design/publish') {
    server.version += 1;
    return json(200, { success: true, data: { design: { ...designJSON(), hasUnpublishedChanges: false } } });
  }
  if (route === '/vendor/store/design/preview') {
    return json(200, {
      success: true,
      data: {
        preview: {
          store: { slug: 'anbu-fresh', path: '/store/anbu-fresh', name: 'Anbu Fresh', description: '', contact: { email: null, phone: null, address: null }, branding: { logo: null, banner: null }, publishedAt: null, theme: THEME },
          sections: [RENDERED[0], RENDERED[4]],
          status: 'DRAFT',
          hasUnpublishedChanges: true,
        },
      },
    });
  }
  if (route === '/vendor/store/design/collections' && method === 'GET') {
    return json(200, { success: true, data: { collections: server.collections } });
  }
  if (route === '/vendor/store/design/collections' && method === 'POST') {
    const input = body as { title: string; productIds: string[] };
    server.collections.push({ id: 'c2', title: input.title, productCount: input.productIds.length });
    return json(201, { success: true, data: { collection: server.collections[server.collections.length - 1] } });
  }
  if (/^\/vendor\/store\/design\/collections\/c1$/.test(route) && method === 'DELETE') {
    if (server.deleteInUse) {
      return json(409, { success: false, code: 'COLLECTION_IN_USE', message: 'This collection is on your home page. Remove its section first.' });
    }
    server.collections = server.collections.filter((collection) => collection.id !== 'c1');
    return json(200, { success: true, data: {} });
  }
  if (route === '/vendor/pickers/products') {
    return json(200, { success: true, data: { products: [{ id: 'p5', name: 'Jackfruit', sku: 'J5', brand: null, status: 'PUBLISHED', channels: ['B2C'], thumbnail: null, sellable: true }] } });
  }
  return json(404, { success: false, message: `no route for ${method} ${route}` });
};

let client: QueryClient;
beforeEach(() => {
  server = { sent: [], draft: [], version: 0, publishedSections: null, saveError: null, collections: [{ id: 'c1', title: 'Our picks', productCount: 1 }], deleteInUse: false };
  mockParams.slug = 'anbu-fresh';
  delete mockParams.q;
  mockPush.mockReset();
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

/* ------------------------------------------------------------ the theme */

describe('Product cards and the quick view inside a store', () => {
  it('a product card inside a themed store uses the store’s brand colour; outside it, the marketplace’s', async () => {
    const item = product('p1', 'Alphonso Mango', true) as never;
    await render(
      <StoreThemeProvider theme={THEME}>
        <ProductCard product={item} />
      </StoreThemeProvider>,
      { wrapper },
    );
    expect(styleOf('add-to-cart-p1').backgroundColor).toBe(BRAND);
    expect(styleOf('add-to-cart-p1').borderRadius).toBe(THEME.radius.control);
    expect(styleOf('discount-p1').backgroundColor).toBe(ACCENT);
    expect(styleOf('product-card-image-p1').borderRadius).toBe(THEME.radius.control);
    await screen.unmount();

    await render(<ProductCard product={item} />, { wrapper });
    expect(styleOf('add-to-cart-p1').backgroundColor).toBe(colors.primary);
    expect(styleOf('discount-p1').backgroundColor).toBe(colors.accent);
    await screen.unmount();

    // A store with no theme published: the marketplace's look too.
    await render(
      <StoreThemeProvider theme={null}>
        <ProductCard product={item} />
      </StoreThemeProvider>,
      { wrapper },
    );
    expect(styleOf('add-to-cart-p1').backgroundColor).toBe(colors.primary);
  });

  it('the quick view opened inside a store uses its brand, and its details stay in the store', async () => {
    const item = product('p1', 'Alphonso Mango', true) as never;
    await render(
      <StoreThemeProvider theme={THEME}>
        <ProductQuickView product={item} onClose={() => {}} detailsHref="/store/anbu-fresh/products/alphonso-mango" />
      </StoreThemeProvider>,
      { wrapper },
    );
    expect(styleOf('quick-view-add').backgroundColor).toBe(BRAND);
    await fireEvent.press(screen.getByTestId('quick-view-details'));
    expect(mockPush).toHaveBeenCalledWith('/store/anbu-fresh/products/alphonso-mango');
    await screen.unmount();

    await render(<ProductQuickView product={item} onClose={() => {}} />, { wrapper });
    expect(styleOf('quick-view-add').backgroundColor).toBe(colors.primary);
    await fireEvent.press(screen.getByTestId('quick-view-details'));
    expect(mockPush).toHaveBeenLastCalledWith('/product/p1');
  });

  it('on the store screen, cards in the list and in sections, and the quick view, wear the store’s theme', async () => {
    server.publishedSections = [RENDERED[1]];
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('store-section-featuredCollection', {}, { timeout: 5000 });
    expect(styleOf('add-to-cart-p1').backgroundColor).toBe(BRAND);
    await screen.findByTestId('add-to-cart-p9');
    expect(styleOf('add-to-cart-p9').backgroundColor).toBe(BRAND);

    await fireEvent.press(screen.getByTestId('quick-view-open-p1'));
    expect(styleOf('quick-view-add').backgroundColor).toBe(BRAND);
    await fireEvent.press(screen.getByTestId('quick-view-details'));
    expect(mockPush).toHaveBeenCalledWith('/store/anbu-fresh/products/alphonso-mango');
  });
});

/* ------------------------------------------------------------ rendering */

describe('The store’s published sections', () => {
  it('draws all ten kinds, in order, from what the server sent', async () => {
    server.publishedSections = RENDERED;
    await render(<StoreScreen />, { wrapper });
    const list = await screen.findByTestId('store-sections', {}, { timeout: 5000 });
    for (const section of RENDERED) expect(within(list).getByTestId(`store-section-${section.type}`)).toBeTruthy();
    expect(screen.getByTestId('store-section-hero')).toHaveTextContent(/Welcome to Anbu Fresh/);
    expect(screen.getByTestId('store-section-testimonials')).toHaveTextContent(/Shared by the store\./);
    expect(screen.getByTestId('store-trust-replacement')).toHaveTextContent(/within 7 days of delivery/);
    expect(screen.queryByText('Yes, every day.')).toBeNull();
    await fireEvent.press(screen.getByTestId('store-faq-0'));
    expect(screen.getByText('Yes, every day.')).toBeTruthy();

    // A section's link goes to the store's own page.
    await fireEvent.press(screen.getByTestId('store-section-hero-cta'));
    expect(mockPush).toHaveBeenCalledWith('/store/anbu-fresh?q=mango');
  });

  it('draws nothing extra while the server sends no sections', async () => {
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('store-public-name', {}, { timeout: 5000 });
    expect(screen.queryByTestId('store-sections')).toBeNull();
  });

  it('a search link opens the store with its search filled in', async () => {
    mockParams.q = 'mango';
    await render(<StoreScreen />, { wrapper });
    await screen.findByTestId('store-public-name', {}, { timeout: 5000 });
    await waitFor(() =>
      expect(server.sent.some((request) => request.path === '/stores/anbu-fresh/products')).toBe(true),
    );
    expect(screen.getByTestId('store-public-search').props.value).toBe('mango');
  });

  it('parses text exactly as the website does, and never as markup', () => {
    expect(parseBlocks('**Fresh** stock\nevery day\n\n- one\n- two\n1. first')).toEqual([
      { kind: 'paragraph', lines: ['**Fresh** stock', 'every day'] },
      { kind: 'bullets', items: ['one', 'two'] },
      { kind: 'numbers', items: ['first'] },
    ]);
    expect(inlineParts('a **b** *c* _d_ <b>e</b>')).toEqual([
      { text: 'a ' },
      { text: 'b', bold: true },
      { text: ' ' },
      { text: 'c', italic: true },
      { text: ' ' },
      { text: 'd', italic: true },
      { text: ' <b>e</b>' },
    ]);
    const web = read('client/src/features/stores/sectionCatalog.js');
    expect(web).toContain('const BULLET = /^\\s*[-*]\\s+(.*)$/;');
    expect(web).toContain('const NUMBERED = /^\\s*\\d+[.)]\\s+(.*)$/;');
    expect(read('client/src/features/stores/RichText.jsx')).toContain('const INLINE = /(\\*\\*[^*\\n]+\\*\\*|\\*[^*\\n]+\\*|_[^_\\n]+_)/g;');
    expect(trustBadgeText({ key: 'freeDelivery', thresholdMinor: 49900 })).toMatch(/add up to ₹499\.00 or more/);
    expect(trustBadgeText({ key: 'cashOnDelivery', maxOrderMinor: null })).toBe('Cash on delivery on eligible orders');
  });
});

/* --------------------------------------------------------------- editor */

describe('The sections editor', () => {
  const loaded = async () => {
    await render(<StoreSectionsScreen />, { wrapper });
    await screen.findByTestId('sections-empty', {}, { timeout: 5000 });
  };
  const add = async (type: string) => {
    await fireEvent.press(screen.getByTestId('sections-add-type'));
    await fireEvent.press(await screen.findByTestId(`sections-add-type-option-${type}`));
    await fireEvent.press(screen.getByTestId('sections-add'));
  };

  it('adds, moves and removes sections, then saves the list in the server’s shape', async () => {
    await loaded();
    await add('hero');
    await fireEvent.changeText(screen.getByTestId('field-heading'), 'Welcome');
    await add('richText');
    await fireEvent.changeText(screen.getByTestId('field-body'), '**Fresh** stock');
    await add('faq');
    expect(screen.getByTestId('sections-type-2')).toHaveTextContent(/Questions and answers/);

    // The text up to the top; the questions removed.
    await fireEvent.press(screen.getByTestId('sections-up-1'));
    expect(screen.getByTestId('sections-type-0')).toHaveTextContent(/Text/);
    await fireEvent.press(screen.getByTestId('sections-remove-2'));
    await fireEvent.press(within(screen.getByTestId('sections-remove-confirm')).getByText('Remove'));
    expect(screen.queryByTestId('sections-item-2')).toBeNull();

    await fireEvent.press(screen.getByTestId('sections-save'));
    await screen.findByTestId('sections-notice');
    const put = writes().find((request) => request.path === '/vendor/store/design/sections');
    expect(put?.method).toBe('PUT');
    expect(put?.body).toEqual({
      sections: [
        { type: 'richText', settings: { heading: null, body: '**Fresh** stock' } },
        { type: 'hero', settings: { heading: 'Welcome', subheading: null, image: null, cta: null, align: 'left' } },
      ],
    });

    // Saved: preview and publish are offered.
    await fireEvent.press(screen.getByTestId('sections-preview'));
    expect(mockPush).toHaveBeenCalledWith('/vendor/store-preview');
    await fireEvent.press(screen.getByTestId('sections-publish'));
    await waitFor(() => expect(writes().some((request) => request.path === '/vendor/store/design/publish')).toBe(true));
  });

  it('shows the server’s problems on the section they belong to', async () => {
    server.saveError = {
      success: false,
      code: 'SECTIONS_INVALID',
      message: 'Some sections need attention.',
      errors: [{ field: 'sections.1.settings.heading', message: 'Add a heading' }],
    };
    await loaded();
    await add('richText');
    await fireEvent.changeText(screen.getByTestId('field-body'), 'Hello');
    await add('hero');
    await fireEvent.press(screen.getByTestId('sections-save'));
    await screen.findByTestId('sections-error');
    expect(screen.getByTestId('sections-problems-1')).toHaveTextContent(/Add a heading/);
    expect(screen.queryByTestId('sections-problems-0')).toBeNull();
  });

  it('sends only what the server takes for each kind', () => {
    expect(settingsPayload('banner', { image: { publicId: 'abc', url: 'https://x/y.jpg', alt: '' }, link: null })).toEqual({
      image: { publicId: 'abc', alt: null },
      link: null,
    });
    expect(settingsPayload('faq', { title: ' ', items: [{ question: 'Q', answer: 'A' }] })).toEqual({
      title: null,
      items: [{ question: 'Q', answer: 'A' }],
    });
  });
});

/* -------------------------------------------------------------- preview */

describe('The owner’s preview', () => {
  it('reads the owner-only preview route and draws the draft in its theme', async () => {
    await render(<StorePreviewScreen />, { wrapper });
    await screen.findByTestId('store-sections', {}, { timeout: 5000 });
    expect(screen.getByTestId('store-preview-banner')).toHaveTextContent(/only you can see this/);
    expect(screen.getByTestId('store-preview-unpublished')).toBeTruthy();
    expect(screen.getByTestId('store-section-hero')).toBeTruthy();
    expect(screen.getByTestId('store-section-richText')).toBeTruthy();
    expect(server.sent.some((request) => request.path === '/vendor/store/design/preview')).toBe(true);
    // Links do nothing in a preview.
    await fireEvent.press(screen.getByTestId('store-section-hero-cta'));
    expect(mockPush).not.toHaveBeenCalled();
  });
});

/* ----------------------------------------------------------- collections */

describe('Collections', () => {
  it('creates one in the server’s shape', async () => {
    await render(<StoreCollectionsScreen />, { wrapper });
    await fireEvent.press(await screen.findByTestId('collections-new', {}, { timeout: 5000 }));
    await fireEvent.changeText(screen.getByTestId('collections-title'), 'Summer fruit');
    await fireEvent(screen.getByTestId('collections-picker-search'), 'focus');
    await fireEvent.changeText(screen.getByTestId('collections-picker-search'), 'Jack');
    await fireEvent.press(await screen.findByTestId('collections-picker-option-p5', {}, { timeout: 3000 }));
    expect(screen.getByTestId('collections-product-p5')).toHaveTextContent(/Jackfruit/);
    await fireEvent.press(screen.getByTestId('collections-save'));
    await waitFor(() =>
      expect(writes().find((request) => request.path === '/vendor/store/design/collections')?.body).toEqual({
        title: 'Summer fruit',
        description: '',
        // S6c: what it shows, and whether shoppers see it.
        kind: 'MANUAL',
        visible: true,
        productIds: ['p5'],
      }),
    );
  });

  it('a collection on the home page is not deleted, in the server’s words', async () => {
    server.deleteInUse = true;
    await render(<StoreCollectionsScreen />, { wrapper });
    await fireEvent.press(await screen.findByTestId('collections-delete', {}, { timeout: 5000 }));
    await fireEvent.press(within(screen.getByTestId('collections-delete-confirm')).getByText('Delete'));
    expect(await screen.findByTestId('collections-delete-error')).toHaveTextContent(/Remove its section first/);
  });
});

/* --------------------------------------------------------------- parity */

describe('Parity with the website and the server', () => {
  it('uses the same endpoints as the website', () => {
    const design = ENDPOINTS.vendor.store.design;
    expect(design.sections).toBe('/vendor/store/design/sections');
    expect(design.images).toBe('/vendor/store/design/images');
    expect(design.draftPreview).toBe('/vendor/store/design/preview');
    expect(design.collections).toBe('/vendor/store/design/collections');
    expect(design.collection('c1')).toBe('/vendor/store/design/collections/c1');
    const web = read('client/src/api/endpoints.js');
    for (const value of [design.sections, design.images, design.draftPreview, design.collections]) {
      expect(web).toContain(`'${value}'`);
    }
  });

  it('offers the same ten kinds and limits as the server', () => {
    const server = read('server/src/constants/storeSections.js');
    for (const type of ['hero', 'featuredCollection', 'productGrid', 'imageWithText', 'richText', 'banner', 'testimonials', 'faq', 'contact', 'trustBadges']) {
      expect(server).toContain(`'${type}'`);
    }
    expect(server).toMatch(/STORE_SECTIONS_MAX = 20/);
  });
});
