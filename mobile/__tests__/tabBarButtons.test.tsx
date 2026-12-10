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

const mockTabs: {
  screens: Record<string, Options | undefined>;
  order: string[];
  screenOptions?: { tabBarStyle?: { end?: number } };
} = { screens: {}, order: [] };
let mockCanAsk = false;

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react');
  const Tabs = ({ children, screenOptions }: { children?: React.ReactNode; screenOptions?: object }) => {
    mockTabs.screenOptions = screenOptions;
    return ReactLib.createElement(ReactLib.Fragment, null, children);
  };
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
jest.mock('../src/features/assistant/useAssistant', () => ({ useCanAskAssistant: () => mockCanAsk }));

/* eslint-disable import/first */
import TabsLayout from '../app/(tabs)/_layout';
import { ASK_AI_BUTTON, TAB_BAR } from '../src/components/floatingTabBar';
/* eslint-enable import/first */

beforeEach(() => {
  mockTabs.screens = {};
  mockTabs.order = [];
  mockTabs.screenOptions = undefined;
  mockCanAsk = false;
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

  it('puts the round Ask AI button beside the bar for a shopper — and the bar ends sooner to make room', async () => {
    mockCanAsk = true;
    const view = await render(<TabsLayout />);

    expect(view.getByTestId('assistant-open')).toBeTruthy();
    expect(view.getByLabelText('Ask AI')).toBeTruthy();
    expect(mockTabs.screenOptions?.tabBarStyle?.end).toBe(TAB_BAR.side + ASK_AI_BUTTON.size + ASK_AI_BUTTON.gap);
  });

  it('for anyone else, no Ask AI button — and the bar keeps its full width', async () => {
    const view = await render(<TabsLayout />);

    expect(view.queryByTestId('assistant-open')).toBeNull();
    expect(mockTabs.screenOptions?.tabBarStyle?.end).toBe(TAB_BAR.side);
  });
});
