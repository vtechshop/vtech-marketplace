import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
import { useSearch, useSearchFacets, useCategoryTree } from '@/features/catalog/useCatalog';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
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

/** The results grid, shared by the list, its skeleton and the suggestions. */
const GRID = 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4';

/** Tailwind's `lg`: where the filters stop being a drawer and become a column. */
const DESKTOP_QUERY = '(min-width: 64rem)';

function subscribeDesktop(callback) {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

const useIsDesktop = () =>
  useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true,
  );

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

  /**
   * The search box is LOCAL state, debounced into the URL.
   *
   * Writing every keystroke straight to the URL would push a history entry per
   * character — the back button would then walk backwards through a half-typed
   * word rather than to the previous page. Debouncing the value means one URL
   * update, one history entry and one request per word (M19).
   */
  const [term, setTerm] = useState(params.q);
  const debouncedTerm = useDebouncedValue(term, 300);

  // The URL stays authoritative: a back/forward navigation or a pasted link
  // updates the box rather than the box fighting it.
  useEffect(() => setTerm(params.q), [params.q]);

  useEffect(() => {
    if (debouncedTerm === params.q) return;
    const next = new URLSearchParams(searchParams);
    if (debouncedTerm) next.set('q', debouncedTerm);
    else next.delete('q');
    next.delete('page');
    setSearchParams(next, { replace: true });
    // `searchParams` is deliberately excluded: including it would re-run this
    // on every unrelated filter change and fight the user's typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedTerm]);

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

  const activeFilters = [
    params.brand && { key: 'brand', label: params.brand },
    params.category && categoryMeta && { key: 'category', label: categoryMeta.name },
    params.inStockOnly && { key: 'inStockOnly', label: 'In stock' },
    params.minPrice && { key: 'minPrice', label: `Over ${formatMoney(Number(params.minPrice))}` },
    params.maxPrice && { key: 'maxPrice', label: `Under ${formatMoney(Number(params.maxPrice))}` },
  ].filter(Boolean);

  const isDesktop = useIsDesktop();
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Growing past `lg` with the drawer open turns it into the column.
  const showDrawer = drawerOpen && !isDesktop;

  /** Which of the total this page shows — read off the page, not calculated from prices. */
  const firstShown = pagination ? (pagination.page - 1) * params.limit + 1 : 0;
  const lastShown = firstShown + products.length - 1;

  const panel = (
    <FilterPanel
      params={params}
      setParam={setParam}
      categoryMeta={categoryMeta}
      categoryData={categoryData}
      facets={facets}
      loading={isPending}
    />
  );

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

      <header className="flex flex-col gap-4 rounded-2xl border border-border-subtle bg-surface p-4 shadow-soft sm:p-5 xl:flex-row xl:items-center xl:justify-between xl:gap-8">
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
          <h1 className="text-[1.625rem] font-semibold leading-tight tracking-tight text-ink sm:text-[1.875rem]">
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

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center xl:shrink-0">
          {/*
            No submit handler and no button: the value is debounced into the URL
            above, so results follow typing without a round trip per keystroke.
            `onSubmit` is still prevented so pressing Enter does not reload.
          */}
          <form
            onSubmit={(event) => event.preventDefault()}
            className="relative min-w-0 sm:flex-1 xl:w-80 xl:flex-none"
          >
            <label htmlFor="catalog-search" className="sr-only">
              Search
            </label>
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              id="catalog-search"
              name="q"
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="Search in products, brands or SKU"
              className="h-11 w-full rounded-xl border border-border-strong bg-surface-muted pl-10 pr-3.5 text-sm text-ink placeholder:text-muted/80 transition-[border-color,box-shadow,background-color] hover:border-ink/30 focus:border-brand-600 focus:bg-surface focus:outline-none focus:ring-4 focus:ring-brand-600/15"
            />
          </form>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-expanded={showDrawer}
              aria-haspopup="dialog"
              className="inline-flex h-11 shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-border-strong bg-surface px-3.5 text-sm font-semibold text-ink transition-colors hover:border-ink/30 hover:bg-surface-muted lg:hidden"
            >
              <FilterIcon className="size-4" />
              Filters
              {activeFilters.length > 0 && (
                <span className="grid size-5 place-items-center rounded-full bg-brand-600 text-[0.6875rem] font-bold text-white tabular-nums">
                  {activeFilters.length}
                </span>
              )}
            </button>

            <label
              htmlFor="catalog-sort"
              className="hidden shrink-0 text-sm font-medium text-muted sm:block"
            >
              Sort by
            </label>
            <select
              id="catalog-sort"
              name="sort"
              aria-label="Sort by"
              value={params.sort}
              onChange={(event) => setParam({ sort: event.target.value })}
              className="field-select h-11 min-w-0 flex-1 cursor-pointer rounded-xl border border-border-strong bg-surface pl-3.5 text-sm font-medium text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15 sm:w-52 sm:flex-none"
            >
              {SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[16.5rem_minmax(0,1fr)] xl:gap-8">
        {isDesktop && (
          <aside aria-label="Filters" className="min-w-0 lg:sticky lg:top-24 lg:self-start">
            {/* Scrolls inside itself when taller than the screen, so the price
                filter at its foot is never held below the fold by the sticking. */}
            <div className="rounded-2xl border border-border-subtle bg-surface shadow-soft lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto">
              <p className="flex items-center gap-2 border-b border-border-subtle px-4 py-3.5 text-sm font-semibold text-ink">
                <FilterIcon className="size-4 text-muted" />
                Filters
              </p>
              {panel}
            </div>
          </aside>
        )}

        <section aria-label="Results" className="flex min-w-0 flex-col gap-5">
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Active</span>
              {activeFilters.map((filter) => (
                <button
                  key={filter.key}
                  type="button"
                  onClick={() => setParam({ [filter.key]: '' })}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 py-1 pl-3 pr-2 text-sm font-semibold text-brand-800 transition-colors hover:border-brand-400"
                  aria-label={`Remove filter ${filter.label}`}
                >
                  {filter.label}
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    className="size-3.5"
                  >
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              ))}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSearchParams(params.q ? { q: params.q } : {})}
              >
                Clear all
              </Button>
            </div>
          )}

          {isPending && <SkeletonProductGrid items={12} className={GRID} />}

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
                    <ProductCard product={product} />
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
                  <ProductCard product={product} />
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
      </div>

      {showDrawer && (
        <FilterDrawer
          onClose={() => setDrawerOpen(false)}
          total={pagination?.total}
          isFetching={isFetching}
        >
          {panel}
        </FilterDrawer>
      )}
    </Container>
  );
}

