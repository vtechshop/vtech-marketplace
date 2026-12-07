import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { BrowseCategory } from '../src/features/catalog/useCatalog';

/**
 * ==========================================================================
 *  THE CATEGORIES TAB — the website's All Categories
 * ==========================================================================
 *
 * The categories down the left with their pictures, the chosen one on the
 * right with its count and "View all", then the categories inside it as tiles
 * — or its own products, where it has none. Every way out is the one catalogue
 * screen, filtered to the category.
 */
const mockPush = jest.fn();
let mockBrowse: { isPending: boolean; isError: boolean; isRefetching: boolean; data?: BrowseCategory[]; refetch: jest.Mock };
const mockSearch = jest.fn();

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('expo-image', () => {
  const ReactLib = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { Image: ({ source }: { source: { uri: string } }) => ReactLib.createElement(View, { testID: `image-${source.uri}` }) };
});
jest.mock('../src/components/floatingTabBar', () => ({ useTabBarClearance: () => 96 }));
jest.mock('../src/components/ProductCard', () => {
  const ReactLib = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return { ProductCard: ({ product }: { product: { name: string } }) => ReactLib.createElement(Text, null, product.name) };
});
jest.mock('../src/features/catalog/useCatalog', () => ({
  useBrowseCategories: () => mockBrowse,
  useSearch: (params: unknown) => mockSearch(params),
}));

// eslint-disable-next-line import/first
import CategoriesScreen from '../app/(tabs)/categories';

const node = (over: Partial<BrowseCategory> & Pick<BrowseCategory, 'id' | 'name'>): BrowseCategory => ({
  slug: over.name.toLowerCase().replace(/\s+/g, '-'),
  path: `/${over.id}`,
  depth: 0,
  parentId: null,
  productCount: 1,
  picture: null,
  children: [],
  ...over,
});

const TOOLS = node({
  id: 'c1',
  name: 'Power Tools',
  productCount: 5,
  picture: { url: 'https://img.test/drill.jpg', source: 'product' },
  children: [
    node({ id: 'c11', name: 'Drills', depth: 1, parentId: 'c1', productCount: 4 }),
    node({ id: 'c12', name: 'Saws', depth: 1, parentId: 'c1', productCount: 1 }),
  ],
});
const SEEDS = node({ id: 'c2', name: 'Seeds', productCount: 2 });

beforeEach(() => {
  mockPush.mockClear();
  mockSearch.mockReset();
  mockSearch.mockReturnValue({
    isPending: false,
    isError: false,
    data: { pages: [{ products: [{ id: 'p1', name: 'Tomato Seeds' }, { id: 'p2', name: 'Chilli Seeds' }] }] },
    refetch: jest.fn(),
  });
  mockBrowse = { isPending: false, isError: false, isRefetching: false, data: [TOOLS, SEEDS], refetch: jest.fn() };
});

describe('the Categories tab', () => {
  it('lists every category down the left, with its picture — or its initial where it has none', async () => {
    await render(<CategoriesScreen />);

    expect(screen.getByTestId('category-rail-power-tools')).toBeTruthy();
    expect(screen.getByTestId('category-rail-seeds')).toBeTruthy();
    // A real photo where there is one; never a stock picture where there is not.
    expect(screen.getAllByTestId('image-https://img.test/drill.jpg').length).toBeGreaterThan(0);
    expect(screen.getAllByText('S').length).toBeGreaterThan(0);
  });

  it('opens on the first, with its count and the categories inside it as tiles', async () => {
    await render(<CategoriesScreen />);

    expect(screen.getByTestId('category-rail-power-tools').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByText('5 products')).toBeTruthy();
    expect(screen.getByTestId('category-tile-drills')).toBeTruthy();
    expect(screen.getByTestId('category-tile-saws')).toBeTruthy();
    expect(screen.getByText('1 product')).toBeTruthy();
  });

  it('"View all" and each tile open the catalogue, filtered to that category', async () => {
    await render(<CategoriesScreen />);

    await fireEvent.press(screen.getByTestId('category-view-all'));
    expect(mockPush.mock.calls[0][0]).toMatchObject({
      pathname: '/(tabs)/search',
      params: { category: 'c1', categoryName: 'Power Tools' },
    });
    expect(typeof mockPush.mock.calls[0][0].params.visit).toBe('string');

    await fireEvent.press(screen.getByTestId('category-tile-saws'));
    expect(mockPush.mock.calls[1][0].params).toMatchObject({ category: 'c12', categoryName: 'Saws' });
  });

  it('choosing one with nothing inside it shows its own products', async () => {
    await render(<CategoriesScreen />);
    await fireEvent.press(screen.getByTestId('category-rail-seeds'));

    expect(screen.getByTestId('category-rail-seeds').props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByText('Products in Seeds')).toBeTruthy();
    expect(mockSearch).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'c2' }));
    expect(screen.getByText('Tomato Seeds')).toBeTruthy();
    expect(screen.getByText('Chilli Seeds')).toBeTruthy();
  });

  it('says so when there is nothing to show yet', async () => {
    mockBrowse.data = [];
    await render(<CategoriesScreen />);
    expect(screen.getByText('No categories yet')).toBeTruthy();
  });
});
