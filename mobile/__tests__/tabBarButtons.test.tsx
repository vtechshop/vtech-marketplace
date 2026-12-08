import React from 'react';
import { render } from '@testing-library/react-native';

/**
 * ==========================================================================
 *  THE BOTTOM BAR'S BUTTONS — Home, Categories, Cart, Orders, Profile
 * ==========================================================================
 *
 * Search is not a button in the bar, as on the big shopping apps: it opens
 * from the search box at the top of Home. The Search SCREEN is still there —
 * every "View all" and the search box lead to it — only its button is gone,
 * and with no tab to leave it by, its bar has a way back.
 */

type Options = { title?: string; href?: null; headerLeft?: () => React.ReactNode; tabBarIcon?: unknown };

const mockTabs: { screens: Record<string, Options | undefined>; order: string[] } = { screens: {}, order: [] };

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react');
  const Tabs = ({ children }: { children?: React.ReactNode }) =>
    ReactLib.createElement(ReactLib.Fragment, null, children);
  const TabsScreen = ({ name, options }: { name: string; options?: Options }) => {
    mockTabs.screens[name] = options;
    mockTabs.order.push(name);
    return null;
  };
  Tabs.Screen = TabsScreen;
  return { Tabs, useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }) };
});
jest.mock('expo-symbols', () => ({ SymbolView: () => null }));
jest.mock('../src/features/commerce/useCartBadge', () => ({ useCartBadge: () => 0 }));

/* eslint-disable import/first */
import TabsLayout from '../app/(tabs)/_layout';
/* eslint-enable import/first */

beforeEach(() => {
  mockTabs.screens = {};
  mockTabs.order = [];
});

describe('the bottom bar', () => {
  it('has Home, Categories, Cart, Orders and Profile — in that order — and no Search button', async () => {
    await render(<TabsLayout />);

    const buttons = mockTabs.order.filter((name) => mockTabs.screens[name]?.href !== null);
    expect(buttons).toEqual(['index', 'categories', 'cart', 'orders', 'profile']);
    expect(buttons.map((name) => mockTabs.screens[name]?.title)).toEqual(['Home', 'Categories', 'Cart', 'Orders', 'Profile']);
  });

  it('keeps the Search screen, with no button and a way back', async () => {
    await render(<TabsLayout />);

    const search = mockTabs.screens.search;
    expect(search).toBeDefined();
    expect(search?.href).toBeNull();
    expect(search?.tabBarIcon).toBeUndefined();
    expect(typeof search?.headerLeft).toBe('function');
  });
});
