import React from 'react';
import { StyleSheet } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactTestRendererJSON } from 'react-test-renderer';

/**
 * ==========================================================================
 *  RETAIL HOME — products first
 * ==========================================================================
 *
 * Top to bottom: the search bar, a compact opening (a small label, a heading,
 * two lines, and "Browse all N products"), then "On the storefront now" and its
 * products, then the rest of the page. The opening's words and its button are
 * the ones the device flows read; only their size and place changed.
 *
 * The catalogue hooks are stand-ins handing the screen its data: what it draws,
 * and in which order, is under test.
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

const query = (data: unknown) => ({ data, isPending: false, isError: false, isRefetching: false, refetch: jest.fn() });
jest.mock('../src/features/catalog/useCatalog', () => ({
  useHome: () =>
    query({ totalPublished: 10, deals: [product('d1', 10000), product('d2', 20000)], newArrivals: [product('n1', 30000)] }),
  useSponsored: () => query({ sponsored: [] }),
  useFacets: () => query({ brands: [{ name: 'ProLine', count: 3 }] }),
  useReportAdEvent: () => ({ mutate: jest.fn() }),
  useSponsoredImpressions: () => undefined,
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
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => client.clear());

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <HomeScreen />
    </QueryClientProvider>,
  );

describe('Retail Home, top to bottom', () => {
  it('search, the compact opening, then "On the storefront now" and its products — before the rest', async () => {
    await mount();
    const order = drawnInOrder();
    const at = (marker: string) => {
      const index = order.findIndex((entry) => entry === marker || entry.startsWith(marker));
      if (index < 0) throw new Error(`not on the screen: ${marker}`);
      return index;
    };
    const sequence = [
      at('home-search'),
      at('Shop the storefront'),
      at('home-browse-all'),
      at('home-showcase'),
      at('On the storefront now'),
      at('product-card-'),
      at('home-deals-all'),
    ];
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
  });

  it('the opening keeps its words, two lines of description at most, and a heading — not a banner', async () => {
    await mount();
    expect(screen.getByText('Find it, add it to your cart, and it’s on its way')).toBeTruthy();
    const description = screen.getByText(/^Approved listings from sellers on Marketplace/);
    expect(description.props.numberOfLines).toBe(2);
  });

  it('"Browse all N products" is still there, says the total, sizes to its words, and opens the catalogue', async () => {
    await mount();
    const button = screen.getByTestId('home-browse-all');
    expect(screen.getByText(/^Browse all 10 products/)).toBeTruthy();
    expect(StyleSheet.flatten(button.props.style).alignSelf).toBe('flex-start');

    await fireEvent.press(button);
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/(tabs)/search' }));
  });

  it('the products on it keep their actions: Add to cart on each card', async () => {
    await mount();
    expect(screen.getAllByTestId(/^add-to-cart-/).length).toBeGreaterThan(0);
  });
});
