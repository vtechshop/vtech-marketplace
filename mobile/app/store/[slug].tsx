import React, { useEffect, useState } from 'react';
import { FlatList, Linking, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ProductCard } from '../../src/components/ProductCard';
import { ProductQuickView } from '../../src/components/ProductQuickView';
import { SizedImage } from '../../src/components/SizedImage';
import type { ProductDTO } from '../../src/api/types';
import { StoreThemeProvider, useStoreLook } from '../../src/features/stores/storeTheme';
import {
  STORE_SORTS,
  usePublicStore,
  usePublicStoreProducts,
  type PublicStore,
  type StoreSort,
} from '../../src/features/stores/usePublicStore';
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
} from '../../src/ui';

/**
 * ==========================================================================
 *  A SELLER'S STORE (SaaS S4a) — the website's /store/:slug, on a phone
 * ==========================================================================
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
 * typeface, links, selected sort and corners. Product cards are the
 * marketplace's shared ones and keep its look.
 */

const LIST_PADDING = spacing.md;
const GRID_GAP = spacing.md;

export default function StoreScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const store = usePublicStore(slug);
  const error = store.error as { status?: number; message: string } | null;
  const router = useRouter();
  const current = store.data?.slug;

  // S5. An address the store gave up still finds it: move to the current one.
  useEffect(() => {
    if (current && current !== slug) router.replace(`/store/${encodeURIComponent(current)}` as never);
  }, [current, slug, router]);

  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: store.data?.name ?? 'Store' }} />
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
          <StoreFront store={store.data} />
        </StoreThemeProvider>
      ) : null}
    </View>
  );
}

function StoreNotFound() {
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

function StoreFront({ store }: { store: PublicStore }) {
  const look = useStoreLook();
  const { width } = useWindowDimensions();
  const cardWidth = Math.floor((width - LIST_PADDING * 2 - GRID_GAP) / 2);
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<StoreSort>('newest');
  const [quickView, setQuickView] = useState<ProductDTO | null>(null);
  const products = usePublicStoreProducts(store.slug, { q, sort });
  const items = products.data?.pages.flatMap((page) => page.products) ?? [];
  const total = products.data?.pages[0]?.total ?? 0;

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
      <StoreHeader store={store} />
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
        ListFooterComponent={products.isFetchingNextPage ? <Loading label="Loading more products…" /> : null}
        renderItem={({ item }) => (
          <View style={{ width: cardWidth }} testID="store-public-product">
            <ProductCard product={item} onQuickView={setQuickView} />
          </View>
        )}
        testID="store-public-products"
      />
      <ProductQuickView product={quickView} onClose={() => setQuickView(null)} />
    </>
  );
}

function StoreHeader({ store }: { store: PublicStore }) {
  const look = useStoreLook();
  const { contact, branding } = store;
  const address = contact.address
    ? [contact.address.line, contact.address.city, contact.address.state, contact.address.pincode].filter(Boolean).join(', ')
    : null;

  return (
    <View
      style={[
        { gap: spacing.md },
        look.themed ? { backgroundColor: look.brandSurface, borderRadius: look.radius.panel, padding: spacing.md } : null,
      ]}
      testID="store-public"
      accessibilityHint={look.themed ? `${look.preset} theme` : undefined}
    >
      {branding.banner ? (
        <SizedImage
          uri={branding.banner.url}
          screenFraction={1}
          style={[styles.banner, { borderRadius: look.radius.card }]}
          contentFit="cover"
          accessibilityLabel={branding.banner.alt ?? undefined}
          testID="store-public-banner"
        />
      ) : null}
      <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
        {branding.logo ? (
          <SizedImage
            uri={branding.logo.url}
            displayWidth={64}
            style={[styles.logo, { borderRadius: look.radius.control }]}
            contentFit="contain"
            testID="store-public-logo"
          />
        ) : null}
        <View style={{ flex: 1, gap: spacing.xs }}>
          <AppText variant="title" accessibilityRole="header" style={{ fontFamily: look.headingFont }} testID="store-public-name">
            {store.name}
          </AppText>
          {store.description ? (
            <AppText variant="small" color={colors.muted} testID="store-public-description">
              {store.description}
            </AppText>
          ) : null}
        </View>
      </View>
      {contact.phone || contact.email || address ? (
        <View style={{ gap: spacing.xs }} testID="store-public-contact">
          {contact.phone ? (
            <AppText
              variant="smallStrong"
              color={look.brand}
              accessibilityRole="link"
              onPress={() => void Linking.openURL(`tel:${contact.phone}`)}
              testID="store-public-phone"
            >
              {contact.phone}
            </AppText>
          ) : null}
          {contact.email ? (
            <AppText
              variant="smallStrong"
              color={look.brand}
              accessibilityRole="link"
              onPress={() => void Linking.openURL(`mailto:${contact.email}`)}
              testID="store-public-email"
            >
              {contact.email}
            </AppText>
          ) : null}
          {address ? (
            <AppText variant="small" color={colors.inkSoft}>
              {address}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md },
  banner: { width: '100%', aspectRatio: 3, borderRadius: radius.lg, backgroundColor: colors.surfaceSunken },
  logo: {
    width: 64,
    height: 64,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
});
