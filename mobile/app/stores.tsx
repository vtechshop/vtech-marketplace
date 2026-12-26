import React, { useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SizedImage } from '../src/components/SizedImage';
import { useFeatureOn, usePlatformFeatures } from '../src/features/platform/usePlatformFeatures';
import {
  DIRECTORY_SORTS,
  usePublicStores,
  type DirectorySort,
  type DirectoryStore,
} from '../src/features/stores/usePublicStore';
import { Alert, AppText, Button, Chip, Input, Loading, colors, radius, spacing } from '../src/ui';

/**
 * ==========================================================================
 *  THE STORE DIRECTORY (SaaS S4b) — the website's /stores, on a phone
 * ==========================================================================
 *
 * The open stores, searchable by name. Only while the platform's `stores` AND
 * `storeDirectory` switches are both on; otherwise the API answers 404 and
 * this screen says there is nothing here. Lists only what the server lists:
 * open stores of sellers who may sell. Same endpoint as the website.
 */
export default function StoresDirectoryScreen() {
  const router = useRouter();
  const flags = usePlatformFeatures();
  const storesOn = useFeatureOn('stores');
  const directoryOn = useFeatureOn('storeDirectory');
  const on = storesOn && directoryOn;
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<DirectorySort>('newest');
  const stores = usePublicStores({ q, sort, enabled: on });
  const error = stores.error as { status?: number; message: string } | null;
  const items = stores.data?.pages.flatMap((page) => page.stores) ?? [];

  if (flags.isPending) return <Loading label="Loading…" />;

  if (!on || (stores.isError && error?.status === 404)) {
    return (
      <View style={[styles.content, styles.centered]} testID="stores-directory-off">
        <AppText variant="title" accessibilityRole="header">
          No store list yet
        </AppText>
        <AppText variant="small" color={colors.muted} style={styles.centerText}>
          The store list is not open right now.
        </AppText>
        <Button
          title="Browse all products"
          variant="secondary"
          fullWidth={false}
          onPress={() => router.replace('/search' as never)}
        />
      </View>
    );
  }

  const header = (
    <View style={{ gap: spacing.sm, marginBottom: spacing.md }} testID="stores-directory">
      <AppText variant="small" color={colors.muted}>
        Shop straight from a seller’s own store.
      </AppText>
      <Input
        label="Search stores"
        value={term}
        onChangeText={setTerm}
        returnKeyType="search"
        onSubmitEditing={() => setQ(term.trim())}
        maxLength={80}
        testID="stores-directory-search"
      />
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
        {DIRECTORY_SORTS.map(([value, label]) => (
          <Chip
            key={value}
            label={label}
            selected={sort === value}
            onPress={() => setSort(value)}
            compact
            testID={`stores-directory-sort-${value}`}
          />
        ))}
      </ScrollView>
      {stores.isError ? (
        <Alert tone="danger" title="Could not load the stores" testID="stores-directory-error">
          {error?.message}
        </Alert>
      ) : null}
    </View>
  );

  return (
    <FlatList
      data={items}
      keyExtractor={(store) => store.slug}
      contentContainerStyle={{ padding: spacing.md, gap: spacing.sm, paddingBottom: spacing.xxl }}
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (stores.hasNextPage && !stores.isFetchingNextPage && !stores.isError) void stores.fetchNextPage();
      }}
      refreshing={stores.isRefetching && !stores.isFetchingNextPage}
      onRefresh={() => void stores.refetch()}
      ListHeaderComponent={header}
      ListEmptyComponent={
        stores.isPending ? (
          <Loading label="Loading stores…" />
        ) : stores.isError ? null : (
          <AppText variant="small" color={colors.muted} style={styles.centerText} testID="stores-directory-empty">
            {q ? `No store matches “${q}”.` : 'No stores are open yet.'}
          </AppText>
        )
      }
      ListFooterComponent={stores.isFetchingNextPage ? <Loading label="Loading more stores…" /> : null}
      renderItem={({ item }) => (
        <StoreRow store={item} onPress={() => router.push(`/store/${encodeURIComponent(item.slug)}` as never)} />
      )}
      testID="stores-directory-list"
    />
  );
}

function StoreRow({ store, onPress }: { store: DirectoryStore; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={store.name}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceMuted }]}
      testID="stores-directory-item"
    >
      {store.logo ? (
        <SizedImage uri={store.logo.url} displayWidth={48} style={styles.logo} contentFit="cover" />
      ) : (
        <View style={[styles.logo, styles.initial]}>
          <AppText variant="heading" color={colors.primary}>
            {store.name.slice(0, 1).toUpperCase()}
          </AppText>
        </View>
      )}
      <View style={{ flex: 1, gap: spacing.xs }}>
        <AppText variant="bodyStrong" numberOfLines={1}>
          {store.name}
        </AppText>
        {store.description ? (
          <AppText variant="small" color={colors.muted} numberOfLines={2}>
            {store.description}
          </AppText>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.md, gap: spacing.md },
  centered: { alignItems: 'center', paddingTop: spacing.xxl },
  centerText: { textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  logo: { width: 48, height: 48, borderRadius: radius.md },
  initial: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSurface },
});
