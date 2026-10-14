import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { ProductDTO } from '../src/api/types';
import {
  mayAutoLoadNextPage,
  mayLoadNextPage,
  mergeProductPages,
  pagingFoot,
} from '../src/features/catalog/storefront';
import { ApiError } from '../src/api/client';

/**
 * ==========================================================================
 *  THE CATALOGUE, PAGE AFTER PAGE — and the words for "nothing"
 * ==========================================================================
 *
 *   UX-25  the next page: seen loading, kept when it fails, asked for once
 *          empty states in the website's words        pages/ProductList.jsx,
 *          Cart.jsx, Orders.jsx, Wishlist.jsx, account/Notifications.jsx
 *
 * The website pages with Previous / Next; the phone asks for the next page as
 * the list is scrolled. What is the same is the request — the same search, the
 * same filters, the next page number — and that is what `useSearch` sends.
 * Here its answer is a stand-in, and what the screen does with it is tested.
 */
const mockPush = jest.fn();
const mockFetchNextPage = jest.fn();
const mockRefetch = jest.fn();
const mockSearch = {
  pages: undefined as { products: ProductDTO[]; total: number; sponsored: never[]; suggestions: null; category: null }[] | undefined,
  isPending: false,
  isError: false,
  isFetchNextPageError: false,
  isFetchingNextPage: false,
  hasNextPage: false,
  error: null as unknown,
  asked: [] as Record<string, unknown>[],
};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, setParams: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useFocusEffect: () => undefined,
}));
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/lib/useDebouncedValue', () => ({ useDebouncedValue: (value: unknown) => value }));
jest.mock('../src/components/SponsoredSpaceArea', () => ({ SponsoredSpaceArea: () => null }));
jest.mock('../src/components/ProductQuickView', () => ({ ProductQuickView: () => null }));
jest.mock('../src/components/ProductCard', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    ProductCard: ({ product }: { product: { id: string; name: string } }) => (
      <Text testID={`card-${product.id}`}>{product.name}</Text>
    ),
  };
});
jest.mock('../src/features/catalog/useCatalog', () => ({
  useCategories: () => ({ data: [] }),
  useFacets: () => ({ data: undefined }),
  useReportAdEvent: () => ({ mutate: jest.fn() }),
  useSponsoredImpressions: () => undefined,
  useSearch: (params: Record<string, unknown>) => {
    mockSearch.asked.push(params);
    return {
      data: mockSearch.pages ? { pages: mockSearch.pages } : undefined,
      isPending: mockSearch.isPending,
      isError: mockSearch.isError,
      isFetchNextPageError: mockSearch.isFetchNextPageError,
      isFetchingNextPage: mockSearch.isFetchingNextPage,
      hasNextPage: mockSearch.hasNextPage,
      isRefetching: false,
      error: mockSearch.error,
      fetchNextPage: mockFetchNextPage,
      refetch: mockRefetch,
    };
  },
}));

/* eslint-disable import/first */
import SearchScreen from '../app/(tabs)/search';
/* eslint-enable import/first */

const item = (id: string): ProductDTO => ({ id, name: `Product ${id}` }) as unknown as ProductDTO;
const page = (ids: string[], total = 40) => ({
  products: ids.map(item),
  total,
  sponsored: [] as never[],
  suggestions: null,
  category: null,
});

beforeEach(() => {
  mockPush.mockClear();
  mockFetchNextPage.mockClear();
  mockRefetch.mockClear();
  mockSearch.pages = [page(['a', 'b'])];
  mockSearch.isPending = false;
  mockSearch.isError = false;
  mockSearch.isFetchNextPageError = false;
  mockSearch.isFetchingNextPage = false;
  mockSearch.hasNextPage = false;
  mockSearch.error = null;
  mockSearch.asked = [];
});

/* ========================================================================== */