/**
 * Every filter the listing has, as one panel.
 *
 * The controls and what they do are the page's own — each still writes one
 * URL parameter through `setParam`. Counts are the server's: the category
 * tree's visible-product counts and the brand facet's. Nothing is counted
 * here.
 */
function FilterPanel({ params, setParam, categoryMeta, categoryData, facets, loading }) {
  const browse = !categoryMeta && categoryData?.categories?.length > 0;

  return (
    <div className="flex flex-col divide-y divide-border-subtle">
      {/* Category navigation. Breadcrumb up, children down. */}
      {categoryMeta && (
        <FilterSection title="Category">
          <nav aria-label="Category path" className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted">
            <button
              type="button"
              className="cursor-pointer font-semibold text-brand-700 underline-offset-2 hover:underline"
              onClick={() => setParam({ category: '' })}
            >
              All
            </button>
            {categoryMeta.breadcrumb.map((crumb) => (
              <span key={crumb.id} className="flex items-center gap-1">
                <span aria-hidden="true">/</span>
                <button
                  type="button"
                  className="cursor-pointer font-semibold text-brand-700 underline-offset-2 hover:underline"
                  onClick={() => setParam({ category: crumb.id })}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
          </nav>
          <ul className="flex flex-col gap-0.5">
            <li>
              <span
                aria-current="true"
                className="flex items-center gap-2.5 rounded-lg bg-brand-50 px-2 py-1.5 text-sm font-semibold text-brand-800"
              >
                <CategoryInitial name={categoryMeta.name} active />
                <span className="min-w-0 break-words">{categoryMeta.name}</span>
              </span>
            </li>
            {categoryMeta.children.map((child) => (
              <li key={child.id} className="pl-3">
                <button type="button" onClick={() => setParam({ category: child.id })} className={rowClass(false)}>
                  <CategoryInitial name={child.name} />
                  <span className="min-w-0 flex-1 break-words">{child.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </FilterSection>
      )}

      {browse && (
        <FilterSection title="Browse">
          <ul className="flex flex-col gap-0.5">
            {categoryData.categories.map((category) => (
              <li key={category.id}>
                <button type="button" onClick={() => setParam({ category: category.id })} className={rowClass(false)}>
                  <CategoryInitial name={category.name} />
                  <span className="min-w-0 flex-1 break-words">{category.name}</span>
                  {category.productCount != null && <Count value={category.productCount} />}
                </button>
              </li>
            ))}
          </ul>
        </FilterSection>
      )}

      {!categoryMeta && !browse && loading && (
        <FilterSection title="Browse">
          <SkeletonList rows={5} />
        </FilterSection>
      )}

      <FilterSection title="Availability">
        <Checkbox
          label="In stock only"
          checked={params.inStockOnly}
          onChange={(event) => setParam({ inStockOnly: event.target.checked || '' })}
        />
      </FilterSection>

      {facets?.brands?.length > 0 ? (
        <FilterSection title="Brand">
          <ul className="flex flex-col gap-0.5">
            {facets.brands.map((brand) => {
              const selected = params.brand === brand.name;
              return (
                <li key={brand.name}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setParam({ brand: selected ? '' : brand.name })}
                    className={rowClass(selected)}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'grid size-4 shrink-0 place-items-center rounded border transition-colors',
                        selected ? 'border-brand-600 bg-brand-600 text-white' : 'border-border-strong bg-surface',
                      )}
                    >
                      {selected && (
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" className="size-3">
                          <path d="m5 12.5 4.5 4.5L19 7.5" />
                        </svg>
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{brand.name}</span>
                    <Count value={brand.count} />
                  </button>
                </li>
              );
            })}
          </ul>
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
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const formData = new FormData(event.currentTarget);
            // Rupees in the box, paise on the wire — one conversion, here.
            setParam({
              minPrice: toMinor(formData.get('min')) ?? '',
              maxPrice: toMinor(formData.get('max')) ?? '',
            });
          }}
        >
          <div className="flex items-end gap-2">
            <PriceField label="Min" name="min" defaultValue={params.minPrice ? fromMinor(Number(params.minPrice)) : ''} />
            <span aria-hidden="true" className="pb-3 text-muted">
              –
            </span>
            <PriceField label="Max" name="max" defaultValue={params.maxPrice ? fromMinor(Number(params.maxPrice)) : ''} />
          </div>
          <Button type="submit" size="sm" className="mt-3" fullWidth>
            Apply price
          </Button>
        </form>
      </FilterSection>
    </div>
  );
}

/** One filter row: a category or a brand. */
const rowClass = (selected) =>
  cn(
    'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors',
    selected ? 'bg-brand-50 font-semibold text-brand-800' : 'text-ink-soft hover:bg-surface-muted hover:text-ink',
  );

/** A labelled section of the panel. */
function FilterSection({ title, aside, children }) {
  return (
    <div className="min-w-0 px-4 py-4">
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink">{title}</p>
        {aside}
      </div>
      {children}
    </div>
  );
}

/** A server-provided count, right-aligned in its row. */
function Count({ value }) {
  return (
    <span className="shrink-0 rounded-full bg-surface-muted px-2 py-px text-xs font-medium text-muted tabular-nums">
      {value}
    </span>
  );
}

/** The category's first letter on a small tile — decoration; the name beside it is the label. */
function CategoryInitial({ name, active = false }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-md font-display text-xs font-bold',
        active ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-700',
      )}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** A rupee amount box for the price filter. */
function PriceField({ label, name, defaultValue }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-ink-soft">
        {label}
      </label>
      <div className="relative">
        <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted">
          ₹
        </span>
        <input
          id={id}
          name={name}
          inputMode="decimal"
          defaultValue={defaultValue}
          className="h-10 w-full rounded-lg border border-border-strong bg-surface pl-7 pr-2.5 text-sm text-ink tabular-nums transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        />
      </div>
    </div>
  );
}

function SkeletonList({ rows }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-2.5 py-1">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-5 w-full" />
      ))}
    </div>
  );
}

