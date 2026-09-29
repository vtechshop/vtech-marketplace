import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { SkeletonProductGrid } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useWholesaleProducts } from '@/features/b2b/useB2B';
import { useCategories } from '@/features/catalog/useCatalog';
import { WholesaleProductCard } from '@/features/b2b/WholesaleProductCard';
import { groupWholesaleCategories, lowestWholesalePrice } from '@/features/b2b/wholesale';
import { formatMoney, toMinor } from '@/lib/money';
import { cn } from '@/lib/cn';

/**
 * The wholesale catalogue — where a B2B buyer finds what to request a quote for.
 *
 * Everything listed is what the SERVER decided a B2B buyer may see: offered on
 * the wholesale channel, published, and from a supplier still allowed to sell.
 * The retail storefront never shows these terms, and this page never shows
 * retail prices — the server withholds them.
 *
 * TWO KINDS OF FILTER, AND WHY
 * ----------------------------
 * The wholesale listing API narrows by search term (name, brand or SKU), by a
 * listing's own category and by supplier. Those go to the server and work over
 * the whole catalogue, page by page.
 *
 * Ready stock, MOQ, lead time, brand, price and sort order are not API
 * filters. They are applied here, to the listings already loaded — and they
 * are OFFERED only when every listing that matches the server-side filters is
 * on this one page (up to 60), so they can never quietly miss a listing on a
 * page that was not loaded. When there are more, the page says so and asks for
 * a narrower search or category first. No filter here ever claims more than it
 * did.
 *
 * The URL holds every choice, so a result is shareable and survives a reload.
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

/** Missing terms sort last, never first — "not stated" is not "zero". */
const byNumber = (pick, direction = 1) => (a, b) => {
  const x = pick(a);
  const y = pick(b);
  if (x == null && y == null) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  return (x - y) * direction;
};

const SORTERS = {
  price_asc: byNumber((p) => lowestWholesalePrice(p.b2b)),
  price_desc: byNumber((p) => lowestWholesalePrice(p.b2b), -1),
  moq_asc: byNumber((p) => p.b2b?.moq),
  lead_asc: byNumber((p) => p.b2b?.leadTimeDays),
};

