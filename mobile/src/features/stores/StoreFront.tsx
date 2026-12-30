import React, { useEffect, useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ProductCard } from '../../components/ProductCard';
import { ProductQuickView } from '../../components/ProductQuickView';
import type { ProductDTO } from '../../api/types';
import { StoreThemeProvider, useStoreLook } from './storeTheme';
import { StoreSections } from './StoreSections';
import { StoreHeader } from './StoreHeader';
import { StoreFooter, StoreMenu } from './StoreNav';
import {
  STORE_SORTS,
  usePublicStore,
  usePublicStoreProducts,
  type PublicStore,
  type StoreSort,
} from './usePublicStore';
import {
  Alert,
  AppText,
  Button,
  Chip,
  Input,
  Loading,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../ui';

/**
 * ==========================================================================
 *  A SELLER'S STORE (SaaS S4a) — the website's /store/:slug, on a phone
 * ==========================================================================
 *
 * Shared by the store screen (app/store/[slug].tsx) and, since S6c, the
 * store's every-product screen (app/store/[slug]/products/index.tsx, the
 * website's /store/:slug/products): `view="catalog"` leaves out the home
 * page sections and shows the compact header.
 *
 * What shoppers see of a PUBLISHED store: banner, logo, name, description,
 * the contact details the seller chose to show, and its own products. The
 * same public endpoints as the website, and no sponsored placements.
 *
 * Any store a shopper may not see answers one 404, shown as "Store not found".
 * A link to khirana.in/store/<slug> opens here (the app's links cover the
 * whole web domain).
 *
 * S6a. Drawn in the store's PUBLISHED theme when it has one (the API sends it
 * only while the store builder is switched on): the header band, heading
 * typeface, links, selected sort and corners.
 *
 * S6b. Above the products, the store's PUBLISHED home page sections (sent
 * only while the builder is on). Product cards and the quick view take the
 * store's theme too (ProductCard, ProductQuickView), and the quick view's
 * "View details" stays inside the store. A section's search link arrives
 * here as `?q=`, which fills the store's search.
 *
 * S6c. The store's header menu under its name, and its footer (its own
 * links, then the platform's policy pages) below the products.
 */

const LIST_PADDING = spacing.md;
const GRID_GAP = spacing.md;

export type StoreView = 'home' | 'catalog';

export function StoreScreenContent({ slug, view = 'home' }: { slug: string | undefined; view?: StoreView }) {
  const store = usePublicStore(slug);
  const error = store.error as { status?: number; message: string } | null;
  const router = useRouter();
  const current = store.data?.slug;
  const suffix = view === 'catalog' ? '/products' : '';

  // S5. An address the store gave up still finds it: move to the current one.
  useEffect(() => {
    if (current && current !== slug) router.replace(`/store/${encodeURIComponent(current)}${suffix}` as never);
  }, [current, slug, suffix, router]);

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: store.data?.name ? (view === 'catalog' ? `All products · ${store.data.name}` : store.data.name) : 'Store' }} />
      {store.isPending ? (
        <View style={styles.content} accessibilityLabel="Loading the store">
          <Skeleton height={120} rounded={radius.lg} />
          <Skeleton height={28} rounded={radius.md} />
          <Skeleton height={240} rounded={radius.lg} />
        </View>
      ) : store.isError && error?.status === 404 ? (
        <StoreNotFound />
      ) : store.isError ? (
        <ScrollView contentContainerStyle={styles.content}>
          <Alert tone="danger" title="Could not load this store" testID="store-public-error">
            <AppText variant="small">{error?.message}</AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button title="Try again" variant="secondary" fullWidth={false} onPress={() => void store.refetch()} />
            </View>
          </Alert>
        </ScrollView>
      ) : store.data ? (
        <StoreThemeProvider theme={store.data.theme}>
          <StoreFront store={store.data} view={view} />
        </StoreThemeProvider>
      ) : null}
    </View>
  );
}