function FilterIcon({ className }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={className}
    >
      <path d="M4 6h16M7 12h10M10 18h4" />
    </svg>
  );
}

/**
 * The filters on a phone or tablet: the same panel, in a sheet over the page.
 *
 * Choosing a filter applies it at once, exactly as in the column — the sheet
 * stays open so several can be chosen, and the results behind it update.
 * Escape, the backdrop, the close button and the results button all close it,
 * and focus returns to the "Filters" button that opened it.
 */
function FilterDrawer({ onClose, total, isFetching, children }) {
  const titleId = useId();
  const panelRef = useRef(null);
  // The latest `onClose`, so the effect below runs once per opening rather
  // than on every render of the page behind it.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const opener = document.activeElement;
    panelRef.current?.focus();

    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKeyDown);

    // Keep the page behind still while the sheet scrolls.
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close filters"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-ink/40"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex h-full w-[min(22rem,calc(100%-2.5rem))] flex-col bg-surface shadow-lift focus:outline-none"
      >
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h2 id={titleId} className="flex items-center gap-2 font-sans text-base font-semibold text-ink">
            <FilterIcon className="size-4 text-muted" />
            Filters
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="grid size-9 cursor-pointer place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-muted hover:text-ink"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-5">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        <div className="border-t border-border-subtle p-4">
          {/* Never disabled while results refresh: it must always close the sheet. */}
          <Button fullWidth onClick={onClose} aria-busy={isFetching || undefined}>
            {total == null ? 'Show results' : `Show ${total} ${total === 1 ? 'product' : 'products'}`}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default ProductList;
