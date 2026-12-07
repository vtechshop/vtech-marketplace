import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react-native';
import { Dimensions, StyleSheet } from 'react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';

/**
 * ==========================================================================
 *  RETAIL HOME — the banners, then the products
 * ==========================================================================
 *
 * Top to bottom: the administrator's Home banners, then the storefront's
 * sections — with the search bar over the top of the page, where it slides
 * away while scrolling down and comes back on the way up. The old opening — its heading, its two lines and
 * "Browse all N products" — and the "On the storefront now" pair are gone; the
 * banners take their place. With no banners the page goes straight from the
 * search to the products.
 *
 * The catalogue and banner hooks are stand-ins handing the screen its data:
 * what it draws, and in which order, is under test.
 */
const mockPush = jest.fn();

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/auth/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
jest.mock('../src/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('../src/components/SponsoredSpaceArea', () => ({ SponsoredSpaceArea: () => null }));

const product = (id: string, price: number) => ({
  id,
  name: `Product ${id}`,
  brand: 'ProLine',
  sku: `SKU-${id}`,
  channels: ['B2C'],
  media: [],
  b2c: { price, mrp: price + 2000, offerPrice: null },
  availability: { inStock: true, availabilityBand: null },
});

const query = (data: unknown) => ({
  data,
  isPending: false,
  isError: false,
  isSuccess: true,
  isRefetching: false,
  refetch: jest.fn(),
});
jest.mock('../src/features/catalog/useCatalog', () => ({
  useHome: () =>
    query({ totalPublished: 10, deals: [product('d1', 10000), product('d2', 20000)], newArrivals: [product('n1', 30000)] }),
  useSponsored: () => query({ sponsored: [] }),
  useFacets: () => query({ brands: [{ name: 'ProLine', count: 3 }] }),
  useReportAdEvent: () => ({ mutate: jest.fn() }),
  useSponsoredImpressions: () => undefined,
}));

const mockBanners: { list: unknown[] } = { list: [] };
jest.mock('../src/features/banners/useBanners', () => ({
  bannerKeys: { live: ['catalog', 'banners'] },
  useStorefrontBanners: () => query(mockBanners.list),
}));

/* eslint-disable import/first */
import HomeScreen from '../app/(tabs)/index';
/* eslint-enable import/first */

function drawnInOrder(): string[] {
  const out: string[] = [];
  const walk = (node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null) => {
    if (!node) return;
    if (typeof node === 'string') return void out.push(node);
    if (Array.isArray(node)) return node.forEach(walk);
    const { testID } = node.props as { testID?: string };
    if (testID) out.push(testID);
    (node.children ?? []).forEach((child) => walk(child as ReactTestRendererJSON));
  };
  walk(screen.toJSON() as ReactTestRendererJSON);
  return out;
}

let client: QueryClient;
beforeEach(() => {
  mockPush.mockClear();
  mockBanners.list = [
    { id: 'b1', imageUrl: 'https://cdn.example/b1.png', width: 1500, height: 500, altText: 'Monsoon sale', productId: 'd1' },
  ];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => client.clear());

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <HomeScreen />
    </QueryClientProvider>,
  );


/** The banner list, edge to edge: each page is the full screen width, with no side margin. */
const expectEdgeToEdge = () => {
  const list = screen.getByTestId('home-banners-list');
  const style = Object.assign({}, ...[list.props.style].flat(Infinity).filter(Boolean));
  expect(list.props.getItemLayout(null, 1).offset).toBe(Dimensions.get('window').width);
  expect(style.marginHorizontal ?? 0).toBe(0);
};

describe('Retail Home, top to bottom', () => {
  it('the banners run edge to edge: the full screen width, no side margin', async () => {
    await mount();
    await screen.findByTestId('home-banners-list');
    expectEdgeToEdge();
  });

  it('the banners, then the storefront sections and their products', async () => {
    await mount();
    const order = drawnInOrder();
    const at = (marker: string) => {
      const index = order.findIndex((entry) => entry === marker || entry.startsWith(marker));
      if (index < 0) throw new Error(`not on the screen: ${marker}`);
      return index;
    };
    const sequence = [at('home-banners'), at('home-banner-b1'), at('home-deals-all'), at('product-card-')];
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  });

  it('the search box sits over the top of the page, not in what scrolls', async () => {
    await mount();

    // Pinned to the top, over the page — so it can slide away and come back.
    const overlay = screen.getByTestId('home-search-overlay');
    expect(StyleSheet.flatten(overlay.props.style)).toEqual(
      expect.objectContaining({ position: 'absolute', top: 0, left: 0, right: 0 }),
    );
    expect(within(overlay).getByTestId('home-search')).toBeTruthy();
    expect(within(screen.getByTestId('home')).queryByTestId('home-search')).toBeNull();
  });

  it('the old opening and its showcase are gone — words, button and products alike', async () => {
    await mount();
    expect(screen.queryByText(/add it to your cart, and it.s on its way/)).toBeNull();
    expect(screen.queryByText(/^Approved listings from sellers on Marketplace/)).toBeNull();
    expect(screen.queryByText('Shop the storefront')).toBeNull();
    expect(screen.queryByText('On the storefront now')).toBeNull();
    expect(screen.queryByText(/^Browse all \d+ products/)).toBeNull();
    expect(screen.queryByTestId('home-browse-all')).toBeNull();
    expect(screen.queryByTestId('home-showcase')).toBeNull();
  });

  it('with no banners, the page goes from the search straight to the products', async () => {
    mockBanners.list = [];
    await mount();
    expect(screen.queryByTestId('home-banners')).toBeNull();
    expect(screen.getByTestId('home-search')).toBeTruthy();
    expect(screen.getByTestId('home-deals-all')).toBeTruthy();
  });

  it('the products on it keep their actions: Add to cart on each card', async () => {
    await mount();
    expect(screen.getAllByTestId(/^add-to-cart-/).length).toBeGreaterThan(0);
  });
});
