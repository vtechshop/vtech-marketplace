import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { SponsoredSpaceArea } from '@/features/spaces/SponsoredSpaceArea';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { Badge } from '@/components/ui/Badge';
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

  return (
    <Container className="flex flex-col gap-6">
      {/*
        THE RESERVED SPONSORED AREA for this category, above the listing.

        Only on a category page: a space is bought for one category, and the
        unfiltered "All products" view is nobody's category. It renders nothing
        when the month did not sell, and it does not filter, reorder or reduce
        the results below — those are the ordinary catalogue.

        It is the only sponsored surface here: the pay-per-click strip that used
        to sit below it has been retired with that system.
      */}
      {params.category && (
        <SponsoredSpaceArea
          placement="CATEGORY"
          categoryId={params.category}
          className="flex flex-col gap-3"
        />
      )}

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">
            {params.q ? `Results for “${params.q}”` : 'All products'}
          </h1>
          {pagination && (
            <p className="mt-1 text-sm text-muted">
              {pagination.total} {pagination.total === 1 ? 'product' : 'products'}
            </p>
          )}
        </div>

        <Select
          label="Sort by"
          name="sort"
          value={params.sort}
          onChange={(event) => setParam({ sort: event.target.value })}
          options={SORT_OPTIONS}
          containerClassName="w-full sm:w-56"
        />
      </header>

      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        {/* Filters — a plain column on desktop, stacked above the grid on mobile */}
        <aside className="flex flex-col gap-5 lg:sticky lg:top-20 lg:self-start">
          {/*
            No submit handler and no button: the value is debounced into the URL
            above, so results follow typing without a round trip per keystroke.
            `onSubmit` is still prevented so pressing Enter does not reload.
          */}
          <form onSubmit={(event) => event.preventDefault()}>
            <Input
              label="Search"
              name="q"
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="Product, brand or SKU"
            />
          </form>

          {/* Category navigation. Breadcrumb up, children down. */}
          {categoryMeta && (
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
                Category
              </p>
              <nav className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted">
                <button type="button" className="underline" onClick={() => setParam({ category: '' })}>
                  All
                </button>
                {categoryMeta.breadcrumb.map((crumb) => (
                  <span key={crumb.id} className="flex items-center gap-1">
                    <span aria-hidden="true">/</span>
                    <button
                      type="button"
                      className="underline"
                      onClick={() => setParam({ category: crumb.id })}
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))}
              </nav>
              <ul className="flex flex-col gap-1">
                {categoryMeta.children.map((child) => (
                  <li key={child.id}>
                    <button
                      type="button"
                      onClick={() => setParam({ category: child.id })}
                      className="w-full rounded-md px-2 py-1 text-left text-sm text-muted hover:bg-surface-muted"
                    >
                      {child.name}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!categoryMeta && categoryData?.categories?.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
                Browse
              </p>
              <ul className="flex flex-col gap-1">
                {categoryData.categories.map((category) => (
                  <li key={category.id}>
                    <button
                      type="button"
                      onClick={() => setParam({ category: category.id })}
                      className="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-sm text-muted hover:bg-surface-muted"
                    >
                      <span>{category.name}</span>
                      {category.productCount != null && (
                        <span className="text-xs">{category.productCount}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <label className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={params.inStockOnly}
              onChange={(event) => setParam({ inStockOnly: event.target.checked || '' })}
            />
            In stock only
          </label>

          {facets?.brands?.length > 0 && (
            <div>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Brand</p>
              <ul className="flex flex-col gap-1">
                {facets.brands.map((brand) => (
                  <li key={brand.name}>
                    <button
                      type="button"
                      onClick={() =>
                        setParam({ brand: params.brand === brand.name ? '' : brand.name })
                      }
                      className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-sm transition-colors ${
                        params.brand === brand.name
                          ? 'bg-brand-50 font-medium text-brand-700'
                          : 'text-muted hover:bg-surface-muted'
                      }`}
                    >
                      <span className="truncate">{brand.name}</span>
                      <span className="ml-2 text-xs tabular-nums">{brand.count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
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
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
              Price {facets?.priceRange?.min != null && (
                <span className="normal-case">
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
            <Button type="submit" variant="secondary" size="sm" className="mt-2" fullWidth>
              Apply price
            </Button>
          </form>
        </aside>

        <section className="flex flex-col gap-4">
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {activeFilters.map((filter) => (
                <button
                  key={filter.key}
                  type="button"
                  onClick={() => setParam({ [filter.key]: '' })}
                  className="cursor-pointer border-0 bg-transparent p-0"
                  aria-label={`Remove filter ${filter.label}`}
                >
                  <Badge tone="brand">{filter.label} ×</Badge>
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
            <div className="flex items-center gap-2 py-12 text-sm text-muted">
              <Spinner size="sm" /> Loading products…
            </div>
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
            <section className="mt-2 flex flex-col gap-3">
              <h2 className="text-sm font-semibold text-ink">You might like these instead</h2>
              <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
                {suggestions.products.map((product) => (
                  <li key={product.id}>
                    <ProductCard product={product} />
                  </li>
                ))}
              </ul>

              {suggestions.categories?.length > 0 && (
                <div>
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">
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
              className={`grid gap-4 sm:grid-cols-2 xl:grid-cols-3 ${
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
              className="flex items-center justify-between gap-3 border-t border-border-subtle pt-4"
            >
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasPrevPage}
                onClick={() => setParam({ page: pagination.page - 1 }, { resetPage: false })}
              >
                Previous
              </Button>
              <span className="text-sm tabular-nums text-muted">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasNextPage}
                onClick={() => setParam({ page: pagination.page + 1 }, { resetPage: false })}
              >
                Next
              </Button>
            </nav>
          )}
        </section>
      </div>
    </Container>
  );
}

export default ProductList;
