import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useWholesaleCategories, useWholesaleProducts } from '../../src/features/b2b/useB2B';
import {
  fromMinor,
  groupWholesaleCategories,
  lowestWholesalePrice,
  toMinor,
} from '../../src/features/b2b/display';
import type { WholesaleProduct } from '../../src/features/b2b/types';
import { WholesaleProductCard } from '../../src/components/b2b/WholesaleProductCard';
import { WholesaleQuickView } from '../../src/components/b2b/WholesaleQuickView';
import { formatMoney } from '../../src/lib/money';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import {
  Alert,
  AppText,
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
  spacing,
} from '../../src/ui';
import type { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  THE WHOLESALE CATALOGUE
 * ==========================================================================
 *
 * Where a B2B buyer finds what to request a quote for — the phone's
 * `/b2b/products`.
 *
 * Everything listed is what the SERVER decided a B2B buyer may see: offered on
 * the wholesale channel, published, and from a supplier still allowed to sell.
 * This screen never shows retail prices — the server withholds them.
 *
 * ---------------------------------------------------------------------------
 * TWO KINDS OF FILTER, AND WHY
 * ---------------------------------------------------------------------------
 * The wholesale listing API narrows by search term (name, brand or SKU), by a
 * listing's own category and by supplier. Those go to the server and work over
 * the whole catalogue, page by page.
 *
 * Ready stock, MOQ, lead time, brand, price and sort order are NOT API filters.
 * They are applied here, to the listings already loaded — and they are OFFERED
 * only when every listing that matches the server-side filters is on this one
 * page (up to 60), so they can never quietly miss a listing on a page that was
 * not loaded. When there are more, the screen says so and asks for a narrower
 * search or category first. No filter here ever claims more than it did.
 *
 * That is the website's rule, and its page size, kept exactly: the same
 * listings pass the same filters on both.
 */

const PAGE_SIZE = 60;

const MOQ_OPTIONS = [
  { value: '', label: 'Any MOQ' },
  { value: '1', label: '1 unit (no minimum)' },
  { value: '2', label: 'Up to 2' },
  { value: '5', label: 'Up to 5' },
  { value: '10', label: 'Up to 10' },
  { value: '25', label: 'Up to 25' },
];

const LEAD_OPTIONS = [
  { value: '', label: 'Any lead time' },
  { value: '3', label: 'Within 3 days' },
  { value: '7', label: 'Within a week' },
  { value: '14', label: 'Within 2 weeks' },
  { value: '30', label: 'Within 30 days' },
];

const SORT_OPTIONS = [
  { value: '', label: 'Newest listings' },
  { value: 'price_asc', label: 'Wholesale price: low to high' },
  { value: 'price_desc', label: 'Wholesale price: high to low' },
  { value: 'moq_asc', label: 'Lowest MOQ first' },
  { value: 'lead_asc', label: 'Shortest lead time first' },
];

type Pick = (product: WholesaleProduct) => number | null | undefined;

/** Missing terms sort last, never first — "not stated" is not "zero". */
const byNumber =
  (pick: Pick, direction = 1) =>
  (a: WholesaleProduct, b: WholesaleProduct) => {
    const x = pick(a);
    const y = pick(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (x - y) * direction;
  };

const SORTERS: Record<string, (a: WholesaleProduct, b: WholesaleProduct) => number> = {
  price_asc: byNumber((product) => lowestWholesalePrice(product.b2b)),
  price_desc: byNumber((product) => lowestWholesalePrice(product.b2b), -1),
  moq_asc: byNumber((product) => product.b2b?.moq),
  lead_asc: byNumber((product) => product.b2b?.leadTimeDays),
};

/** The filters in force. `maxPrice` is integer paise, or null. */
interface Filters {
  category: string;
  ready: boolean;
  moq: string;
  lead: string;
  brand: string;
  maxPrice: number | null;
}

/** The filters as the sheet edits them — the price in rupees, as typed. */
interface Draft extends Omit<Filters, 'maxPrice'> {
  maxPrice: string;
}

/** A filter in force, as a chip: its words, and what removing it changes. */
interface ActiveFilter {
  key: string;
  label: string;
  clear: Partial<Filters>;
}

const NO_FILTERS: Filters = { category: '', ready: false, moq: '', lead: '', brand: '', maxPrice: null };

const draftFrom = (filters: Filters): Draft => ({
  ...filters,
  // Paise in force, rupees in the box.
  maxPrice: filters.maxPrice != null ? fromMinor(filters.maxPrice) : '',
});

export default function WholesaleCatalogue() {
  const router = useRouter();
  // A category from the wholesale home, or one supplier from a listing.
  const params = useLocalSearchParams<{ category?: string; seller?: string; q?: string }>();

  const [term, setTerm] = useState(params.q ?? '');
  const q = useDebouncedValue(term.trim());
  const [seller, setSeller] = useState(params.seller ?? '');
  const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, category: params.category ?? '' });
  const [sort, setSort] = useState('');
  const [page, setPage] = useState(1);
  // The listing being looked at in the quick view; none when it is closed.
  const [quickView, setQuickView] = useState<WholesaleProduct | null>(null);

  // The sheet's DRAFT — null while it is closed. Opening copies the applied
  // filters in; "Apply filters" commits it in one step; closing throws it away.
  const [draft, setDraft] = useState<Draft | null>(null);

  // A new search starts at page one. Done while rendering, as React recommends
  // for state that follows another value, rather than in an effect.
  const [searched, setSearched] = useState(q);
  if (searched !== q) {
    setSearched(q);
    setPage(1);
  }

  const query = useWholesaleProducts({ q, seller, category: filters.category, page, limit: PAGE_SIZE });
  // The whole catalogue's first page, for the category list — the same query
  // the wholesale home makes, so it is usually already cached.
  const everything = useWholesaleProducts({ page: 1, limit: PAGE_SIZE });
  const categories = useWholesaleCategories();

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const pagination = query.data?.pagination ?? null;
  const complete = Boolean(pagination) && (pagination?.totalPages ?? 2) <= 1;

  const categoryGroups = useMemo(
    () => groupWholesaleCategories(everything.data?.items, categories.data),
    [everything.data, categories.data],
  );
  const countsComplete =
    Boolean(everything.data?.pagination) && (everything.data?.pagination?.totalPages ?? 2) <= 1;
  const categoryName = categories.data?.find((entry) => entry.id === filters.category)?.name;

  const brands = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of items) {
      if (product.brand) counts.set(product.brand, (counts.get(product.brand) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [items]);

  const shown = useMemo(() => {
    if (!complete) return items;
    const filtered = items.filter((product) => {
      const b2b = product.b2b;
      if (filters.ready && !b2b?.readyStock) return false;
      if (filters.moq && !(b2b?.moq != null && b2b.moq <= Number(filters.moq))) return false;
      if (filters.lead && !(b2b?.leadTimeDays != null && b2b.leadTimeDays <= Number(filters.lead))) return false;
      if (filters.brand && product.brand !== filters.brand) return false;
      if (filters.maxPrice != null) {
        const price = lowestWholesalePrice(b2b);
        if (price == null || price > filters.maxPrice) return false;
      }
      return true;
    });
    return SORTERS[sort] ? [...filtered].sort(SORTERS[sort]) : filtered;
  }, [items, complete, filters, sort]);

  const update = (patch: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(1);
  };

  const candidates: (ActiveFilter | null)[] = [
    filters.category ? { key: 'category', label: categoryName ?? 'Category', clear: { category: '' } } : null,
    complete && filters.ready ? { key: 'ready', label: 'Ready stock', clear: { ready: false } } : null,
    complete && filters.moq ? { key: 'moq', label: `MOQ up to ${filters.moq}`, clear: { moq: '' } } : null,
    complete && filters.lead
      ? { key: 'lead', label: `Lead time ≤ ${filters.lead} days`, clear: { lead: '' } }
      : null,
    complete && filters.brand ? { key: 'brand', label: filters.brand, clear: { brand: '' } } : null,
    complete && filters.maxPrice != null
      ? { key: 'maxPrice', label: `Up to ${formatMoney(filters.maxPrice)}`, clear: { maxPrice: null } }
      : null,
  ];
  const active = candidates.filter((entry): entry is ActiveFilter => entry !== null);
  const activeCount = active.length + (seller ? 1 : 0);

  const clearAll = () => {
    setFilters(NO_FILTERS);
    setSeller('');
    setSort('');
    setPage(1);
  };

  const draftPrice = draft?.maxPrice.trim() ? toMinor(draft.maxPrice) : null;
  const draftInvalid = Boolean(draft?.maxPrice.trim()) && (draftPrice == null || draftPrice < 0);

  const categoryOptions = [
    { value: '', label: 'All categories' },
    ...categoryGroups.flatMap((group) =>
      group.children.map((child) => ({
        value: child.id,
        label: child.name,
        // The parent is where it sits, not a choice: the API filters on a listing's own category.
        detail: [group.id ? group.name : null, countsComplete ? `${child.count} ${child.count === 1 ? 'listing' : 'listings'}` : null]
          .filter(Boolean)
          .join(' · ') || undefined,
      })),
    ),
  ];

  const header = (
    <View style={{ gap: spacing.md }}>
      <View>
        <AppText variant="title" accessibilityRole="header">
          {q ? `Results for “${q}”` : (categoryName ?? 'All wholesale listings')}
        </AppText>
        {pagination ? (
          <AppText variant="small" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }} testID="wholesale-count">
            {complete && shown.length !== items.length
              ? `${shown.length} of ${items.length} listings`
              : `${pagination.total} ${pagination.total === 1 ? 'listing' : 'listings'}`}
          </AppText>
        ) : null}
      </View>

      {seller ? (
        <Alert tone="info">
          <AppText variant="small" color={colors.inkSoft}>
            Showing one supplier’s wholesale listings.
          </AppText>
          <View style={{ marginTop: spacing.xs }}>
            <Button
              title="Show all suppliers"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => {
                setSeller('');
                setPage(1);
              }}
              testID="wholesale-all-suppliers"
            />
          </View>
        </Alert>
      ) : null}
    </View>
  );

  const nothing = (
    <EmptyState
      title="No wholesale products found"
      description={
        items.length > 0
          ? 'None of these listings match the filters you chose.'
          : q
            ? `Nothing offered for wholesale matches “${q}”.`
            : 'No products are offered for wholesale yet.'
      }
      actionLabel={activeCount > 0 || q ? 'Clear search and filters' : 'Back to Wholesale Home'}
      onAction={
        activeCount > 0 || q
          ? () => {
              setTerm('');
              clearAll();
            }
          : () => router.replace('/b2b')
      }
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ title: 'Wholesale catalogue' }} />

      <View style={styles.controls}>
        <Input
          label="Search wholesale products"
          value={term}
          onChangeText={setTerm}
          placeholder="Product name, brand or SKU"
          autoCorrect={false}
          returnKeyType="search"
          maxLength={120}
          testID="wholesale-search"
        />

        <Row gap={spacing.sm} align="flex-end">
          {/* Sorting is done here, on the loaded listings, so it is offered only when every match is loaded. */}
          {complete && items.length > 1 ? (
            <View style={{ flex: 1 }}>
              <Select label="Sort by" value={sort} options={SORT_OPTIONS} onChange={setSort} testID="wholesale-sort" />
            </View>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          <View style={{ marginBottom: spacing.md }}>
            <Button
              title={activeCount > 0 ? `Filters (${activeCount})` : 'Filters'}
              variant="secondary"
              fullWidth={false}
              onPress={() => setDraft(draftFrom(filters))}
              testID="wholesale-filters"
              accessibilityHint="Opens the filters"
            />
          </View>
        </Row>

        {active.length > 0 ? (
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            {active.map((entry) => (
              <Chip
                key={entry.key}
                label={`${entry.label}  ✕`}
                selected
                accessibilityLabel={`Remove filter: ${entry.label}`}
                onPress={() => update(entry.clear)}
                testID={`wholesale-chip-${entry.key}`}
              />
            ))}
            <Chip label="Clear all" onPress={clearAll} testID="wholesale-clear-all" />
          </Row>
        ) : null}
      </View>

      {query.isPending ? (
        <Loading label="Loading wholesale products…" />
      ) : query.isError ? (
        <ErrorState
          title="Could not load the wholesale catalogue"
          message={(query.error as ApiError).message}
          onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
        />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(product) => product.id}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
          style={query.isPlaceholderData ? { opacity: 0.6 } : undefined}
          initialNumToRender={6}
          windowSize={7}
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          ListHeaderComponent={header}
          ListEmptyComponent={nothing}
          ListFooterComponent={
            pagination && pagination.totalPages > 1 ? (
              // The server's pages, as the website walks them: the filters above depend on knowing which page this is.
              <Row justify="space-between" gap={spacing.sm} style={{ marginTop: spacing.sm }}>
                <Button
                  title="← Previous"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  disabled={!pagination.hasPrevPage || query.isPlaceholderData}
                  onPress={() => setPage((current) => Math.max(1, current - 1))}
                  testID="wholesale-prev"
                />
                <AppText variant="smallStrong" color={colors.inkSoft} style={{ fontVariant: ['tabular-nums'] }}>
                  Page {pagination.page} of {pagination.totalPages}
                </AppText>
                <Button
                  title="Next →"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  disabled={!pagination.hasNextPage || query.isPlaceholderData}
                  onPress={() => setPage((current) => current + 1)}
                  testID="wholesale-next"
                />
              </Row>
            ) : null
          }
          renderItem={({ item }) => <WholesaleProductCard product={item} quoteAction onQuickView={setQuickView} />}
        />
      )}

      {/* A listing's terms without leaving the catalogue — the website's wholesale quick view. */}
      <WholesaleQuickView product={quickView} onClose={() => setQuickView(null)} />

      {/* ---------------------------------------------------------------- filters */}
      <Sheet
        open={draft !== null}
        onClose={() => setDraft(null)}
        title="Filters"
        testID="wholesale-filters-sheet"
        footer={
          <>
            <Button
              title="Apply filters"
              disabled={draftInvalid}
              onPress={() => {
                if (!draft) return;
                update({
                  category: draft.category,
                  ready: draft.ready,
                  moq: draft.moq,
                  lead: draft.lead,
                  brand: draft.brand,
                  maxPrice: draftPrice,
                });
                setDraft(null);
              }}
              testID="wholesale-filters-apply"
            />
            <Button
              title="Clear all"
              variant="secondary"
              onPress={() => {
                clearAll();
                setDraft(draftFrom(NO_FILTERS));
              }}
              testID="wholesale-filters-clear"
            />
          </>
        }
      >
        {draft ? (
          <>
            {categoryOptions.length > 1 ? (
              <Select
                label="Category"
                value={draft.category}
                placeholder="All categories"
                options={categoryOptions}
                onChange={(category) => setDraft({ ...draft, category })}
                testID="wholesale-filter-category"
              />
            ) : everything.isPending || categories.isPending ? (
              <Loading label="Loading categories…" />
            ) : null}

            {complete ? (
              <>
                <Checkbox
                  label="Ready stock only"
                  checked={draft.ready}
                  onChange={(ready) => setDraft({ ...draft, ready })}
                  testID="wholesale-filter-ready"
                />
                <Select
                  label="Minimum order (MOQ)"
                  value={draft.moq}
                  options={MOQ_OPTIONS}
                  onChange={(moq) => setDraft({ ...draft, moq })}
                  testID="wholesale-filter-moq"
                />
                <Select
                  label="Lead time"
                  value={draft.lead}
                  options={LEAD_OPTIONS}
                  onChange={(lead) => setDraft({ ...draft, lead })}
                  testID="wholesale-filter-lead"
                />
                {brands.length > 1 ? (
                  <Select
                    label="Brand"
                    value={draft.brand}
                    placeholder="All brands"
                    options={[
                      { value: '', label: 'All brands' },
                      ...brands.map(([name, count]) => ({
                        value: name,
                        label: name,
                        detail: `${count} ${count === 1 ? 'listing' : 'listings'}`,
                      })),
                    ]}
                    onChange={(brand) => setDraft({ ...draft, brand })}
                    testID="wholesale-filter-brand"
                  />
                ) : null}
                <Input
                  label="Max unit price (₹)"
                  value={draft.maxPrice}
                  onChangeText={(maxPrice) => setDraft({ ...draft, maxPrice })}
                  keyboardType="decimal-pad"
                  placeholder="Any"
                  hint="Lowest published price, tiers included"
                  error={draftInvalid ? 'Enter an amount in rupees' : undefined}
                  testID="wholesale-filter-max-price"
                />
              </>
            ) : pagination ? (
              <View style={{ gap: spacing.xs, marginTop: spacing.sm }}>
                <AppText variant="smallStrong">More filters</AppText>
                <AppText variant="small" color={colors.muted}>
                  MOQ, lead time, ready stock, brand and price filters work once the results fit on one page.
                  Search or pick a category to narrow the {pagination.total} listings first.
                </AppText>
              </View>
            ) : null}
          </>
        ) : null}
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
});
