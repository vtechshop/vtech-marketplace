import React from 'react';
import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

/**
 * Every screen keeps clear of the phone's own navigation bar.
 *
 * Android draws the app edge to edge, behind the back / home / recents buttons
 * or the gesture handle. A screen that left no room for them had its last row
 * and its foot button (Add to cart, on a product) underneath. The root stack
 * leaves that room at the foot of every screen it shows; the tabs alone are
 * left full height, because the tab bar already sits above the system's bar.
 */

type Options = { contentStyle?: { paddingBottom?: number; backgroundColor?: string } };

const mockStack: { screenOptions?: Options; screens: Record<string, Options | undefined> } = { screens: {} };

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react');
  const Stack = ({ screenOptions, children }: { screenOptions: Options; children?: React.ReactNode }) => {
    mockStack.screenOptions = screenOptions;
    return ReactLib.createElement(ReactLib.Fragment, null, children);
  };
  const StackScreen = ({ name, options }: { name: string; options?: Options }) => {
    mockStack.screens[name] = options;
    return null;
  };
  Stack.Screen = StackScreen;
  return {
    Stack,
    useGlobalSearchParams: () => ({}),
    usePathname: () => '/',
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
    useSegments: () => [],
  };
});

// The typefaces are not the subject here.
jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));

/* eslint-disable import/first */
import { RootStack } from '../app/_layout';
/* eslint-enable import/first */

/** A phone with a 48-point navigation bar at the foot of the screen. */
const PHONE = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 24, right: 0, bottom: 48, left: 0 },
};

describe('the root stack', () => {
  beforeEach(() => {
    mockStack.screenOptions = undefined;
    mockStack.screens = {};
  });

  it('leaves room for the navigation bar at the foot of every screen it shows', async () => {
    await render(
      <SafeAreaProvider initialMetrics={PHONE}>
        <RootStack />
      </SafeAreaProvider>,
    );

    expect(mockStack.screenOptions?.contentStyle?.paddingBottom).toBe(48);
    // Screens with a button at their foot, and the workspaces' own stacks, take the default.
    for (const name of ['product/[id]', 'checkout/index', 'checkout/payment', 'vendor', 'b2b', 'admin', 'legal']) {
      expect(mockStack.screens[name]?.contentStyle).toBeUndefined();
    }
  });

  it('leaves the tabs full height: the tab bar already sits above the system bar', async () => {
    await render(
      <SafeAreaProvider initialMetrics={PHONE}>
        <RootStack />
      </SafeAreaProvider>,
    );

    expect(mockStack.screens['(tabs)']?.contentStyle?.paddingBottom).toBe(0);
    expect(mockStack.screens['(tabs)']?.contentStyle?.backgroundColor).toBe(
      mockStack.screenOptions?.contentStyle?.backgroundColor,
    );
  });

  it('adds nothing on a phone with no navigation bar in the way', async () => {
    await render(
      <SafeAreaProvider initialMetrics={{ ...PHONE, insets: { ...PHONE.insets, bottom: 0 } }}>
        <RootStack />
      </SafeAreaProvider>,
    );

    expect(mockStack.screenOptions?.contentStyle?.paddingBottom).toBe(0);
  });
});
