import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { SponsoredStrip } from '@/features/ads/SponsoredStrip';
import { SponsoredSpaceArea } from '@/features/spaces/SponsoredSpaceArea';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { SkeletonProductGrid } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductCard } from '@/features/catalog/ProductCard';
import { useSearch, useSearchFacets, useCategoryTree } from '@/features/catalog/useCatalog';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatMoney, toMinor, fromMinor } from '@/lib/money';

/**
 * Product listing with search, filters, sorting and pagination.
 *
 * State lives in the URL, not in component state. That is what makes a filtered
 * page shareable, bookmarkable and survivable across a refresh, and it makes
 * the browser's back button behave the way a shopper expects. The query key in
 * TanStack Query is derived from the same parameters, so navigating back is a
 * cache hit rather than a refetch.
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

  /** One filter option: a chip on a phone, a list row from `lg` up. */
  const optionClass = (selected) =>
    `flex w-full shrink-0 cursor-pointer items-center justify-between gap-3 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-left text-sm transition-colors lg:whitespace-normal lg:rounded-lg lg:border-transparent lg:px-2.5 ${
      selected
        ? 'border-brand-600 bg-brand-600 font-semibold text-white lg:bg-brand-50 lg:text-brand-800'
        : 'border-border-strong bg-surface text-ink-soft hover:bg-surface-muted hover:text-ink lg:bg-transparent'
    }`;

  return (
    <Container className="flex flex-col gap-8">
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

      <header className="flex flex-col gap-5 border-b border-border-subtle pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            {params.q ? `Results for “${params.q}”` : 'All products'}
          </h1>
          {pagination && (
            <p className="mt-1.5 text-sm text-muted tabular-nums">
              {pagination.total} {pagination.total === 1 ? 'product' : 'products'}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end lg:w-auto">
          {/*
            No submit handler and no button: the value is debounced into the URL
            above, so results follow typing without a round trip per keystroke.
            `onSubmit` is still prevented so pressing Enter does not reload.
          */}
          <form onSubmit={(event) => event.preventDefault()} className="min-w-0 sm:flex-1 lg:w-80 lg:flex-none">
            <Input
              label="Search"
              name="q"
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="Product, brand or SKU"
            />
          </form>

          <Select
            label="Sort by"
            name="sort"
            value={params.sort}
            onChange={(event) => setParam({ sort: event.target.value })}
            options={SORT_OPTIONS}
            containerClassName="w-full sm:w-56"
          />
        </div>
      </header>

      <div className="grid gap-8 lg:grid-cols-[15.5rem_minmax(0,1fr)]">
        {/*
          Filters — a column on desktop. On a phone each group is a row of chips
          that scrolls sideways inside itself, so the results are not pushed a
          screen down by a long list of brands.
        */}
        <aside
          aria-label="Filters"
          className="flex min-w-0 flex-col gap-6 lg:sticky lg:top-24 lg:self-start"
        >
          {/* Category navigation. Breadcrumb up, children down. */}
          {categoryMeta && (
            <FilterGroup title="Category">
              <nav
                aria-label="Category path"
                className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted"
              >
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
              <ul className="scroll-row -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:px-0">
                {categoryMeta.children.map((child) => (
                  <li key={child.id} className="shrink-0 lg:shrink">
                    <button
                      type="button"
                      onClick={() => setParam({ category: child.id })}
                      className={optionClass(false)}
                    >
                      {child.name}
                    </button>
                  </li>
                ))}
              </ul>
            </FilterGroup>
          )}

          {!categoryMeta && categoryData?.categories?.length > 0 && (
            <FilterGroup title="Browse">
              <ul className="scroll-row -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:px-0">
                {categoryData.categories.map((category) => (
                  <li key={category.id} className="shrink-0 lg:shrink">
                    <button
                      type="button"
                      onClick={() => setParam({ category: category.id })}
                      className={optionClass(false)}
                    >
                      <span>{category.name}</span>
                      {category.productCount != null && (
                        <span className="text-xs text-muted tabular-nums">{category.productCount}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </FilterGroup>
          )}

          <div className="rounded-xl border border-border-subtle bg-surface-muted px-3.5 py-3">
            <Checkbox
              label="In stock only"
              checked={params.inStockOnly}
              onChange={(event) => setParam({ inStockOnly: event.target.checked || '' })}
            />
          </div>

          {facets?.brands?.length > 0 && (
            <FilterGroup title="Brand">
              <ul className="scroll-row -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:px-0">
                {facets.brands.map((brand) => (
                  <li key={brand.name} className="shrink-0 lg:shrink">
                    <button
                      type="button"
                      onClick={() =>
                        setParam({ brand: params.brand === brand.name ? '' : brand.name })
                      }
                      className={optionClass(params.brand === brand.name)}
                    >
                      <span className="lg:truncate">{brand.name}</span>
                      <span className="text-xs tabular-nums opacity-80">{brand.count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </FilterGroup>
          )}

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
            <p className="mb-2.5 text-xs font-semibold uppercase tracking-[0.08em] text-muted">
              Price {facets?.priceRange?.min != null && (
                <span className="font-medium normal-case tracking-normal">
                  ({formatMoney(facets.priceRange.min)} – {formatMoney(facets.priceRange.max)})
                </span>
              )}
            </p>
            <div className="flex items-end gap-2">
              <Input
                label="Min"
                name="min"
                inputMode="decimal"
                defaultValue={params.minPrice ? fromMinor(Number(params.minPrice)) : ''}
              />
              <Input
                label="Max"
                name="max"
                inputMode="decimal"
                defaultValue={params.maxPrice ? fromMinor(Number(params.maxPrice)) : ''}
              />
            </div>
            <Button type="submit" variant="secondary" size="sm" className="mt-3" fullWidth>
              Apply price
            </Button>
          </form>
        </aside>

        <section className="flex min-w-0 flex-col gap-5">
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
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

          {isPending && (
            <SkeletonProductGrid
              items={12}
              className="gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4"
            />
          )}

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
              <ul className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 xl:grid-cols-4">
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
            <ul
              className={`grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 ${
                isFetching ? 'opacity-60 transition-opacity' : ''
              }`}
            >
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
              className="mt-4 flex items-center justify-between gap-3 border-t border-border-subtle pt-6"
            >
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasPrevPage}
                onClick={() => setParam({ page: pagination.page - 1 }, { resetPage: false })}
              >
                <span aria-hidden="true">←</span> Previous
              </Button>
              <span className="rounded-full bg-surface-muted px-4 py-1.5 text-sm font-semibold tabular-nums text-ink-soft">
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
    </Container>
  );
}

/** A labelled group of filter options. */
function FilterGroup({ title, children }) {
  return (
    <div className="min-w-0">
      <p className="mb-2.5 text-xs font-semibold uppercase tracking-[0.08em] text-muted">{title}</p>
      {children}
    </div>
  );
}

export default ProductList;
