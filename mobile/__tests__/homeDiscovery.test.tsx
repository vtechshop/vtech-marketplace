import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { CategoryNode } from '../src/api/types';

/**
 * ==========================================================================
 *  FINDING THINGS FROM HOME — the search bar and the category row
 * ==========================================================================
 *
 * Both are doors into the one catalogue screen. Neither searches, filters or
 * holds state of its own: the search bar asks the Search tab for its box, and
 * a category tile hands its category to whoever is listening. These pin down
 * exactly what each one asks for.
 */
const mockPush = jest.fn();

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
// A native symbol view has nothing to draw in a test; the words are what matter.
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));

// eslint-disable-next-line import/first
import { CategoryStrip } from '../src/components/CategoryStrip';
// eslint-disable-next-line import/first
import { HOME_SEARCH_PLACEHOLDER, HomeSearchBar } from '../src/components/HomeSearchBar';

beforeEach(() => mockPush.mockClear());

describe('the search bar on Home', () => {
  it('says what it is for, in the website’s words', async () => {
    await render(<HomeSearchBar />);

    expect(HOME_SEARCH_PLACEHOLDER).toBe('Search products, brands, SKUs');
    expect(screen.getByText('Search products, brands, SKUs')).toBeTruthy();
    expect(screen.getByLabelText('Search products, brands, SKUs')).toBeTruthy();
  });

  it('opens the Search tab and asks for its search box', async () => {
    await render(<HomeSearchBar />);
    await fireEvent.press(screen.getByTestId('home-search'));

    expect(mockPush).toHaveBeenCalledTimes(1);
    const destination = mockPush.mock.calls[0][0];
    expect(destination.pathname).toBe('/(tabs)/search');
    expect(typeof destination.params.focus).toBe('string');
  });

  it('carries NOTHING about what to show — the search already there is not replaced', async () => {
    await render(<HomeSearchBar />);
    await fireEvent.press(screen.getByTestId('home-search'));

    // No query, no category, no sort, no "visit": only the request for the box.
    expect(Object.keys(mockPush.mock.calls[0][0].params)).toEqual(['focus']);
  });

  it('a second tap is still a tap: each asks afresh', async () => {
    const realNow = Date.now;
    let tick = 1_800_000_000_000;
    Date.now = () => (tick += 1000);
    try {
      await render(<HomeSearchBar />);
      await fireEvent.press(screen.getByTestId('home-search'));
      await fireEvent.press(screen.getByTestId('home-search'));
    } finally {
      Date.now = realNow;
    }

    expect(mockPush).toHaveBeenCalledTimes(2);
    expect(mockPush.mock.calls[0][0].params.focus).not.toBe(mockPush.mock.calls[1][0].params.focus);
  });
});

describe('the category row', () => {
  const categories = [
    { id: 'c1', name: 'Cordless Drills', slug: 'cordless-drills', productCount: 3 },
    { id: 'c2', name: 'Hand Protection', slug: 'hand-protection', productCount: 1 },
    { id: 'c3', name: 'Uncounted', slug: 'uncounted', productCount: null },
  ] as CategoryNode[];

  it('shows each category it is given, with its name and how many products it holds', async () => {
    await render(<CategoryStrip categories={categories} onSelect={jest.fn()} />);

    expect(screen.getByText('Cordless Drills')).toBeTruthy();
    expect(screen.getByText('3 products')).toBeTruthy();
    expect(screen.getByText('Hand Protection')).toBeTruthy();
    expect(screen.getByText('1 product')).toBeTruthy();
    // No count was sent for this one: it is offered, and no count is made up.
    expect(screen.getByText('Uncounted')).toBeTruthy();
    expect(screen.queryByText('null products')).toBeNull();
    expect(screen.queryByText('0 products')).toBeNull();
  });

  it('hands the tapped category to its caller, and only that', async () => {
    const onSelect = jest.fn();
    await render(<CategoryStrip categories={categories} onSelect={onSelect} />);

    await fireEvent.press(screen.getByTestId('home-category-c2'));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(categories[1]);
    // It does not navigate or search by itself.
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps the ids the rest of the app and its device flows know', async () => {
    await render(<CategoryStrip categories={categories} onSelect={jest.fn()} />);
    expect(screen.getByTestId('home-category-strip')).toBeTruthy();
    expect(screen.getByTestId('home-category-c1')).toBeTruthy();
  });

  it('draws nothing at all when there is no category to offer', async () => {
    await render(<CategoryStrip categories={[]} onSelect={jest.fn()} />);
    expect(screen.queryByTestId('home-category-strip')).toBeNull();
  });
});
