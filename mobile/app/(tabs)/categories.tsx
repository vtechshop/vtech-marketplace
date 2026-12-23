import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SizedImage } from '../../src/components/SizedImage';
import { useRouter } from 'expo-router';
import { ProductCard } from '../../src/components/ProductCard';
import { useTabBarClearance } from '../../src/components/floatingTabBar';
import { useBrowseCategories, useSearch, type BrowseCategory } from '../../src/features/catalog/useCatalog';
import { AppText, EmptyState, ErrorState, Skeleton, colors, fonts, radius, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  ALL CATEGORIES — `client/src/pages/Categories.jsx`
 * ==========================================================================
 *
 * The top-level categories down the left, each with its picture; the chosen
 * one on the right: its picture and count, "View all", then the categories
 * inside it as picture tiles — or, where it has none, its products.
 *
 * Everything comes from `GET /catalog/categories/browse`, as on the website:
 * only categories with something to buy, counted with everything beneath them,
 * and each picture is the category's own or a real photo from its shelf. A
 * category with neither shows its initial, never a stock picture. (Against a
 * server without that endpoint, `useBrowseCategories` falls back to the
 * top-level list: the same counts, initials for pictures.)
 */

const RAIL_WIDTH = 92;
const PANEL_PADDING = spacing.md;
const TILE_GAP = spacing.md;
const TILES_PER_ROW = 3;

const countLabel = (count: number) => `${count} ${count === 1 ? 'product' : 'products'}`;

function Picture({ category, size, rounded }: { category: BrowseCategory; size: number; rounded: number }) {
  return (
    <View style={[styles.picture, { width: size, height: size, borderRadius: rounded }]}>
      {category.picture?.url ? (
        <SizedImage
          uri={category.picture.url}
          displayWidth={size}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          accessibilityIgnoresInvertColors
        />
      ) : (
        <AppText style={{ fontFamily: fonts.sansBold, fontSize: Math.round(size * 0.38), color: colors.primary }}>
          {category.name.trim().charAt(0).toUpperCase()}
        </AppText>
      )}
    </View>
  );
}

function Rail({
  categories,
  selectedId,
  onSelect,
  bottom,
}: {
  categories: BrowseCategory[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  bottom: number;
}) {
  return (
    <ScrollView
      style={styles.rail}
      contentContainerStyle={{ paddingVertical: spacing.sm, paddingBottom: bottom }}
      accessibilityLabel="Categories"
      testID="category-rail"
    >
      {categories.map((category) => {
        const selected = category.id === selectedId;
        return (
          <Pressable
            key={category.id}
            onPress={() => onSelect(category.id)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={category.name}
            style={[styles.railItem, selected && styles.railItemSelected]}
            testID={`category-rail-${category.slug}`}
          >
            <Picture category={category} size={48} rounded={radius.md} />
            <AppText
              variant="caption"
              numberOfLines={2}
              color={selected ? colors.primaryPressed : colors.inkSoft}
              style={[{ textAlign: 'center' }, selected && { fontFamily: fonts.sansBold }]}
            >
              {category.name}
            </AppText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A category with nothing inside it: its own products, the first page of them. */
function CategoryProducts({ category, width }: { category: BrowseCategory; width: number }) {
  const router = useRouter();
  const search = useSearch({ category: category.id, limit: 12, sort: 'relevance' });
  const cardWidth = Math.floor((width - PANEL_PADDING * 2 - TILE_GAP) / 2);

  if (search.isPending) {
    return (
      <View style={styles.grid}>
        {[0, 1, 2, 3].map((key) => (
          <Skeleton key={key} width={cardWidth} height={cardWidth + 80} rounded={radius.lg} />
        ))}
      </View>
    );
  }
  if (search.isError) {
    return <ErrorState message={`Could not load the products in ${category.name}.`} onRetry={() => void search.refetch()} />;
  }
  const products = search.data?.pages[0]?.products ?? [];
  return (
    <View style={styles.grid} testID="category-products">
      {products.map((product) => (
        <View key={product.id} style={{ width: cardWidth }}>
          <ProductCard product={product} onPress={() => router.push(`/product/${product.id}`)} />
        </View>
      ))}
    </View>
  );
}

function Selected({ category, width }: { category: BrowseCategory; width: number }) {
  const router = useRouter();
  const tileSize = Math.floor((width - PANEL_PADDING * 2 - TILE_GAP * (TILES_PER_ROW - 1)) / TILES_PER_ROW);

  const openCatalogue = (target: BrowseCategory) =>
    router.push({
      pathname: '/(tabs)/search',
      params: { category: target.id, categoryName: target.name, visit: String(Date.now()) },
    });

  return (
    <View style={{ gap: spacing.lg }} testID="category-selected">
      <View style={styles.header}>
        <Picture category={category} size={64} rounded={radius.lg} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <AppText variant="heading" accessibilityRole="header" numberOfLines={2}>
            {category.name}
          </AppText>
          <AppText variant="caption" color={colors.muted}>
            {countLabel(category.productCount)}
          </AppText>
        </View>
        <Pressable
          onPress={() => openCatalogue(category)}
          accessibilityRole="link"
          accessibilityLabel={`View all in ${category.name}`}
          style={({ pressed }) => [styles.viewAll, pressed && { backgroundColor: colors.primaryPressed }]}
          testID="category-view-all"
        >
          <AppText variant="smallStrong" color={colors.onPrimary}>
            View all
          </AppText>
        </Pressable>
      </View>

      {category.children.length > 0 ? (
        <View style={{ gap: spacing.md }}>
          <AppText variant="bodyStrong">Shop by category</AppText>
          <View style={styles.tiles}>
            {category.children.map((child) => (
              <Pressable
                key={child.id}
                onPress={() => openCatalogue(child)}
                accessibilityRole="link"
                accessibilityLabel={`${child.name}, ${countLabel(child.productCount)}`}
                style={({ pressed }) => [{ width: tileSize, alignItems: 'center', gap: spacing.xs }, pressed && { opacity: 0.7 }]}
                testID={`category-tile-${child.slug}`}
              >
                <Picture category={child} size={tileSize} rounded={radius.lg} />
                <AppText variant="caption" numberOfLines={2} style={{ textAlign: 'center', fontFamily: fonts.sansMedium }}>
                  {child.name}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {countLabel(child.productCount)}
                </AppText>
              </Pressable>
            ))}
          </View>
        </View>
      ) : (
        <View style={{ gap: spacing.md }}>
          <AppText variant="bodyStrong">{`Products in ${category.name}`}</AppText>
          <CategoryProducts category={category} width={width} />
        </View>
      )}
    </View>
  );
}

export default function CategoriesScreen() {
  const { width } = useWindowDimensions();
  const tabBarClearance = useTabBarClearance();
  const browse = useBrowseCategories();
  const [chosen, setChosen] = useState<string | null>(null);

  const list = browse.data ?? [];
  const selected = list.find((category) => category.id === chosen) ?? list[0] ?? null;
  const panelWidth = width - RAIL_WIDTH;

  if (browse.isPending) {
    return (
      <View style={[styles.page, { flexDirection: 'row' }]} testID="categories-loading">
        <View style={[styles.rail, { padding: spacing.sm, gap: spacing.sm }]}>
          {[0, 1, 2, 3, 4].map((key) => (
            <Skeleton key={key} height={76} rounded={radius.md} />
          ))}
        </View>
        <View style={{ flex: 1, padding: PANEL_PADDING, gap: spacing.md }}>
          <Skeleton height={88} rounded={radius.lg} />
          <Skeleton height={220} rounded={radius.lg} />
        </View>
      </View>
    );
  }

  if (browse.isError) {
    return (
      <View style={styles.page}>
        <ErrorState title="Could not load the categories" error={browse.error} onRetry={() => void browse.refetch()} />
      </View>
    );
  }

  if (list.length === 0) {
    return (
      <View style={styles.page} testID="categories-empty">
        <EmptyState title="No categories yet" description="Categories appear here once products in them are published." />
      </View>
    );
  }

  return (
    <View style={[styles.page, { flexDirection: 'row' }]} testID="categories">
      <Rail categories={list} selectedId={selected?.id} onSelect={setChosen} bottom={tabBarClearance} />
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: PANEL_PADDING, paddingBottom: tabBarClearance + spacing.lg }}
        refreshControl={<RefreshControl refreshing={browse.isRefetching} onRefresh={() => void browse.refetch()} />}
      >
        {selected ? <Selected key={selected.id} category={selected} width={panelWidth} /> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  rail: {
    width: RAIL_WIDTH,
    flexGrow: 0,
    backgroundColor: colors.surface,
    borderRightWidth: 1,
    borderRightColor: colors.border,
  },
  railItem: {
    alignItems: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xs,
    borderLeftWidth: 4,
    borderLeftColor: 'transparent',
  },
  railItemSelected: { borderLeftColor: colors.primary, backgroundColor: colors.brandSurface },
  picture: {
    overflow: 'hidden',
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  viewAll: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', columnGap: TILE_GAP, rowGap: spacing.lg },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: TILE_GAP, rowGap: TILE_GAP },
});
