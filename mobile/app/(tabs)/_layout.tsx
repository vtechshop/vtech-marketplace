import React from 'react';
import { Tabs } from 'expo-router';
import { View, type ColorValue } from 'react-native';
import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import { colors, fonts, typography } from '../../src/ui/theme';
import { useCartBadge } from '../../src/features/commerce/useCartBadge';
import { BrandLockup, HeaderActions, WorkspaceBack, headerColors } from '../../src/components/AppHeader';
import { floatingTabBarStyle, useBottomInset } from '../../src/components/floatingTabBar';
import { AskAiButton } from '../../src/features/assistant/AskAiButton';
import { useCanAskAssistant } from '../../src/features/assistant/useAssistant';

/**
 * Customer bottom tabs: Home, Categories, Cart, Orders and Profile. Search is
 * not one of them — it opens from the search box at the top of Home.
 *
 * Five is the practical ceiling for a bottom bar — beyond that the targets
 * shrink below a comfortable 48dp on a narrow phone. Vendor, B2B and affiliate
 * surfaces are reached from Profile rather than competing for a tab, because
 * most people who hold those roles are shoppers most of the time.
 *
 * The bar FLOATS: a rounded bar above the foot of the screen, clear of the
 * phone's navigation bar, with the page scrolling underneath — see
 * `components/floatingTabBar.ts`, which also gives each tab screen the room it
 * leaves for it.
 *
 * For a signed-in shopper, the round Ask AI button sits BESIDE the bar at its
 * right, on every tab, and the bar is that much shorter.
 */
const TAB_ICON_SIZE = 24;

/**
 * A tab's icon.
 *
 * A real symbol — SF Symbols on iOS, Material Symbols on Android — through
 * `expo-symbols`, which Expo Router already brings with it. These used to be
 * emoji written as `label="\u{1F3E0}"`: a quoted JSX attribute is taken
 * literally, so the bar showed the escape itself, cut off at `\u{`.
 *
 * Coloured by the tab bar's own tint, so the active and inactive states are the
 * ones the bar already defines rather than a second opinion about opacity.
 */
type SymbolName = Extract<SymbolViewProps['name'], object>;

function TabIcon({ name, color }: { name: SymbolName; color: ColorValue }) {
  return (
    <SymbolView
      name={name}
      size={TAB_ICON_SIZE}
      tintColor={color}
      // Holds the space where a platform has no symbol, so the labels do not jump.
      fallback={<View style={{ width: TAB_ICON_SIZE, height: TAB_ICON_SIZE }} />}
    />
  );
}

const ICONS = {
  home: { ios: 'house', android: 'home', web: 'home' },
  categories: { ios: 'square.grid.2x2', android: 'grid_view', web: 'grid_view' },
  cart: { ios: 'cart', android: 'shopping_cart', web: 'shopping_cart' },
  orders: { ios: 'shippingbox', android: 'package_2', web: 'package_2' },
  profile: { ios: 'person', android: 'person', web: 'person' },
} as const satisfies Record<string, SymbolName>;

export default function TabsLayout() {
  const cartCount = useCartBadge();
  const bottomInset = useBottomInset();
  const canAsk = useCanAskAssistant();

  return (
    <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.muted,
          tabBarLabelStyle: { fontSize: typography.caption.fontSize, fontFamily: fonts.sansMedium },
          tabBarStyle: floatingTabBarStyle(bottomInset, { besideAskAi: canAsk }),
          // Each tab's press feedback stays inside the rounded bar.
          tabBarItemStyle: { borderRadius: 28, marginVertical: 6 },
          ...headerColors,
          headerTitleAlign: 'left',
          // Saved items and notifications, from every tab — as in the website's header.
          headerRight: () => <HeaderActions />,
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Home',
            // The marketplace's name, where the website has it.
            headerTitle: () => <BrandLockup />,
            tabBarIcon: ({ color }) => <TabIcon name={ICONS.home} color={color} />,
          }}
        />
        {/*
          Search is a screen, not a button in the bar: it is reached from the
          search box at the top of Home (and every "View all"), as on the big
          shopping apps. `href: null` keeps the screen and drops its button; with
          no tab to leave it by, its bar carries a way back.
        */}
        <Tabs.Screen
          name="search"
          options={{
            title: 'Search',
            href: null,
            headerLeft: () => <WorkspaceBack />,
          }}
        />
        <Tabs.Screen
          name="categories"
          options={{
            title: 'Categories',
            headerTitle: 'All Categories',
            tabBarIcon: ({ color }) => <TabIcon name={ICONS.categories} color={color} />,
          }}
        />
        <Tabs.Screen
          name="cart"
          options={{
            title: 'Cart',
            tabBarIcon: ({ color }) => <TabIcon name={ICONS.cart} color={color} />,
            tabBarBadge: cartCount > 0 ? cartCount : undefined,
          }}
        />
        <Tabs.Screen
          name="orders"
          options={{
            title: 'Orders',
            tabBarIcon: ({ color }) => <TabIcon name={ICONS.orders} color={color} />,
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Profile',
            tabBarIcon: ({ color }) => <TabIcon name={ICONS.profile} color={color} />,
          }}
        />
      </Tabs>
      <AskAiButton />
    </View>
  );
}
