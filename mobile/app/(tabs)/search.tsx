import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSearch } from '../../src/features/catalog/useCatalog';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { ProductCard } from '../../src/components/ProductCard';
import {
  AppText,
  Badge,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  SEARCH  (Phase P7, P11, P20)
 * ==========================================================================
 *
 * Debounced, paginated, and it keeps sponsored placements out of the organic
 * list — the two arrive in different fields and are rendered in different
 * slots (`ListHeaderComponent` versus `data`), so nothing in this file can
 * merge them.
 */

const SORTS = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'newest', label: 'Newest' },
  { value: 'price_asc', label: 'Price ↑' },
  { value: 'price_desc', label: 'Price ↓' },
] as const;

export default function SearchScreen() {
  const params = useLocalSearchParams<{ category?: string; q?: string }>();

  const [term, setTerm] = useState(params.q ?? '');
  const [sort, setSort] = useState<string>('relevance');

  // A request per keystroke would be nine wasted round trips for "headphones",
  // and on a slow mobile connection they can land out of order.
  const debounced = useDebouncedValue(term, 350);

  /**
   * Re-seed the box when the route arrives with a NEW `q` — someone tapping a
   * category chip elsewhere, or a deep link landing on an open screen.
   *
   * Adjusted during render rather than in an effect. An effect would set state
   * after the commit, so the screen would paint once with the stale term and
   * again with the new one, and the search would fire against the stale value
   * in between. React handles a set-during-render by restarting the render
   * before anything is shown.
   */
  const [lastRouteTerm, setLastRouteTerm] = useState(params.q);
  if (params.q !== lastRouteTerm) {
    setLastRouteTerm(params.q);
    if (params.q) setTerm(params.q);
  }

  const query = useSearch(
    useMemo(
      () => ({
        q: debounced.trim() || undefined,
        category: params.category || undefined,
        sort,
      }),
      [debounced, params.category, sort],
    ),
  );

  const products = query.data?.pages.flatMap((page) => page.products) ?? [];
  // First page only. See useCatalog.ts.
  const sponsored = query.data?.pages[0]?.sponsored ?? [];
  const total = query.data?.pages[0]?.total ?? 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ padding: spacing.lg, paddingBottom: spacing.sm }}>
        <Input
          label="Search"
          value={term}
          onChangeText={setTerm}
          placeholder="Product, brand or SKU"
          autoCorrect={false}
          returnKeyType="search"
          testID="search-input"
        />

        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          {SORTS.map((option) => (
            // These read as a filter row, so they have to behave as one. They
            // were rendered as bare labels, which is a control that looks
            // interactive and does nothing.
            <Pressable
              key={option.value}
              onPress={() => setSort(option.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected: sort === option.value }}
              accessibilityLabel={`Sort by ${option.label}`}
              testID={`sort-${option.value}`}
            >
              <Badge label={option.label} tone={sort === option.value ? 'info' : 'neutral'} />
            </Pressable>
          ))}
        </Row>
      </View>

      {query.isPending ? (
        <Loading label="Searching…" />
      ) : query.isError ? (
        <ErrorState
          message={(query.error as ApiError).message}
          onRetry={
            (query.error as ApiError).isRetryable ? () => void query.refetch() : undefined
          }
        />
      ) : (
        <FlatList
          data={products}
          keyExtractor={(product) => product.id}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
          // Virtualised: only what is on screen is mounted, so a thousand
          // results cost the same as twenty.
          initialNumToRender={8}
          windowSize={7}
          removeClippedSubviews
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
          }}
          ListHeaderComponent={
            sponsored.length > 0 ? (
              <View style={{ gap: spacing.sm, marginBottom: spacing.md }}>
                <Row justify="space-between">
                  <AppText variant="caption" color={colors.muted}>
                    Sponsored
                  </AppText>
                  <Badge label="Ad" tone="sponsored" />
                </Row>
                {sponsored.map((placement) => (
                  <ProductCard
                    key={placement.placementToken}
                    product={placement.product}
                    sponsored
                  />
                ))}
                <AppText variant="caption" color={colors.muted}>
                  {total} organic {total === 1 ? 'result' : 'results'}
                </AppText>
              </View>
            ) : null
          }
          ListEmptyComponent={
            <EmptyState
              title="Nothing matched"
              description={
                debounced
                  ? `No products for “${debounced}”. Try a shorter or different word.`
                  : 'Search for a product, brand or SKU.'
              }
            />
          }
          ListFooterComponent={
            query.isFetchingNextPage ? <Loading label="Loading more…" /> : null
          }
          renderItem={({ item }) => <ProductCard product={item} />}
        />
      )}
    </View>
  );
}