export function StoreNotFound() {
  const router = useRouter();
  return (
    <View style={[styles.content, { alignItems: 'center', paddingTop: spacing.xxl }]} testID="store-not-found">
      <AppText variant="title" accessibilityRole="header">
        Store not found
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }}>
        This store does not exist, or is not open right now.
      </AppText>
      <Button
        title="Browse all products"
        variant="secondary"
        fullWidth={false}
        onPress={() => router.replace('/search' as never)}
        testID="store-not-found-browse"
      />
    </View>
  );
}

function StoreFront({ store, view }: { store: PublicStore; view: StoreView }) {
  const look = useStoreLook();
  const { width } = useWindowDimensions();
  const cardWidth = Math.floor((width - LIST_PADDING * 2 - GRID_GAP) / 2);
  const params = useLocalSearchParams<{ q?: string }>();
  const initialQ = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : '';
  const [term, setTerm] = useState(initialQ);
  const [q, setQ] = useState(initialQ);
  const [sort, setSort] = useState<StoreSort>('newest');
  const [quickView, setQuickView] = useState<{ product: ProductDTO; ref: string } | null>(null);
  const openQuickView = (product: ProductDTO, handle?: string) => setQuickView({ product, ref: handle ?? product.id });
  const products = usePublicStoreProducts(store.slug, { q, sort });
  const items = products.data?.pages.flatMap((page) => page.products) ?? [];
  const total = products.data?.pages[0]?.total ?? 0;

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
      <StoreHeader store={store} compact={view === 'catalog'} />
      <StoreMenu navigation={store.navigation} />
      {view === 'home' ? (
        <StoreSections sections={store.sections} slug={store.slug} onQuickView={openQuickView} width={width - LIST_PADDING * 2} />
      ) : (
        <AppText variant="heading" accessibilityRole="header" style={{ fontFamily: look.headingFont }} testID="store-catalog-title">
          All products
        </AppText>
      )}
      <View style={{ gap: spacing.sm }}>
        <Input
          label={`Search ${store.name}`}
          value={term}
          onChangeText={setTerm}
          returnKeyType="search"
          onSubmitEditing={() => setQ(term.trim())}
          maxLength={120}
          testID="store-public-search"
        />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          {STORE_SORTS.map(([value, label]) => (
            <Chip
              key={value}
              label={label}
              selected={sort === value}
              onPress={() => setSort(value)}
              compact
              tint={look.themed ? look.brand : undefined}
              testID={`store-public-sort-${value}`}
            />
          ))}
        </ScrollView>
        {products.data ? (
          <AppText variant="caption" color={colors.muted} testID="store-public-count">
            {total} {total === 1 ? 'product' : 'products'}
          </AppText>
        ) : null}
      </View>
      {products.isError ? (
        <Alert tone="danger" title="Could not load the products" testID="store-public-products-error">
          {(products.error as { message: string }).message}
        </Alert>
      ) : null}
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
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (products.hasNextPage && !products.isFetchingNextPage && !products.isError) void products.fetchNextPage();
        }}
        refreshing={products.isRefetching && !products.isFetchingNextPage}
        onRefresh={() => void products.refetch()}
        ListHeaderComponent={header}
        ListEmptyComponent={
          products.isPending ? (
            <Loading label="Loading products…" />
          ) : products.isError ? null : (
            <AppText variant="small" color={colors.muted} style={{ textAlign: 'center' }} testID="store-public-empty">
              {q ? `Nothing in this store matches “${q}”.` : 'This store has no products on sale right now.'}
            </AppText>
          )
        }
        ListFooterComponent={
          <>
            {products.isFetchingNextPage ? <Loading label="Loading more products…" /> : null}
            <StoreFooter navigation={store.navigation} storeName={store.name} />
          </>
        }
        renderItem={({ item }) => (
          <View style={{ width: cardWidth }} testID="store-public-product">
            <ProductCard product={item} onQuickView={openQuickView} />
          </View>
        )}
        testID="store-public-products"
      />
      <ProductQuickView
        product={quickView?.product ?? null}
        onClose={() => setQuickView(null)}
        detailsHref={
          quickView ? `/store/${encodeURIComponent(store.slug)}/products/${encodeURIComponent(quickView.ref)}` : undefined
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md },
});
