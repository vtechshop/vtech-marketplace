import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  InteractionManager,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type TextInput,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import {
  carriesCatalogueState,
  categoryTrail,
  clearFilters,
  clearSearchAndFilters,
  mayAutoLoadNextPage,
  mayLoadNextPage,
  mergeProductPages,
  pagingFoot,
  productCountLabel,
  shoppableCategories,
} from '../../src/features/catalog/storefront';
import {
  useCategories,
  useFacets,
  useReportAdEvent,
  useSearch,
  useSponsoredImpressions,
} from '../../src/features/catalog/useCatalog';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { formatMoney } from '../../src/lib/money';
import { ProductCard } from '../../src/components/ProductCard';
import type { ProductDTO } from '../../src/api/types';
import { ProductQuickView } from '../../src/components/ProductQuickView';
import { SponsoredSpaceArea } from '../../src/components/SponsoredSpaceArea';
import {
  Alert,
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
  controlCompact,
  radius,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { useTabBarClearance } from '../../src/components/floatingTabBar';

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

/** A price in the address is in paise (the website's `minPrice`); the field holds rupees. */
const rupeesFromPaise = (value: string | undefined): string => {
  if (!value || !/^\d+$/.test(value)) return '';
  return String(Number(value) / 100);
};

/** The filters an address asks for — the website's catalogue URL state. */
function filtersFromRoute(params: {
  category?: string;
  categoryName?: string;
  brand?: string;
  minPrice?: string;
  maxPrice?: string;
  inStockOnly?: string;
}): Filters {
  return {
    category: params.category ?? '',
    categoryName: params.categoryName ?? '',
    brand: params.brand ?? '',
    inStockOnly: params.inStockOnly === 'true',
    minPrice: rupeesFromPaise(params.minPrice),
    maxPrice: rupeesFromPaise(params.maxPrice),
  };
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
/** The list's edge: a little tighter than a form's, as a shopping grid is. */
const LIST_PADDING = spacing.md;

/** A small glyph for the toolbar, in the muted ink. */
function ToolbarIcon({ ios, android }: { ios: string; android: string }) {
  return (
    <SymbolView
      name={{ ios, android, web: android } as never}
      size={18}
      tintColor={colors.inkSoft}
      fallback={<View style={{ width: 18, height: 18 }} />}
    />
  );
}

export default function SearchScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const cardWidth = Math.floor((width - LIST_PADDING * 2 - GRID_GAP) / 2);
  // The screen scrolls under the floating tab bar; its foot ends above it.
  const tabBarClearance = useTabBarClearance();

  const params = useLocalSearchParams<{
    category?: string;
    categoryName?: string;
    brand?: string;
    sort?: string;
    q?: string;
    /**
     * The website's own catalogue URL state (`pages/ProductList.jsx`), so a
     * link written for the website opens here filtered the same way: prices in
     * PAISE, `inStockOnly` as the word "true".
     */
    minPrice?: string;
    maxPrice?: string;
    inStockOnly?: string;
    /** Set by a link that means "show exactly this", so the same link pressed twice is still new. */
    visit?: string;
    /** Set by Home's search bar: open with the cursor in the search box. Says nothing about what to show. */
    focus?: string;
  }>();

  const [term, setTerm] = useState(params.q ?? '');
  const [sort, setSort] = useState<string>(params.sort ?? 'relevance');
  const [filters, setFilters] = useState<Filters>(() => filtersFromRoute(params));
  // What the sheet is editing; applied only when "Show results" is pressed.
  const [draft, setDraft] = useState<Filters>(filters);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The result being looked at in the quick view; none when it is closed.
  const [quickView, setQuickView] = useState<ProductDTO | null>(null);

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
  const routeKey = [
    params.q,
    params.category,
    params.brand,
    params.sort,
    params.minPrice,
    params.maxPrice,
    params.inStockOnly,
    params.visit,
  ].join('|');
  const [lastRouteKey, setLastRouteKey] = useState(routeKey);
  if (routeKey !== lastRouteKey) {
    setLastRouteKey(routeKey);
    // Home's search bar arrives with `focus` and nothing else: it asks for the
    // search box, not for a different catalogue. Whatever was being searched
    // or filtered stays exactly as it was.
    if (carriesCatalogueState(params)) {
      setTerm(params.q ?? '');
      setSort(params.sort ?? 'relevance');
      setFilters(filtersFromRoute(params));
    }
  }

  /*
   * THE SEARCH BOX, FOCUSED, when Home's search bar is what brought the shopper
   * here. Each tap of that bar carries a new `focus` value; the box takes the
   * cursor once for each, when this tab is the one in front and its transition
   * has finished (a keyboard raised mid-transition is dropped on Android).
   */
  const searchBox = useRef<TextInput>(null);
  const focusedFor = useRef<string | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      if (!params.focus || focusedFor.current === params.focus) return undefined;
      focusedFor.current = params.focus;
      const task = InteractionManager.runAfterInteractions(() => searchBox.current?.focus());
      return () => task.cancel();
    }, [params.focus]),
  );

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

  // Every page loaded so far, each product once (see `mergeProductPages`).
  const products = mergeProductPages(query.data?.pages);

  const paging = {
    count: products.length,
    hasNextPage: Boolean(query.hasNextPage),
    isFetchingNextPage: query.isFetchingNextPage,
    isFetchNextPageError: query.isFetchNextPageError,
  };
  const foot = pagingFoot(paging);
  /** The next page — from the end of the list coming into view, or from a button. */
  const loadMore = () => {
    if (mayLoadNextPage(paging)) void query.fetchNextPage();
  };
  // A refresh that failed, with results still to show: they stay, and this says so.
  const refreshError =
    query.isError && !query.isFetchNextPageError && query.data ? (query.error as ApiError | null) : null;
  // First page only. See useCatalog.ts.
  const sponsored = query.data?.pages[0]?.sponsored;
  const suggestions = query.data?.pages[0]?.suggestions ?? null;

  /*
   * THE CATEGORY FILTER WALKS THE TREE — `pages/ProductList.jsx` `FilterPanel`.
   *
   * With no category applied it offers the top level, each with how many
   * products it holds. With one applied it offers the way UP (that category's
   * ancestors), the category itself, and the way DOWN (its children) — which
   * the server sends with the results. So a shopper in "Cordless Drills" can go
   * up to "Power Tools" or down into a sub-category, not only pick among the
   * categories the current results happen to fall in.
   */
  const rootCategories = useCategories();
  const scope = query.data?.pages[0]?.category ?? null;
  const categoryMeta = filters.category && scope?.id === filters.category ? scope : null;
  const categoryOptions: { value: string; label: string; detail?: string }[] = [];
  const offered = new Set<string>();
  const offer = (value: string | undefined, label: string, detail?: string) => {
    if (!value || offered.has(value)) return;
    offered.add(value);
    categoryOptions.push({ value, label, detail });
  };
  if (categoryMeta) {
    categoryMeta.breadcrumb.forEach((crumb) => offer(crumb.id, crumb.name));
    offer(categoryMeta.id, categoryMeta.name);
    categoryMeta.children.forEach((child) => offer(child.id, `— ${child.name}`));
  } else {
    (rootCategories.data?.categories ?? []).forEach((category) =>
      offer(
        category.id,
        category.name,
        category.productCount == null
          ? undefined
          : `${category.productCount} ${category.productCount === 1 ? 'product' : 'products'}`,
      ),
    );
    // A category that arrived by link, before its results have: still named.
    if (filters.category) offer(filters.category, filters.categoryName || 'Category');
  }
  // The same tree, as a row of chips above the results.
  const chooseCategory = (id: string, name: string) =>
    setFilters((current) => ({ ...current, category: id, categoryName: name }));
  const categoryChips: {
    id: string;
    name: string;
    label: string;
    accessibilityLabel: string;
    selected: boolean;
  }[] = categoryMeta
    ? categoryTrail(categoryMeta).map((step) => ({
        id: step.id,
        name: step.name,
        // "↑" for the way up, the bare name for the way down.
        label: step.kind === 'ancestor' ? `↑ ${step.name}` : step.name,
        accessibilityLabel:
          step.kind === 'ancestor'
            ? `Up to ${step.name}`
            : step.kind === 'current'
              ? `${step.name}, current category`
              : `Narrow to ${step.name}`,
        selected: step.kind === 'current',
      }))
    : filters.category
      ? []
      : shoppableCategories(rootCategories.data?.categories).map((category) => {
          const count = productCountLabel(category.productCount);
          return {
            id: category.id,
            name: category.name,
            label: category.name,
            accessibilityLabel: count ? `Browse ${category.name}, ${count}` : `Browse ${category.name}`,
            selected: false,
          };
        });

  const categoryNameFor = (id: string) =>
    (categoryOptions.find((option) => option.value === id)?.label ?? '').replace(/^— /, '');
  const total = query.data?.pages[0]?.total ?? 0;

  // Each ad shown is reported once; a tap on one is reported as a click.
  useSponsoredImpressions(sponsored);
  const { mutate: reportAdEvent } = useReportAdEvent();

  /* ----------------------------------------------------------- what is applied */

  const categoryLabel =
    categoryMeta?.name ||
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

  /** Put the catalogue into a given state — search, order and filters together. */
  const show = (state: { term: string; sort: string; filters: Filters }) => {
    setTerm(state.term);
    setSort(state.sort);
    setFilters(state.filters);
    setDraft(state.filters);
  };

  // "Clear all", beside the filter chips: every filter goes and the list goes
  // back to its ordinary order, but WHAT WAS SEARCHED FOR STAYS — the website's
  // `clearAll`. The results are then the search's own.
  const clearAll = () => show(clearFilters({ term, sort, filters }, NO_FILTERS));

  // "Clear search and filters", offered only when nothing matched: start again.
  const clearEverything = () => show(clearSearchAndFilters(NO_FILTERS));

  const openSheet = () => {
    setDraft(filters);
    setSheetOpen(true);
  };

  const draftMin = toPaise(draft.minPrice);
  const draftMax = toPaise(draft.maxPrice);
  const draftInvalid = draftMin !== undefined && draftMax !== undefined && draftMin > draftMax;

  const range = facets.data?.priceRange;

  /* ------------------------------------------------------------------ the list */

  /*
   * The category's sponsored space — `pages/ProductList.jsx`, where it sits at
   * the top of the page whatever the product search is doing. Only when a
   * category is chosen: a space is bought for one category, and the unfiltered
   * list is nobody's. It draws nothing when the month did not sell, and it does
   * not filter, reorder or reduce anything below.
   *
   * It has its own request, keyed by the category alone, so it is the same
   * banner whether the list under it is loading, has failed, is empty or is
   * full, and a change of sort, search or any other filter does not touch it.
   */
  const categoryBanner = filters.category ? (
    <SponsoredSpaceArea placement="CATEGORY" categoryId={filters.category} />
  ) : null;

  const header = (
    <View style={{ gap: spacing.md, marginBottom: spacing.sm }}>
      {categoryBanner}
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
      <AppText variant="caption" color={colors.muted} testID="search-count" accessibilityLiveRegion="polite">
        {total === 0
          ? 'No products'
          : `Showing ${products.length} of ${total} ${total === 1 ? 'product' : 'products'}`}
        {filters.category ? ` in ${categoryLabel}` : ''}
      </AppText>
    </View>
  );

  const nothing = (
    <View style={{ gap: spacing.lg }}>
      {/* The website's words (`ProductList.jsx`), for both kinds of "nothing". */}
      <EmptyState
        title="No products match"
        description={
          q || applied.length > 0
            ? 'Try removing a filter or searching for something broader.'
            : 'Nothing has been published to the storefront yet.'
        }
        actionLabel={q || applied.length > 0 ? 'Clear search and filters' : undefined}
        onAction={q || applied.length > 0 ? clearEverything : undefined}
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
        {/* The header already says "Search": the field's label is said, not drawn. */}
        <Input
          label="Search"
          compact
          leading={<ToolbarIcon ios="magnifyingglass" android="search" />}
          value={term}
          onChangeText={setTerm}
          placeholder="Product, brand or SKU"
          autoCorrect={false}
          returnKeyType="search"
          inputRef={searchBox}
          testID="search-input"
        />

        {/* Sort and Filters: one row, the same height, the same frame. */}
        <Row gap={spacing.sm}>
          <View style={{ flex: 1 }}>
            <Select
              label="Sort by"
              compact
              icon={<ToolbarIcon ios="arrow.up.arrow.down" android="swap_vert" />}
              value={sort}
              options={SORTS}
              onChange={setSort}
              testID="search-sort"
            />
          </View>
          <Pressable
            onPress={openSheet}
            accessibilityRole="button"
            accessibilityLabel={applied.length > 0 ? `Filters (${applied.length})` : 'Filters'}
            accessibilityHint="Opens the filters"
            style={({ pressed }) => [styles.filters, pressed && { backgroundColor: colors.surfaceMuted }]}
            testID="search-filters"
          >
            <ToolbarIcon ios="line.3.horizontal.decrease" android="tune" />
            <AppText variant="smallStrong" color={colors.ink}>
              Filters
            </AppText>
            {applied.length > 0 ? (
              <View style={styles.filterCount} testID="search-filters-count">
                <AppText variant="overline" color={colors.onPrimary} style={styles.filterCountText}>
                  {String(applied.length)}
                </AppText>
              </View>
            ) : null}
          </Pressable>
        </Row>

        {/*
          CATEGORIES, IN REACH. With none applied: the top level, the same
          shelves Home offers. With one applied: the way up from it and the way
          down into its sub-categories — the tree the server describes, the
          same options the filter sheet lists. Tapping one changes the category
          and nothing else: the search, the sort and the other filters stay.
        */}
        {categoryChips.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={{ marginHorizontal: -LIST_PADDING }}
            contentContainerStyle={{ paddingHorizontal: LIST_PADDING, paddingVertical: 7, gap: spacing.sm }}
            keyboardShouldPersistTaps="handled"
            testID="search-categories"
          >
            {categoryChips.map((chip) => (
              <Chip
                key={chip.id}
                label={chip.label}
                selected={chip.selected}
                accessibilityLabel={chip.accessibilityLabel}
                onPress={chip.selected ? undefined : () => chooseCategory(chip.id, chip.name)}
                compact
                testID={`search-category-${chip.id}`}
              />
            ))}
          </ScrollView>
        ) : null}

        {applied.length > 0 ? (
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            {applied.map((entry) => (
              <Chip
                key={entry.key}
                label={`${entry.label}  ✕`}
                selected
                accessibilityLabel={`Remove filter: ${entry.label}`}
                onPress={() => setFilters((current) => ({ ...current, ...entry.clear }))}
                compact
                testID={`filter-chip-${entry.key}`}
              />
            ))}
            <Chip label="Clear all" onPress={clearAll} compact testID="filter-clear-all" />
          </Row>
        ) : null}
      </View>

      {query.isPending ? (
        // The banner does not wait for the products, and does not go when they fail.
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: tabBarClearance }}>
          {categoryBanner}
          <Loading label="Searching…" />
        </ScrollView>
      ) : query.isError && !query.data ? (
        // The whole screen is an error only when there is NOTHING to show — the
        // first page failed. A later page failing leaves the results where
        // they are, with a way to ask for that page again at their foot.
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: tabBarClearance }}>
          {categoryBanner}
          <ErrorState
            message={(query.error as ApiError).message}
            onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
          />
        </ScrollView>
      ) : (
        <FlatList
          data={products}
          keyExtractor={(product) => product.id}
          numColumns={2}
          columnWrapperStyle={{ gap: GRID_GAP }}
          contentContainerStyle={{ padding: LIST_PADDING, gap: GRID_GAP, paddingBottom: tabBarClearance }}
          // Virtualised: only what is on screen is mounted, so a thousand
          // results cost the same as twenty.
          initialNumToRender={8}
          windowSize={7}
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            // Not while a page is loading, and not straight after one failed.
            if (mayAutoLoadNextPage(paging)) void query.fetchNextPage();
          }}
          refreshing={query.isRefetching && !query.isFetchingNextPage}
          onRefresh={() => void query.refetch()}
          ListHeaderComponent={
            <>
              {refreshError ? (
                <View style={{ marginBottom: spacing.md }}>
                  <Alert tone="danger" title="Could not refresh these results" testID="search-refresh-error">
                    <AppText variant="small" color={colors.inkSoft}>
                      {refreshError.message}
                    </AppText>
                    <View style={{ marginTop: spacing.sm }}>
                      <Button
                        title="Try again"
                        variant="secondary"
                        fullWidth={false}
                        loading={query.isRefetching}
                        onPress={() => void query.refetch()}
                        testID="search-refresh-retry"
                      />
                    </View>
                  </Alert>
                </View>
              ) : null}
              {header}
            </>
          }
          ListEmptyComponent={nothing}
          ListFooterComponent={
            foot === 'loading' ? (
              <View testID="search-more-loading">
                <Loading label="Loading more products…" />
              </View>
            ) : foot === 'error' ? (
              <View style={{ gap: spacing.sm }} testID="search-more-error" accessibilityLiveRegion="polite">
                <AppText variant="smallStrong" color={colors.danger}>
                  Could not load more products
                </AppText>
                <AppText variant="small" color={colors.muted}>
                  {(query.error as ApiError | null)?.message ?? 'Please try again.'}
                </AppText>
                <Button
                  title="Try again"
                  variant="secondary"
                  fullWidth={false}
                  onPress={loadMore}
                  testID="search-more-retry"
                />
              </View>
            ) : foot === 'more' ? (
              // Scrolling asks for the next page by itself; this is the same
              // request, for when it has not.
              <View style={{ alignItems: 'center' }} testID="search-more">
                <Button
                  title="Load more products"
                  variant="secondary"
                  fullWidth={false}
                  onPress={loadMore}
                  testID="search-load-more"
                />
              </View>
            ) : foot === 'end' ? (
              <AppText
                variant="caption"
                color={colors.muted}
                style={{ textAlign: 'center' }}
                testID="search-end"
              >
                {products.length === 1 ? 'That is the only product.' : `That is all ${products.length} products.`}
              </AppText>
            ) : null
          }
          renderItem={({ item }) => (
            <View style={{ width: cardWidth }}>
              <ProductCard product={item} onQuickView={setQuickView} />
            </View>
          )}
        />
      )}

      {/* A look at one result without leaving the list — the website's quick view. */}
      <ProductQuickView product={quickView} onClose={() => setQuickView(null)} />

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
            ...categoryOptions,
          ]}
          onChange={(value) =>
            setDraft((current) => ({
              ...current,
              category: value,
              categoryName: value ? categoryNameFor(value) : '',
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
    paddingHorizontal: LIST_PADDING,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
    gap: spacing.sm,
  },
  // The Filters control: Sort's height and frame, sized to its words.
  filters: {
    minHeight: controlCompact,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  filterCount: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterCountText: { fontSize: 10, lineHeight: 12, letterSpacing: 0 },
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
