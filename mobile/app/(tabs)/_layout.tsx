import React from 'react';
import { Tabs } from 'expo-router';
import { Text } from 'react-native';
import { colors, typography } from '../../src/ui/theme';
import { useCartBadge } from '../../src/features/commerce/useCartBadge';

/**
 * Customer bottom tabs.
 *
 * Five is the practical ceiling for a bottom bar — beyond that the targets
 * shrink below a comfortable 48dp on a narrow phone. Vendor, B2B and affiliate
 * surfaces are reached from Profile rather than competing for a tab, because
 * most people who hold those roles are shoppers most of the time.
 */
function TabIcon({ label, focused }: { label: string; focused: boolean }) {
  return (
    <Text
      style={{
        fontSize: 18,
        opacity: focused ? 1 : 0.45,
      }}
    >
      {label}
    </Text>
  );
}

export default function TabsLayout() {
  const cartCount = useCartBadge();

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontSize: typography.caption.fontSize },
        tabBarStyle: { minHeight: 56, borderTopColor: colors.border },
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.ink,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ focused }) => <TabIcon label="\u{1F3E0}" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: 'Search',
          tabBarIcon: ({ focused }) => <TabIcon label="\u{1F50D}" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="cart"
        options={{
          title: 'Cart',
          tabBarIcon: ({ focused }) => <TabIcon label="\u{1F6D2}" focused={focused} />,
          tabBarBadge: cartCount > 0 ? cartCount : undefined,
        }}
      />
      <Tabs.Screen
        name="orders"
        options={{
          title: 'Orders',
          tabBarIcon: ({ focused }) => <TabIcon label="\u{1F4E6}" focused={focused} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Profile',
          tabBarIcon: ({ focused }) => <TabIcon label="\u{1F464}" focused={focused} />,
        }}
      />
    </Tabs>
  );
}
