import React, { useEffect, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ProductCard } from '../../../../src/components/ProductCard';
import { ProductQuickView } from '../../../../src/components/ProductQuickView';
import type { ProductDTO } from '../../../../src/api/types';
import { StoreThemeProvider, useStoreLook } from '../../../../src/features/stores/storeTheme';
import { StoreHeader } from '../../../../src/features/stores/StoreHeader';
import { StoreFooter, StoreMenu } from '../../../../src/features/stores/StoreNav';
import { StoreNotFound } from '../../../../src/features/stores/StoreFront';
import {
  COLLECTION_SORTS,
  usePublicStoreCollection,
  type CollectionSort,
} from '../../../../src/features/stores/usePublicStore';
import { Alert, AppText, Button, Chip, Loading, Skeleton, colors, radius, spacing } from '../../../../src/ui';

/**
 * ==========================================================================
 *  A STORE'S COLLECTION (SaaS S6c) — the website's /store/:slug/collections/:ref
 * ==========================================================================
 *
 * `ref` is the collection's handle (or its id). The server finds it only among
 * this store's VISIBLE collections and lists its products by the shoppers'
 * rules: hand-picked in the seller's order (or a chosen sort), a category
 * collection newest first. Hidden or unknown: one "not found". A
 * khirana.in/store/<slug>/collections/<handle> link lands here (same path).
 *
 * In the store's theme, with its menus; product cards and the quick view take
 * the theme (ProductCard, ProductQuickView), and "View details" stays inside
 * the store.
 */

const LIST_PADDING = spacing.md;
const GRID_GAP = spacing.md;

export default function StoreCollectionScreen() {
  const { slug, ref } = useLocalSearchParams<{ slug: string; ref: string }>();
  const router = useRouter();
  const [sort, setSort] = useState<CollectionSort | null>(null);
  const found = usePublicStoreCollection(slug, ref, sort);
  const error = found.error as { status?: number; code?: string; message: string } | null;
  const first = found.data?.pages[0];
  const store = first?.store ?? null;
  const collection = first?.collection ?? null;

  // The readable address: the store's current one (S5) and the collection's handle.
  const current = store?.slug;
  const currentRef = collection?.ref;
  useEffect(() => {
    if (!current || !currentRef) return;
    if (current !== slug || currentRef !== ref) {
      router.replace(`/store/${encodeURIComponent(current)}/collections/${encodeURIComponent(currentRef)}` as never);
    }
  }, [current, currentRef, slug, ref, router]);

  const title = collection && store ? `${collection.title} · ${store.name}` : 'Collection';
  if (found.isPending) {
    return (
      <View style={styles.content} accessibilityLabel="Loading the collection">
        <Stack.Screen options={{ title }} />
        <Skeleton height={28} rounded={radius.md} />
        <Skeleton height={240} rounded={radius.lg} />
      </View>
    );
  }
  if (found.isError && error?.code === 'STORE_NOT_FOUND') return <StoreNotFound />;
  if (found.isError && error?.status === 404) {
    return (
      <View style={[styles.content, styles.centered]} testID="store-collection-not-found">
        <Stack.Screen options={{ title: 'Collection not found' }} />
        <AppText variant="title" accessibilityRole="header">
          Collection not found
        </AppText>
        <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }}>
          This collection is not available, or the link is wrong.
        </AppText>
        <Button
          title="Back to the store"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.replace(`/store/${encodeURIComponent(slug ?? '')}` as never)}
          testID="store-collection-back"
        />
      </View>
    );
  }
  if (found.isError || !store || !collection) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Alert tone="danger" title="Could not load this collection" testID="store-collection-error">
          <AppText variant="small">{error?.message}</AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void found.refetch()} />
          </View>
        </Alert>
      </ScrollView>
    );
  }

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title }} />
      <StoreThemeProvider theme={store.theme}>
        <CollectionBody found={found} sort={sort} onSort={setSort} />
      </StoreThemeProvider>
    </View>
  );
}

function CollectionBody({
  found,
  sort,
  onSort,
}: {
  found: ReturnType<typeof usePublicStoreCollection>;
  sort: CollectionSort | null;
  onSort: (sort: CollectionSort) => void;
}) {
  const look = useStoreLook();
  const { width } = useWindowDimensions();
  const cardWidth = Math.floor((width - LIST_PADDING * 2 - GRID_GAP) / 2);
  const pages = found.data?.pages ?? [];
  const first = pages[0];
  const store = first!.store!;
  const collection = first!.collection!;
  const items = pages.flatMap((page) => page.products);
  const handles = Object.assign({}, ...pages.map((page) => page.handles)) as Record<string, string>;
  const shownSort = sort ?? first?.sort ?? (collection.kind === 'CATEGORY' ? 'newest' : 'featured');
  const sorts = collection.kind === 'CATEGORY' ? COLLECTION_SORTS.filter(([value]) => value !== 'featured') : COLLECTION_SORTS;
  const [quickView, setQuickView] = useState<ProductDTO | null>(null);
  const router = useRouter();
  const productPath = (product: ProductDTO) =>
    `/store/${encodeURIComponent(store.slug)}/products/${encodeURIComponent(handles[product.id] ?? product.id)}`;

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
      <StoreHeader store={store} compact />
      <StoreMenu navigation={store.navigation} />
      <View style={{ gap: spacing.xs }} testID="store-collection">
        <AppText variant="title" accessibilityRole="header" style={{ fontFamily: look.headingFont }} testID="store-collection-title">
          {collection.title}
        </AppText>
        {collection.description ? (
          <AppText variant="small" color={colors.muted} testID="store-collection-description">
            {collection.description}
          </AppText>
        ) : null}
        <AppText variant="caption" color={colors.muted} testID="store-collection-count">
          {first?.total ?? 0} {first?.total === 1 ? 'product' : 'products'}
        </AppText>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
        {sorts.map(([value, label]) => (
          <Chip
            key={value}
            label={label}
            selected={shownSort === value}
            onPress={() => onSort(value)}
            compact
            tint={look.themed ? look.brand : undefined}
            testID={`store-collection-sort-${value}`}
          />
        ))}
      </ScrollView>
    </View>
  );

  return (
    <>
      <FlatList
        data={items}
        keyExtractor={(product) => product.id}
        numColumns={2}
        columnWrapperStyle={{ gap: GRID_GAP }}
        contentContainerStyle={{ padding: LIST_PADDING, gap: GRID_GAP, paddingBottom: spacing.xxl }}
        initialNumToRender={8}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (found.hasNextPage && !found.isFetchingNextPage && !found.isError) void found.fetchNextPage();
        }}
        refreshing={found.isRefetching && !found.isFetchingNextPage}
        onRefresh={() => void found.refetch()}
        ListHeaderComponent={header}
        ListEmptyComponent={
          <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }} testID="store-collection-empty">
            Nothing in this collection is on sale right now.
          </AppText>
        }
        ListFooterComponent={
          <>
            {found.isFetchingNextPage ? <Loading label="Loading more products…" /> : null}
            <StoreFooter navigation={store.navigation} storeName={store.name} />
          </>
        }
        renderItem={({ item }) => (
          <View style={{ width: cardWidth }} testID="store-collection-product">
            <ProductCard product={item} onPress={() => router.push(productPath(item) as never)} onQuickView={setQuickView} />
          </View>
        )}
        testID="store-collection-products"
      />
      <ProductQuickView
        product={quickView}
        onClose={() => setQuickView(null)}
        detailsHref={quickView ? productPath(quickView) : undefined}
      />
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md },
  centered: { alignItems: 'center', paddingTop: spacing.xxl },
});
