import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { CategoryNode } from '../api/types';
import { productCountLabel } from '../features/catalog/storefront';
import { AppText, colors, radius, spacing } from '../ui';

/**
 * ==========================================================================
 *  SHOP BY CATEGORY, IN ONE ROW — `pages/Home.jsx` "home-categories"
 * ==========================================================================
 *
 * The website's own phone layout for its categories: a row that scrolls
 * sideways, each tile the category's initial in a tinted square, its name and
 * how many products it holds. (On a wide screen the website lays the same
 * tiles out as a grid; on a phone it is this row.)
 *
 * It draws what it is given. WHICH categories are offered is decided by the
 * caller with the website's rule (`shoppableCategories`), and tapping one
 * hands its id to the caller — the catalogue's own category filter does the
 * rest. This component knows nothing about products.
 */
export function CategoryStrip({
  categories,
  onSelect,
  testIDPrefix = 'home-category',
}: {
  categories: CategoryNode[];
  onSelect: (category: CategoryNode) => void;
  testIDPrefix?: string;
}) {
  if (categories.length === 0) return null;

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // The row runs to the screen's edges; the first tile lines up with the page.
      style={styles.row}
      contentContainerStyle={styles.content}
      testID={`${testIDPrefix}-strip`}
    >
      {categories.map((category) => {
        const count = productCountLabel(category.productCount);
        return (
          <Pressable
            key={category.id}
            onPress={() => onSelect(category)}
            accessibilityRole="button"
            accessibilityLabel={count ? `Browse ${category.name}, ${count}` : `Browse ${category.name}`}
            style={({ pressed }) => [styles.tile, pressed && { borderColor: colors.primary }]}
            testID={`${testIDPrefix}-${category.id}`}
          >
            <View style={styles.initial} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <AppText variant="heading" color={colors.primaryPressed} style={{ fontWeight: '700' }}>
                {category.name.trim().charAt(0).toUpperCase()}
              </AppText>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="smallStrong" numberOfLines={1}>
                {category.name}
              </AppText>
              {count ? (
                <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
                  {count}
                </AppText>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { marginHorizontal: -spacing.lg },
  content: { paddingHorizontal: spacing.lg, gap: spacing.md },
  // The website's tile: `w-40`, a 40px initial square, 14px padding.
  tile: {
    width: 168,
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  initial: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.brandSurface,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default CategoryStrip;
