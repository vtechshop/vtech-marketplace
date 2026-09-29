import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { SponsoredStrip } from '@/features/ads/SponsoredStrip';
import { SponsoredSpaceArea } from '@/features/spaces/SponsoredSpaceArea';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Alert } from '@/components/ui/Alert';
import { Skeleton, SkeletonProductGrid } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductCard } from '@/features/catalog/ProductCard';
import { QuickView } from '@/features/catalog/QuickView';
import {
  ActiveFilterChips,
  CategoryInitial,
  FilterDrawer,
  FilterSection,
  FiltersButton,
  ListingSearchField,
  ListingSortSelect,
  PriceField,
  RadioList,
  SkeletonList,
} from '@/features/catalog/ListingControls';
import { LISTING_GRID as GRID, useListingSearchTerm } from '@/features/catalog/listing';
import { useSearch, useSearchFacets, useCategoryTree } from '@/features/catalog/useCatalog';
import { formatMoney, toMinor, fromMinor } from '@/lib/money';
import { cn } from '@/lib/cn';

/**
 * Product listing with search, filters, sorting and pagination.
 *
 * State lives in the URL, not in component state. That is what makes a filtered
 * page shareable, bookmarkable and survivable across a refresh, and it makes
 * the browser's back button behave the way a shopper expects. The query key in
 * TanStack Query is derived from the same parameters, so navigating back is a
 * cache hit rather than a refetch.
 *
 * LAYOUT
 * ------
 * The page uses the shell's wide container, so its edges line up with the
 * header's rather than leaving a band of nothing either side on a laptop. From
 * `lg` the filters are a fixed-width panel and the grid takes every pixel left;
 * below it the same panel opens in a drawer from a "Filters" button, so the
 * results are the first thing on a phone rather than a screen further down.
 *
 * The panel is mounted in ONE place at a time — the column or the drawer —
 * never both, so each control exists once on the page and a label names one
 * field.
 */

