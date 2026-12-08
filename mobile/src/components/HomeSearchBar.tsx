import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { AppText, colors, radius, spacing, touchTarget } from '../ui';

/**
 * ==========================================================================
 *  THE SEARCH BAR ON HOME — the website's header search (`Navbar.jsx`)
 * ==========================================================================
 *
 * The website has "Search products, brands, SKUs" at the top of every page.
 * This is that field, at the top of Home — the first thing under the header.
 *
 * IT IS A DOOR, NOT A SECOND SEARCH. Tapping it opens the Search tab with its
 * box focused and the keyboard up. There is one search in this app: the tab's.
 * This holds no text, makes no request and keeps no state of its own — so what
 * was being searched or filtered there is still there when it opens.
 *
 * `focus` carries a fresh value each time, so a second tap is still a tap.
 * It says "open the search box" and nothing about what to show.
 *
 * It looks like the field it leads to (same border, radius and height as an
 * input) so it reads as "tap here to search", and is announced as a search.
 */
export const HOME_SEARCH_PLACEHOLDER = 'Search products, brands, SKUs';

export function HomeSearchBar() {
  const router = useRouter();

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => router.push({ pathname: '/(tabs)/search', params: { focus: String(Date.now()) } })}
        accessibilityRole="search"
        accessibilityLabel={HOME_SEARCH_PLACEHOLDER}
        accessibilityHint="Opens search"
        style={({ pressed }) => [styles.field, pressed && { borderColor: colors.primary }]}
        testID="home-search"
      >
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <SymbolView
            name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }}
            size={22}
            tintColor={colors.muted}
            fallback={<View style={{ width: 22, height: 22 }} />}
          />
        </View>
        <AppText variant="body" color={colors.muted} numberOfLines={1} style={{ flex: 1 }}>
          {HOME_SEARCH_PLACEHOLDER}
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: touchTarget,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
});

export default HomeSearchBar;