describe('UX-25 — the rules of paging', () => {
  it('each product once, in the order the server sent', () => {
    const merged = mergeProductPages([
      { products: [{ id: 'a' }, { id: 'b' }] },
      { products: [{ id: 'b' }, { id: 'c' }] },
      { products: [{ id: 'a' }, { id: 'd' }] },
    ]);
    expect(merged.map((product) => product.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(mergeProductPages(undefined)).toEqual([]);
  });

  const state = { count: 20, hasNextPage: true, isFetchingNextPage: false, isFetchNextPageError: false };

  it('the foot of the list says what is happening', () => {
    expect(pagingFoot(state)).toBe('more');
    expect(pagingFoot({ ...state, isFetchingNextPage: true })).toBe('loading');
    expect(pagingFoot({ ...state, isFetchNextPageError: true })).toBe('error');
    expect(pagingFoot({ ...state, hasNextPage: false })).toBe('end');
    // An empty list has no foot: its empty state speaks for it.
    expect(pagingFoot({ ...state, count: 0 })).toBe('none');
  });

  it('scrolling never asks while a page is loading, nor straight after one failed', () => {
    expect(mayAutoLoadNextPage(state)).toBe(true);
    expect(mayAutoLoadNextPage({ ...state, isFetchingNextPage: true })).toBe(false);
    expect(mayAutoLoadNextPage({ ...state, isFetchNextPageError: true })).toBe(false);
    expect(mayAutoLoadNextPage({ ...state, hasNextPage: false })).toBe(false);
  });

  it('a button may ask again after a failure — but still not while one is loading', () => {
    expect(mayLoadNextPage({ hasNextPage: true, isFetchingNextPage: false })).toBe(true);
    expect(mayLoadNextPage({ hasNextPage: true, isFetchingNextPage: true })).toBe(false);
    expect(mayLoadNextPage({ hasNextPage: false, isFetchingNextPage: false })).toBe(false);
  });
});

describe('UX-25 — the catalogue screen', () => {
  it('a product that comes back on a second page is shown once', async () => {
    mockSearch.pages = [page(['a', 'b']), page(['b', 'c'])];
    await render(<SearchScreen />);

    expect(screen.getAllByTestId('card-b')).toHaveLength(1);
    expect(screen.getByTestId('card-a')).toBeTruthy();
    expect(screen.getByTestId('card-c')).toBeTruthy();
  });

  it('loading the next page is said, under the products already there', async () => {
    mockSearch.hasNextPage = true;
    mockSearch.isFetchingNextPage = true;
    await render(<SearchScreen />);

    expect(screen.getByTestId('search-more-loading')).toBeTruthy();
    expect(screen.getByText('Loading more products…')).toBeTruthy();
    expect(screen.getByTestId('card-a')).toBeTruthy();
    // And nothing else may be asked for meanwhile.
    expect(screen.queryByTestId('search-load-more')).toBeNull();
  });

  it('a next page that FAILS keeps the products, and says so beneath them', async () => {
    mockSearch.hasNextPage = true;
    mockSearch.isError = true;
    mockSearch.isFetchNextPageError = true;
    mockSearch.error = new ApiError({ message: 'The network is unavailable.', status: 0, isNetworkError: true });
    await render(<SearchScreen />);

    // The list is still the list…
    expect(screen.getByTestId('card-a')).toBeTruthy();
    expect(screen.getByTestId('card-b')).toBeTruthy();
    // …the failure is at its foot, in the server's words…
    expect(screen.getByTestId('search-more-error')).toBeTruthy();
    expect(screen.getByText('Could not load more products')).toBeTruthy();
    expect(screen.getByText('The network is unavailable.')).toBeTruthy();
    // …and it is not the whole screen's error.
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('"Try again" asks for that page — once', async () => {
    mockSearch.hasNextPage = true;
    mockSearch.isError = true;
    mockSearch.isFetchNextPageError = true;
    mockSearch.error = new ApiError({ message: 'Timed out.', status: 0, isNetworkError: true });
    await render(<SearchScreen />);

    await fireEvent.press(screen.getByTestId('search-more-retry'));
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1);
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  it('with more to come there is a button for it, which asks once', async () => {
    mockSearch.hasNextPage = true;
    await render(<SearchScreen />);

    await fireEvent.press(screen.getByTestId('search-load-more'));
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1);
  });

  it('at the end it says so, and offers nothing more', async () => {
    await render(<SearchScreen />);

    expect(screen.getByTestId('search-end')).toBeTruthy();
    expect(screen.getByText('That is all 2 products.')).toBeTruthy();
    expect(screen.queryByTestId('search-load-more')).toBeNull();
  });

  it('the FIRST page failing is the whole screen’s error — there is nothing to keep', async () => {
    mockSearch.pages = undefined;
    mockSearch.isError = true;
    mockSearch.error = new ApiError({ message: 'The server is busy.', status: 503 });
    await render(<SearchScreen />);

    expect(screen.getByText('The server is busy.')).toBeTruthy();
    expect(screen.queryByTestId('search-more-error')).toBeNull();
  });

  it('a refresh that fails keeps the results and says so above them', async () => {
    mockSearch.isError = true;
    mockSearch.error = new ApiError({ message: 'The network is unavailable.', status: 0, isNetworkError: true });
    await render(<SearchScreen />);

    expect(screen.getByTestId('search-refresh-error')).toBeTruthy();
    expect(screen.getByTestId('card-a')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('search-refresh-retry'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('paging changes nothing about what is asked for', async () => {
    mockSearch.hasNextPage = true;
    await render(<SearchScreen />);
    const before = mockSearch.asked.at(-1);

    await fireEvent.press(screen.getByTestId('search-load-more'));

    expect(mockSearch.asked.at(-1)).toEqual(before);
    expect(before).toMatchObject({ sort: 'relevance', inStockOnly: false });
  });
});

describe('empty states — the website’s words', () => {
  it('nothing published: "No products match", and nothing to clear', async () => {
    mockSearch.pages = [page([], 0)];
    await render(<SearchScreen />);

    expect(screen.getByText('No products match')).toBeTruthy();
    expect(screen.getByText('Nothing has been published to the storefront yet.')).toBeTruthy();
    expect(screen.queryByText('Clear search and filters')).toBeNull();
    // And an empty list has no foot.
    expect(screen.queryByTestId('search-end')).toBeNull();
  });
});