const SORT_OPTIONS = [
  // Phase M. Only meaningful with a search term — the server falls back to
  // `newest` for a browse and says so in `meta.sort`, so the control never
  // claims an ordering that was not applied.
  { value: 'relevance', label: 'Most relevant' },
  { value: 'newest', label: 'Newest first' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
  { value: 'discount', label: 'Biggest discount' },
  { value: 'name_asc', label: 'Name: A to Z' },
];

export function ProductList() {
  const [searchParams, setSearchParams] = useSearchParams();

  const params = useMemo(
    () => ({
      page: Number(searchParams.get('page') ?? 1),
      limit: 24,
      sort: searchParams.get('sort') ?? 'relevance',
      q: searchParams.get('q') ?? '',
      brand: searchParams.get('brand') ?? '',
      category: searchParams.get('category') ?? '',
      minPrice: searchParams.get('minPrice') ?? '',
      maxPrice: searchParams.get('maxPrice') ?? '',
      inStockOnly: searchParams.get('inStockOnly') === 'true',
    }),
    [searchParams],
  );

  useDocumentTitle(params.q ? `Search: ${params.q}` : 'All products');

  /** The search box, debounced into the URL — see `useListingSearchTerm`. */
  const [term, setTerm] = useListingSearchTerm(params.q, searchParams, setSearchParams);

  const { data, isPending, isFetching, isError, error, refetch } = useSearch(params);
  const { data: facets } = useSearchFacets({
    q: params.q || undefined,
    category: params.category || undefined,
  });
  const { data: categoryData } = useCategoryTree(params.category || null);

  const products = data?.items ?? [];
  const pagination = data?.pagination;
  const sponsored = data?.sponsored ?? [];
  const suggestions = data?.suggestions;
  const categoryMeta = data?.category;

  /** Any change except paging resets to page 1 — page 7 of a new filter is empty. */
  const setParam = (patch, { resetPage = true } = {}) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || value === null || value === undefined) next.delete(key);
      else next.set(key, String(value));
    }
    if (resetPage) next.delete('page');
    setSearchParams(next);
  };

  /**
   * One entry per ACTIVE filter, each knowing what it clears. A price with both
   * ends is one filter — "₹23,000.00 – ₹38,000.00" — not two.
   */
  const minPrice = params.minPrice && formatMoney(Number(params.minPrice));
  const maxPrice = params.maxPrice && formatMoney(Number(params.maxPrice));
  const activeFilters = [
    params.brand && { key: 'brand', label: params.brand, clear: { brand: '' } },
    params.category && categoryMeta && { key: 'category', label: categoryMeta.name, clear: { category: '' } },
    params.inStockOnly && { key: 'inStockOnly', label: 'In stock', clear: { inStockOnly: '' } },
    minPrice && maxPrice
      ? { key: 'price', label: `${minPrice} – ${maxPrice}`, clear: { minPrice: '', maxPrice: '' } }
      : (minPrice && { key: 'minPrice', label: `Over ${minPrice}`, clear: { minPrice: '' } }) ||
        (maxPrice && { key: 'maxPrice', label: `Under ${maxPrice}`, clear: { maxPrice: '' } }),
  ].filter(Boolean);

  /** The existing "Clear all": every filter goes, the search term stays. */
  const clearAll = () => setSearchParams(params.q ? { q: params.q } : {});

  /** The product in the quick view — `null` while it is closed. */
  const [quickView, setQuickView] = useState(null);

  /**
   * The drawer's DRAFT — `null` while it is closed. Opening copies the applied
   * filters in; the fields change only this; "Apply filters" writes it to the
   * URL in one step; closing any other way throws it away. The URL stays the
   * one place the applied filters live.
   */
  const [draft, setDraft] = useState(null);
  const openFilters = () => setDraft(draftFrom(params));
  const closeFilters = () => setDraft(null);
  const applyFilters = () => {
    setParam(commitFilters(draft));
    setDraft(null);
  };
  const clearFromDrawer = () => {
    clearAll();
    setDraft(NO_FILTERS);
  };

  /** Which of the total this page shows — read off the page, not calculated from prices. */
  const firstShown = pagination ? (pagination.page - 1) * params.limit + 1 : 0;
  const lastShown = firstShown + products.length - 1;

  return (
    <Container size="wide" className="flex flex-col gap-6">
      {/*
        THE RESERVED SPONSORED SPACE for this category — a month won at
        auction. Only on a category page: a space is bought for one category,
        and the unfiltered "All products" view is nobody's category. It renders
        nothing when the month did not sell, and it does not filter, reorder or
        reduce anything below.
      */}
      {params.category && (
        <SponsoredSpaceArea
          placement="CATEGORY"
          categoryId={params.category}
          className="flex flex-col gap-3"
        />
      )}

      {/*
        Phase I. Its own labelled row, ABOVE the organic listing and separate
        from it. Nothing here filters or reorders the results below — a
        sponsored placement is a payment, not a ranking, and mixing the two
        would be a dark pattern rather than a feature.
      */}
      <SponsoredStrip
        categoryId={params.category || undefined}
        placements={sponsored}
      />

      <header className="flex flex-col gap-4 border-b border-border-subtle pb-5 lg:flex-row lg:items-end lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <nav aria-label="Breadcrumb" className="mb-1.5 text-xs text-muted">
            <ol className="flex flex-wrap items-center gap-1.5">
              <li>
                <Link to="/" className="font-medium text-muted no-underline hover:text-ink hover:underline">
                  Home
                </Link>
              </li>
              <li aria-hidden="true">/</li>
              <li className="font-medium text-ink-soft">Products</li>
            </ol>
          </nav>
          <h1 className="text-2xl font-semibold leading-tight tracking-tight text-ink sm:text-[1.75rem]">
            {params.q ? `Results for “${params.q}”` : 'All products'}
          </h1>
          {pagination ? (
            <p className="mt-1 text-sm text-muted tabular-nums">
              {pagination.total === 0 ? (
                'No products'
              ) : (
                <>
                  Showing{' '}
                  <span className="font-semibold text-ink">
                    {firstShown}–{lastShown}
                  </span>{' '}
                  of <span className="font-semibold text-ink">{pagination.total}</span>{' '}
                  {pagination.total === 1 ? 'product' : 'products'}
                </>
              )}
              {categoryMeta && (
                <>
                  {' '}
                  in <span className="font-semibold text-ink">{categoryMeta.name}</span>
                </>
              )}
            </p>
          ) : (
            <Skeleton className="mt-2 h-4 w-44" />
          )}
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center lg:shrink-0">
          {/*
            No submit handler and no button: the value is debounced into the URL
            above, so results follow typing without a round trip per keystroke.
            `onSubmit` is still prevented so pressing Enter does not reload.
          */}
          <ListingSearchField
            id="catalog-search"
            placeholder="Search in products, brands or SKU"
            value={term}
            onChange={setTerm}
            className="sm:flex-1 lg:w-80 lg:flex-none"
          />

          <div className="flex items-center gap-2">
            <FiltersButton count={activeFilters.length} open={draft !== null} onClick={openFilters} />
            <ListingSortSelect
              id="catalog-sort"
              value={params.sort}
              onChange={(sort) => setParam({ sort })}
              options={SORT_OPTIONS}
            />
          </div>
        </div>
      </header>

      <ActiveFilterChips
        filters={activeFilters}
        onRemove={(filter) => setParam(filter.clear)}
        onClearAll={clearAll}
      />

        <section aria-label="Results" className="flex min-w-0 flex-col gap-5">
          {isPending && <SkeletonProductGrid items={12} grid={GRID} />}

          {isError && (
            <Alert tone="danger" title="Could not load products">
              <p>{error.message}</p>
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && products.length === 0 && (
            <EmptyState
              className="py-10"
              title="No products match"
              description={
                params.q || activeFilters.length
                  ? 'Try removing a filter or searching for something broader.'
                  : 'Nothing has been published to the storefront yet.'
              }
              action={
                (params.q || activeFilters.length > 0) && (
                  <Button variant="secondary" onClick={() => setSearchParams({})}>
                    Clear search and filters
                  </Button>
                )
              }
            />
          )}

          {/*
            Phase M. When a search finds nothing, the server returns REAL
            alternatives from the real catalogue — never invented products, and
            chosen by the same visibility rules as the results would have been.
            A dead end is worse than a smaller answer.
          */}
          {!isPending && products.length === 0 && suggestions?.products?.length > 0 && (
            <section className="mt-2 flex flex-col gap-4">
              <h2 className="text-lg font-semibold text-ink">You might like these instead</h2>
              <ul className={GRID}>
                {suggestions.products.map((product) => (
                  <li key={product.id}>
                    <ProductCard product={product} layout="commerce" onQuickView={setQuickView} />
                  </li>
                ))}
              </ul>

              {suggestions.categories?.length > 0 && (
                <div>
                  <p className="mb-2.5 text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                    Or browse a category
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.categories.map((category) => (
                      <Button
                        key={category.id}
                        variant="secondary"
                        size="sm"
                        onClick={() => setSearchParams({ category: category.id })}
                      >
                        {category.name} ({category.productCount})
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {products.length > 0 && (
            <ul className={cn(GRID, isFetching && 'opacity-60 transition-opacity')}>
              {products.map((product) => (
                <li key={product.id}>
                  <ProductCard product={product} layout="commerce" onQuickView={setQuickView} />
                </li>
              ))}
            </ul>
          )}

          {pagination && pagination.totalPages > 1 && (
            <nav
              aria-label="Pagination"
              className="mt-2 flex items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface px-3 py-2.5 shadow-soft"
            >
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasPrevPage}
                onClick={() => setParam({ page: pagination.page - 1 }, { resetPage: false })}
              >
                <span aria-hidden="true">←</span> Previous
              </Button>
              <span className="text-sm font-semibold tabular-nums text-ink-soft">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasNextPage}
                onClick={() => setParam({ page: pagination.page + 1 }, { resetPage: false })}
              >
                Next <span aria-hidden="true">→</span>
              </Button>
            </nav>
          )}
        </section>

      {quickView && <QuickView product={quickView} onClose={() => setQuickView(null)} />}

      {draft && (
        <FilterDrawer
          onClose={closeFilters}
          onApply={applyFilters}
          onClear={clearFromDrawer}
          canClear={activeFilters.length > 0 || JSON.stringify(draft) !== JSON.stringify(NO_FILTERS)}
        >
          <FilterPanel
            draft={draft}
            onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
            appliedCategory={params.category}
            categoryMeta={categoryMeta}
            categoryData={categoryData}
            facets={facets}
            loading={isPending}
          />
        </FilterDrawer>
      )}
    </Container>
  );
}

/**
 * The filters as the drawer edits them — plain values, prices in rupees as
 * typed. Nothing in here touches the URL; `commitFilters` turns it back into
 * the URL parameters the listing already reads.
 */
const NO_FILTERS = { category: '', brand: '', inStockOnly: false, minPrice: '', maxPrice: '' };

function draftFrom(params) {
  return {
    category: params.category,
    brand: params.brand,
    inStockOnly: params.inStockOnly,
    // Paise in the URL, rupees in the box — the same conversion the price
    // fields have always made.
    minPrice: params.minPrice ? String(fromMinor(Number(params.minPrice))) : '',
    maxPrice: params.maxPrice ? String(fromMinor(Number(params.maxPrice))) : '',
  };
}

function commitFilters(draft) {
  return {
    category: draft.category || '',
    brand: draft.brand || '',
    inStockOnly: draft.inStockOnly || '',
    minPrice: toMinor(draft.minPrice) ?? '',
    maxPrice: toMinor(draft.maxPrice) ?? '',
  };
}

/**
 * Every filter the listing has, editing the drawer's draft.
 *
 * Category and brand are single choices — the listing filters on one of each
 * — so they are radio groups, each with an "All" option that clears it. Counts
 * are the server's: the category tree's visible-product counts and the brand
 * facet's. Nothing is counted here.
 */
function FilterPanel({ draft, onChange, appliedCategory, categoryMeta, categoryData, facets, loading }) {
  const categoryOptions = categoryMeta
    ? dedupe([
        ...categoryMeta.breadcrumb.map((crumb) => ({ id: crumb.id, name: crumb.name })),
        { id: appliedCategory, name: categoryMeta.name },
        ...categoryMeta.children.map((child) => ({ id: child.id, name: child.name, child: true })),
      ])
    : (categoryData?.categories ?? []).map((category) => ({
        id: category.id,
        name: category.name,
        count: category.productCount,
      }));

  return (
    <div className="flex flex-col divide-y divide-border-subtle">
      {categoryOptions.length > 0 ? (
        <FilterSection title="Category">
          <RadioList
            name="category"
            label="Category"
            value={draft.category}
            onChange={(category) => onChange({ category })}
            options={[{ id: '', name: 'All categories' }, ...categoryOptions]}
            marker={(option) => option.id && <CategoryInitial name={option.name} active={draft.category === option.id} />}
          />
        </FilterSection>
      ) : (
        loading && (
          <FilterSection title="Category">
            <SkeletonList rows={5} />
          </FilterSection>
        )
      )}

      <FilterSection title="Availability">
        <Checkbox
          label="In stock only"
          checked={draft.inStockOnly}
          onChange={(event) => onChange({ inStockOnly: event.target.checked })}
        />
      </FilterSection>

      {facets?.brands?.length > 0 ? (
        <FilterSection title="Brand">
          <RadioList
            name="brand"
            label="Brand"
            value={draft.brand}
            onChange={(brand) => onChange({ brand })}
            options={[
              { id: '', name: 'All brands' },
              ...facets.brands.map((brand) => ({ id: brand.name, name: brand.name, count: brand.count })),
            ]}
          />
        </FilterSection>
      ) : (
        !facets &&
        loading && (
          <FilterSection title="Brand">
            <SkeletonList rows={4} />
          </FilterSection>
        )
      )}

      <FilterSection
        title="Price"
        aside={
          facets?.priceRange?.min != null && (
            <span className="text-xs font-medium normal-case tracking-normal text-muted tabular-nums">
              {formatMoney(facets.priceRange.min)} – {formatMoney(facets.priceRange.max)}
            </span>
          )
        }
      >
        <div className="flex items-end gap-2">
          <PriceField label="Min" name="min" value={draft.minPrice} onChange={(minPrice) => onChange({ minPrice })} />
          <span aria-hidden="true" className="pb-3 text-muted">
            –
          </span>
          <PriceField label="Max" name="max" value={draft.maxPrice} onChange={(maxPrice) => onChange({ maxPrice })} />
        </div>
      </FilterSection>
    </div>
  );
}

const dedupe = (options) => options.filter((option, index) => options.findIndex((o) => o.id === option.id) === index);

export default ProductList;