export function WholesaleCatalogue() {
  useDocumentTitle('Wholesale catalogue');

  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') ?? '';
  const seller = searchParams.get('seller') ?? '';
  const category = searchParams.get('category') ?? '';
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const refine = {
    ready: searchParams.get('ready') === 'true',
    moq: searchParams.get('moq') ?? '',
    lead: searchParams.get('lead') ?? '',
    brand: searchParams.get('brand') ?? '',
    maxPrice: searchParams.get('maxPrice') ?? '',
    sort: searchParams.get('sort') ?? '',
  };

  const [term, setTerm] = useState(q);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const { data, isPending, isError, error, refetch, isFetching } = useWholesaleProducts({
    q,
    seller,
    category,
    page,
    limit: PAGE_SIZE,
  });
  // The whole wholesale catalogue's first page, for the category list — the
  // same query the procurement home makes, so it is usually already cached.
  const { data: everything } = useWholesaleProducts({ page: 1, limit: PAGE_SIZE });
  const { data: categories } = useCategories();

  const items = useMemo(() => data?.items ?? [], [data]);
  const pagination = data?.pagination;
  const complete = Boolean(pagination) && pagination.totalPages <= 1;

  const categoryGroups = useMemo(
    () => groupWholesaleCategories(everything?.items, categories),
    [everything, categories],
  );
  const countsComplete = Boolean(everything?.pagination) && everything.pagination.totalPages <= 1;
  const categoryName = categories?.find((entry) => entry.id === category)?.name;

  const brands = useMemo(() => {
    const counts = new Map();
    for (const product of items) {
      if (product.brand) counts.set(product.brand, (counts.get(product.brand) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [items]);

  const shown = useMemo(() => {
    if (!complete) return items;
    const maxPriceMinor = refine.maxPrice ? Number(refine.maxPrice) : null;
    const filtered = items.filter((product) => {
      const b2b = product.b2b ?? {};
      if (refine.ready && !b2b.readyStock) return false;
      if (refine.moq && !(b2b.moq != null && b2b.moq <= Number(refine.moq))) return false;
      if (refine.lead && !(b2b.leadTimeDays != null && b2b.leadTimeDays <= Number(refine.lead))) return false;
      if (refine.brand && product.brand !== refine.brand) return false;
      if (maxPriceMinor != null) {
        const price = lowestWholesalePrice(b2b);
        if (price == null || price > maxPriceMinor) return false;
      }
      return true;
    });
    return SORTERS[refine.sort] ? [...filtered].sort(SORTERS[refine.sort]) : filtered;
  }, [items, complete, refine.ready, refine.moq, refine.lead, refine.brand, refine.maxPrice, refine.sort]);

  const update = (patch, { resetPage = true } = {}) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || value == null || value === false) next.delete(key);
      else next.set(key, String(value));
    }
    if (resetPage) next.delete('page');
    setSearchParams(next);
  };

  const activeFilters = [
    category && { key: 'category', label: categoryName ?? 'Category' },
    seller && { key: 'seller', label: 'One supplier' },
    complete && refine.ready && { key: 'ready', label: 'Ready stock' },
    complete && refine.moq && { key: 'moq', label: `MOQ up to ${refine.moq}` },
    complete && refine.lead && { key: 'lead', label: `Lead time ≤ ${refine.lead} days` },
    complete && refine.brand && { key: 'brand', label: refine.brand },
    complete && refine.maxPrice && { key: 'maxPrice', label: `Up to ${formatMoney(Number(refine.maxPrice))}` },
  ].filter(Boolean);

  const clearAll = () => setSearchParams(q ? { q } : {});

  return (
    <div className="flex flex-col gap-8">
      {/* `-mt-8` meets the B2B bar, as the storefront's hero meets the header. */}
      <section className="-mt-8 border-b border-trade-200 bg-trade-100/70">
        <Container className="flex flex-col gap-5 py-8">
          <nav aria-label="Breadcrumb" className="text-sm text-muted">
            <Link to="/b2b">Wholesale Home</Link>
            <span aria-hidden="true"> / </span>
            <span className="text-ink">Wholesale catalogue</span>
          </nav>

          <div className="flex flex-col gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-trade-700">Source in bulk</p>
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
              Wholesale catalogue
            </h1>
            <p className="max-w-2xl text-[0.9375rem] leading-relaxed text-ink-soft">
              Published wholesale terms from suppliers — unit price, minimum order, volume tiers and
              lead time. Request a quote to negotiate the price you pay.
            </p>
          </div>

          <form
            role="search"
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              update({ q: term.trim() });
            }}
          >
            <Input
              label="Search wholesale products"
              containerClassName="min-w-0 flex-1 basis-64"
              placeholder="Product name, brand or SKU"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
            <Button type="submit">Search</Button>
            {q && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setTerm('');
                  update({ q: '' });
                }}
              >
                Clear
              </Button>
            )}
          </form>
        </Container>
      </section>

      <Container className="grid gap-8 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <aside aria-label="Filters" className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-24 lg:self-start">
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="wholesale-filters"
            onClick={() => setFiltersOpen((open) => !open)}
            className="inline-flex h-10 cursor-pointer items-center justify-between rounded-full border border-trade-200 bg-surface px-4 text-sm font-semibold text-ink lg:hidden"
          >
            <span>
              Filters{activeFilters.length > 0 && ` (${activeFilters.length})`}
            </span>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={cn('size-4 transition-transform', filtersOpen && 'rotate-180')}>
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          <div
            id="wholesale-filters"
            className={cn(
              'flex-col gap-6 rounded-2xl border border-trade-200 bg-surface p-4 lg:flex',
              filtersOpen ? 'flex' : 'hidden',
            )}
          >
            {categoryGroups.length > 0 && (
              <FilterGroup title="Category">
                <ul className="flex flex-col gap-3">
                  <li>
                    <FilterOption selected={!category} onClick={() => update({ category: '' })}>
                      All categories
                    </FilterOption>
                  </li>
                  {categoryGroups.map((group) => (
                    <li key={group.id ?? 'top'} className="flex flex-col gap-0.5">
                      <p className="px-2.5 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-trade-700">
                        {group.name}
                      </p>
                      <ul className="flex flex-col gap-0.5 border-l border-trade-200 pl-2">
                        {group.children.map((child) => (
                          <li key={child.id}>
                            <FilterOption
                              selected={category === child.id}
                              onClick={() => update({ category: category === child.id ? '' : child.id })}
                            >
                              <span>{child.name}</span>
                              {countsComplete && <span className="text-xs tabular-nums text-muted">{child.count}</span>}
                            </FilterOption>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </FilterGroup>
            )}

            {complete ? (
              <>
                <Checkbox
                  label="Ready stock only"
                  checked={refine.ready}
                  onChange={(event) => update({ ready: event.target.checked }, { resetPage: false })}
                />
                <Select
                  label="Minimum order (MOQ)"
                  value={refine.moq}
                  onChange={(event) => update({ moq: event.target.value }, { resetPage: false })}
                  options={MOQ_OPTIONS}
                />
                <Select
                  label="Lead time"
                  value={refine.lead}
                  onChange={(event) => update({ lead: event.target.value }, { resetPage: false })}
                  options={LEAD_OPTIONS}
                />
                {brands.length > 1 && (
                  <Select
                    label="Brand"
                    value={refine.brand}
                    onChange={(event) => update({ brand: event.target.value }, { resetPage: false })}
                    options={[
                      { value: '', label: 'All brands' },
                      ...brands.map(([name, count]) => ({ value: name, label: `${name} (${count})` })),
                    ]}
                  />
                )}
                <form
                  key={refine.maxPrice}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const value = new FormData(event.currentTarget).get('maxPrice');
                    update({ maxPrice: toMinor(value) ?? '' }, { resetPage: false });
                  }}
                  className="flex flex-col gap-2"
                >
                  <Input
                    label="Max unit price (₹)"
                    name="maxPrice"
                    inputMode="decimal"
                    hint="Lowest published price, tiers included"
                    defaultValue={refine.maxPrice ? String(Number(refine.maxPrice) / 100) : ''}
                  />
                  <Button type="submit" variant="secondary" size="sm">
                    Apply price
                  </Button>
                </form>
              </>
            ) : (
              pagination && (
                <p className="text-sm leading-relaxed text-muted">
                  MOQ, lead time, ready stock, brand and price filters work once the results fit on
                  one page. Search or pick a category to narrow the {pagination.total} listings first.
                </p>
              )
            )}
          </div>
        </aside>

        <section aria-labelledby="wholesale-results" className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="wholesale-results" className="text-lg font-semibold text-ink">
                {q ? `Results for “${q}”` : categoryName ?? 'All wholesale listings'}
              </h2>
              {pagination && (
                <p className="text-sm tabular-nums text-muted">
                  {complete && shown.length !== items.length
                    ? `${shown.length} of ${items.length} listings`
                    : `${pagination.total} ${pagination.total === 1 ? 'listing' : 'listings'}`}
                </p>
              )}
            </div>
            {complete && items.length > 1 && (
              <Select
                label="Sort by"
                value={refine.sort}
                onChange={(event) => update({ sort: event.target.value }, { resetPage: false })}
                options={SORT_OPTIONS}
                containerClassName="w-full sm:w-64"
              />
            )}
          </div>

          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {activeFilters.map((filter) => (
                <button
                  key={filter.key}
                  type="button"
                  onClick={() => update({ [filter.key]: '' })}
                  aria-label={`Remove filter ${filter.label}`}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-trade-300 bg-trade-100 py-1 pl-3 pr-2 text-sm font-semibold text-trade-900 transition-colors hover:border-trade-600"
                >
                  {filter.label}
                  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="size-3.5">
                    <path d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              ))}
              <Button variant="ghost" size="sm" onClick={clearAll}>
                Clear all
              </Button>
            </div>
          )}

          {seller && (
            <Alert tone="info">
              Showing one supplier&apos;s wholesale listings.{' '}
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 font-semibold underline underline-offset-2"
                onClick={() => update({ seller: '' })}
              >
                Show all suppliers
              </button>
            </Alert>
          )}

          {isPending && <SkeletonProductGrid items={6} label="Loading wholesale products…" className="sm:grid-cols-2 xl:grid-cols-3" />}

          {isError && (
            <Alert tone="danger" title="Could not load the wholesale catalogue">
              <p>{error.message}</p>
              <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && shown.length === 0 && (
            <EmptyState
              title="No wholesale products found"
              description={
                items.length > 0
                  ? 'None of these listings match the filters you chose.'
                  : q
                    ? `Nothing offered for wholesale matches “${q}”.`
                    : 'No products are offered for wholesale yet.'
              }
              action={
                activeFilters.length > 0 || q ? (
                  <Button variant="secondary" onClick={() => setSearchParams({})}>
                    Clear search and filters
                  </Button>
                ) : (
                  <Link to="/b2b">
                    <Button variant="secondary">Back to Wholesale Home</Button>
                  </Link>
                )
              }
            />
          )}

          {shown.length > 0 && (
            <ul
              className={cn(
                'grid gap-4 sm:grid-cols-2 xl:grid-cols-3',
                isFetching && 'opacity-60 transition-opacity',
              )}
            >
              {shown.map((product) => (
                <li key={product.id}>
                  <WholesaleProductCard product={product} />
                </li>
              ))}
            </ul>
          )}

          {pagination && pagination.totalPages > 1 && (
            <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasPrevPage}
                onClick={() => update({ page: page - 1 }, { resetPage: false })}
              >
                Previous
              </Button>
              <span className="rounded-full bg-surface px-4 py-1.5 text-sm font-semibold tabular-nums text-ink-soft shadow-soft">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={!pagination.hasNextPage}
                onClick={() => update({ page: page + 1 }, { resetPage: false })}
              >
                Next
              </Button>
            </nav>
          )}
        </section>
      </Container>
    </div>
  );
}

function FilterGroup({ title, children }) {
  return (
    <div className="min-w-0">
      <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-muted">{title}</p>
      {children}
    </div>
  );
}

function FilterOption({ selected, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        'flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors',
        selected ? 'bg-trade-100 font-semibold text-trade-900' : 'text-ink-soft hover:bg-trade-50 hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

export default WholesaleCatalogue;
