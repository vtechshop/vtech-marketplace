import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  useFacets,
  useReportAdEvent,
  useSearch,
  useSponsoredImpressions,
} from '../../src/features/catalog/useCatalog';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { formatMoney } from '../../src/lib/money';
import { ProductCard } from '../../src/components/ProductCard';
import {
  AppText,
  Badge,
  Button,
  Checkbox,
  Chip,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  Select,
  Sheet,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  THE CATALOGUE — search, sort and filter
 * ==========================================================================
 *
 * The phone's version of the website's product list (`pages/ProductList.jsx`):
 * the same search, the same six orders, the same five filters, against the same
 * routes — `/catalog/search` for the results and `/catalog/search/facets` for
 * what they can be narrowed by.
 *
 * EVERY FILTER IS THE SERVER'S. Choosing a brand does not hide cards in the
 * app; it asks the server for that brand. The list of brands and categories
 * offered, and the number beside each, come from the facets for the CURRENT
 * search, so an option that would find nothing is not offered.
 *
 * PRICES ARE TYPED IN RUPEES AND SENT IN PAISE. Money is an integer number of
 * paise everywhere in this system; the box takes rupees because that is what a
 * person thinks in, and the conversion is whole-number arithmetic.
 *
 * WHAT IS ADAPTED FOR A PHONE: the website's filter drawer is a sheet, its sort
 * menu is a sheet of choices, and its pages are a list that loads more as it is
 * scrolled. Nothing is left out.
 *
 * Arriving from Home with a category, a brand or an order already chosen
 * ("View all" on Today's deals) opens with that applied — and shown as a chip
 * that can be taken off again.
 */

/** `search.validation.js` `SEARCH_SORTS` — all six, in the website's order. */
const SORTS = [
  { value: 'relevance', label: 'Relevance' },
  { value: 'newest', label: 'Newest first' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
  { value: 'discount', label: 'Biggest discount' },
  { value: 'name_asc', label: 'Name: A to Z' },
];

interface Filters {
  category: string;
  categoryName: string;
  brand: string;
  inStockOnly: boolean;
  /** Rupees, as typed. */
  minPrice: string;
  maxPrice: string;
}

const NO_FILTERS: Filters = {
  category: '',
  categoryName: '',
  brand: '',
  inStockOnly: false,
  minPrice: '',
  maxPrice: '',
};

/** Rupees as typed -> whole paise, or undefined when the box is empty or not a number. */
function toPaise(rupees: string): number | undefined {
  const cleaned = rupees.replace(/[^0-9.]/g, '');
  if (!cleaned) return undefined;
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value * 100);
}

const GRID_GAP = spacing.md;

export default function SearchScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const cardWidth = Math.floor((width - spacing.lg * 2 - GRID_GAP) / 2);

  const params = useLocalSearchParams<{
    category?: string;
    categoryName?: string;
    brand?: string;
    sort?: string;
    q?: string;
    /** Set by a link that means "show exactly this", so the same link pressed twice is still new. */
    visit?: string;
  }>();

  const [term, setTerm] = useState(params.q ?? '');
  const [sort, setSort] = useState<string>(params.sort ?? 'relevance');
  const [filters, setFilters] = useState<Filters>({
    ...NO_FILTERS,
    category: params.category ?? '',
    categoryName: params.categoryName ?? '',
    brand: params.brand ?? '',
  });
  // What the sheet is editing; applied only when "Show results" is pressed.
  const [draft, setDraft] = useState<Filters>(filters);
  const [sheetOpen, setSheetOpen] = useState(false);

  // A request per keystroke would be nine wasted round trips for "headphones",
  // and on a slow mobile connection they can land out of order.
  const debounced = useDebouncedValue(term, 350);

  /**
   * Re-seed from the route when it arrives with something NEW — a category
   * tile, a brand, "View all" — while this tab is already open.
   *
   * Adjusted during render rather than in an effect. An effect would set state
   * after the commit, so the screen would paint once with the stale values and
   * again with the new ones, and the search would fire against the stale ones
   * in between. React handles a set-during-render by restarting the render
   * before anything is shown.
   */
  // `visit` is part of it: "Browse all products" carries no filter at all, so
  // without it the second press looked identical to the first and a search the
  // shopper had typed since was left standing under a button that said "all".
  const routeKey = [params.q, params.category, params.brand, params.sort, params.visit].join('|');
  const [lastRouteKey, setLastRouteKey] = useState(routeKey);
  if (routeKey !== lastRouteKey) {
    setLastRouteKey(routeKey);
    setTerm(params.q ?? '');
    setSort(params.sort ?? 'relevance');
    setFilters({
      ...NO_FILTERS,
      category: params.category ?? '',
      categoryName: params.categoryName ?? '',
      brand: params.brand ?? '',
    });
  }

  const q = debounced.trim() || undefined;
  const minPrice = toPaise(filters.minPrice);
  const maxPrice = toPaise(filters.maxPrice);
  // The server refuses a minimum above the maximum; it is said here instead of sent.
  const priceRangeInvalid = minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice;

  const query = useSearch(
    useMemo(
      () => ({
        q,
        category: filters.category || undefined,
        brand: filters.brand || undefined,
        inStockOnly: filters.inStockOnly,
        minPrice: priceRangeInvalid ? undefined : minPrice,
        maxPrice: priceRangeInvalid ? undefined : maxPrice,
        sort,
      }),
      [q, filters.category, filters.brand, filters.inStockOnly, minPrice, maxPrice, priceRangeInvalid, sort],
    ),
  );

  // What these results can be narrowed by. Asked for the search and the category
  // only, so choosing a brand does not remove the other brands from the list.
  const facets = useFacets({ q, category: filters.category || undefined, inStockOnly: filters.inStockOnly });

  const products = query.data?.pages.flatMap((page) => page.products) ?? [];
  // First page only. See useCatalog.ts.
  const sponsored = query.data?.pages[0]?.sponsored;
  const suggestions = query.data?.pages[0]?.suggestions ?? null;
  const total = query.data?.pages[0]?.total ?? 0;

  // Each ad shown is reported once; a tap on one is reported as a click.
  useSponsoredImpressions(sponsored);
  const { mutate: reportAdEvent } = useReportAdEvent();

  /* ----------------------------------------------------------- what is applied */

  const categoryLabel =
    filters.categoryName ||
    facets.data?.categories.find((category) => category.id === filters.category)?.name ||
    'Category';

  const applied: { key: string; label: string; clear: Partial<Filters> }[] = [];
  if (filters.category) {
    applied.push({ key: 'category', label: categoryLabel, clear: { category: '', categoryName: '' } });
  }
  if (filters.brand) applied.push({ key: 'brand', label: filters.brand, clear: { brand: '' } });
  if (filters.inStockOnly) {
    applied.push({ key: 'stock', label: 'In stock only', clear: { inStockOnly: false } });
  }
  if (!priceRangeInvalid && minPrice !== undefined && maxPrice !== undefined) {
    applied.push({
      key: 'price',
      label: `${formatMoney(minPrice)} – ${formatMoney(maxPrice)}`,
      clear: { minPrice: '', maxPrice: '' },
    });
  } else if (!priceRangeInvalid && minPrice !== undefined) {
    applied.push({ key: 'min', label: `Over ${formatMoney(minPrice)}`, clear: { minPrice: '' } });
  } else if (!priceRangeInvalid && maxPrice !== undefined) {
    applied.push({ key: 'max', label: `Under ${formatMoney(maxPrice)}`, clear: { maxPrice: '' } });
  }

  const clearAll = () => {
    setFilters(NO_FILTERS);
    setDraft(NO_FILTERS);
    setTerm('');
  };

  const openSheet = () => {
    setDraft(filters);
    setSheetOpen(true);
  };

  const draftMin = toPaise(draft.minPrice);
  const draftMax = toPaise(draft.maxPrice);
  const draftInvalid = draftMin !== undefined && draftMax !== undefined && draftMin > draftMax;

  const range = facets.data?.priceRange;

  /* ------------------------------------------------------------------ the list */

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.md }}>
      {sponsored && sponsored.length > 0 ? (
        <View style={styles.sponsored}>
          <Row justify="space-between">
            <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
              Sponsored
            </AppText>
            <Badge label="Ad" tone="sponsored" />
          </Row>
          <AppText variant="caption" color={colors.muted}>
            Paid placement by the seller. It does not affect the ranking below.
          </AppText>
          <View style={styles.grid}>
            {sponsored.map((placement) => (
              <View key={placement.placement.placementId} style={{ width: cardWidth - spacing.md }}>
                <ProductCard
                  product={placement.product}
                  sponsored
                  onPress={() => {
                    reportAdEvent({ placement: placement.placement, type: 'CLICK' });
                    router.push(`/product/${placement.product.id}`);
                  }}
                />
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* How many, always — not only when there happen to be ads. */}
      <AppText variant="small" color={colors.muted} testID="search-count" accessibilityLiveRegion="polite">
        {total === 0
          ? 'No products'
          : `Showing ${products.length} of ${total} ${total === 1 ? 'product' : 'products'}`}
        {filters.category ? ` in ${categoryLabel}` : ''}
      </AppText>
    </View>
  );

  const nothing = (
    <View style={{ gap: spacing.lg }}>
      <EmptyState
        title="Nothing matched"
        description={
          q || applied.length > 0
            ? 'No products match this search and these filters.'
            : 'Search for a product, brand or SKU.'
        }
        actionLabel={q || applied.length > 0 ? 'Clear search and filters' : undefined}
        onAction={q || applied.length > 0 ? clearAll : undefined}
      />

      {/* Only when the search found nothing: real listings the server suggests instead. */}
      {suggestions && suggestions.categories.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="heading">Try a category</AppText>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            {suggestions.categories.map((category) => (
              <Chip
                key={category.id}
                label={category.name}
                onPress={() => {
                  setTerm('');
                  setFilters({ ...NO_FILTERS, category: category.id, categoryName: category.name });
                }}
              />
            ))}
          </Row>
        </View>
      ) : null}
      {suggestions && suggestions.products.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="heading">You might like</AppText>
          <View style={styles.grid}>
            {suggestions.products.map((product) => (
              <View key={product.id} style={{ width: cardWidth }}>
                <ProductCard product={product} />
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={styles.controls}>
        <Input
          label="Search"
          value={term}
          onChangeText={setTerm}
          placeholder="Product, brand or SKU"
          autoCorrect={false}
          returnKeyType="search"
          testID="search-input"
        />

        <Row gap={spacing.sm} align="flex-end">
          <View style={{ flex: 1 }}>
            <Select label="Sort by" value={sort} options={SORTS} onChange={setSort} testID="search-sort" />
          </View>
          <View style={{ marginBottom: spacing.md }}>
            <Button
              title={applied.length > 0 ? `Filters (${applied.length})` : 'Filters'}
              variant="secondary"
              fullWidth={false}
              onPress={openSheet}
              testID="search-filters"
              accessibilityHint="Opens the filters"
            />
          </View>
        </Row>

        {applied.length > 0 ? (
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            {applied.map((entry) => (
              <Chip
                key={entry.key}
                label={`${entry.label}  ✕`}
                selected
                accessibilityLabel={`Remove filter: ${entry.label}`}
                onPress={() => setFilters((current) => ({ ...current, ...entry.clear }))}
                testID={`filter-chip-${entry.key}`}
              />
            ))}
            <Chip label="Clear all" onPress={clearAll} testID="filter-clear-all" />
          </Row>
        ) : null}
      </View>

      {query.isPending ? (
        <Loading label="Searching…" />
      ) : query.isError ? (
        <ErrorState
          message={(query.error as ApiError).message}
          onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
        />
      ) : (
        <FlatList
          data={products}
          keyExtractor={(product) => product.id}
          numColumns={2}
          columnWrapperStyle={{ gap: GRID_GAP }}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
          // Virtualised: only what is on screen is mounted, so a thousand
          // results cost the same as twenty.
          initialNumToRender={8}
          windowSize={7}
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
          }}
          refreshing={query.isRefetching && !query.isFetchingNextPage}
          onRefresh={() => void query.refetch()}
          ListHeaderComponent={header}
          ListEmptyComponent={nothing}
          ListFooterComponent={query.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
          renderItem={({ item }) => (
            <View style={{ width: cardWidth }}>
              <ProductCard product={item} />
            </View>
          )}
        />
      )}

      {/* ---------------------------------------------------------------- filters */}
      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Filters"
        testID="filters-sheet"
        footer={
          <>
            <Button
              title="Show results"
              disabled={draftInvalid}
              onPress={() => {
                setFilters(draft);
                setSheetOpen(false);
              }}
              testID="filters-apply"
            />
            <Button
              title="Clear all"
              variant="secondary"
              onPress={() => setDraft(NO_FILTERS)}
              testID="filters-clear"
            />
          </>
        }
      >
        <Select
          label="Category"
          value={draft.category}
          placeholder="All categories"
          options={[
            { value: '', label: 'All categories' },
            ...(facets.data?.categories ?? []).map((category) => ({
              value: category.id,
              label: category.name,
              detail: `${category.count} ${category.count === 1 ? 'product' : 'products'}`,
            })),
          ]}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              category: value,
              categoryName: facets.data?.categories.find((category) => category.id === value)?.name ?? '',
            }))
          }
          testID="filter-category"
        />

        <Select
          label="Brand"
          value={draft.brand}
          placeholder="All brands"
          options={[
            { value: '', label: 'All brands' },
            ...(facets.data?.brands ?? []).map((brand) => ({
              value: brand.name,
              label: brand.name,
              detail: `${brand.count} ${brand.count === 1 ? 'product' : 'products'}`,
            })),
          ]}
          onChange={(value) => setDraft((current) => ({ ...current, brand: value }))}
          testID="filter-brand"
        />

        <Checkbox
          label="In stock only"
          description="Hide products that cannot be bought right now."
          checked={draft.inStockOnly}
          onChange={(next) => setDraft((current) => ({ ...current, inStockOnly: next }))}
          testID="filter-in-stock"
        />

        <AppText variant="smallStrong" style={{ marginTop: spacing.md }}>
          Price (₹)
        </AppText>
        {range && range.min != null && range.max != null ? (
          <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
            These results run from {formatMoney(range.min)} to {formatMoney(range.max)}.
          </AppText>
        ) : null}
        <Row gap={spacing.md} align="flex-start">
          <View style={{ flex: 1 }}>
            <Input
              label="Minimum"
              value={draft.minPrice}
              onChangeText={(value) => setDraft((current) => ({ ...current, minPrice: value }))}
              keyboardType="numeric"
              placeholder="0"
              testID="filter-min-price"
            />
          </View>
          <View style={{ flex: 1 }}>
            <Input
              label="Maximum"
              value={draft.maxPrice}
              onChangeText={(value) => setDraft((current) => ({ ...current, maxPrice: value }))}
              keyboardType="numeric"
              placeholder="Any"
              error={draftInvalid ? 'Must not be below the minimum' : undefined}
              testID="filter-max-price"
            />
          </View>
        </Row>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  controls: {
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    padding: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.xs,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GRID_GAP, rowGap: spacing.lg },
  sponsored: {
    backgroundColor: colors.surfaceSunken,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
});
