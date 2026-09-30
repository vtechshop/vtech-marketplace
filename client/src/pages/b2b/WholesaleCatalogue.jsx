import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Alert } from '@/components/ui/Alert';
import { Skeleton, SkeletonProductGrid } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useWholesaleProducts } from '@/features/b2b/useB2B';
import { useCategories } from '@/features/catalog/useCatalog';
import { WholesaleProductCard } from '@/features/b2b/WholesaleProductCard';
import { WholesaleQuickView } from '@/features/b2b/WholesaleQuickView';
import { groupWholesaleCategories, lowestWholesalePrice } from '@/features/b2b/wholesale';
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
import { LISTING_GRID, useListingSearchTerm } from '@/features/catalog/listing';
import { formatMoney, fromMinor, toMinor } from '@/lib/money';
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
 *
 * LAYOUT
 * ------
 * The retail listing's, from the same shared pieces (`ListingControls`): the
 * results take the page's full width in the retail grid; a toolbar holds the
 * search box, "Filters" with the number in force, and — when there is an order
 * to choose — the sort menu; the filters open in the retail drawer, whose
 * fields edit a draft that only "Apply filters" commits. Each card opens the
 * listing's Quick view, the retail dialog carrying wholesale terms.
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

  /** The search box, debounced into the URL — the retail listing's own behaviour. */
  const [term, setTerm] = useListingSearchTerm(q, searchParams, setSearchParams);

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

  /** The listing in the quick view — `null` while it is closed. */
  const [quickView, setQuickView] = useState(null);

  /**
   * The drawer's DRAFT — `null` while it is closed — exactly as on the retail
   * listing: opening copies the applied filters in, the fields change only
   * this, "Apply filters" writes it to the URL in one step, and closing any
   * other way throws it away.
   */
  const [draft, setDraft] = useState(null);
  const openFilters = () => setDraft(draftFrom(category, refine));
  const closeFilters = () => setDraft(null);
  const applyFilters = () => {
    update(commitFilters(draft));
    setDraft(null);
  };
  const clearFromDrawer = () => {
    clearAll();
    setDraft(NO_FILTERS);
  };

  return (
    <div className="flex flex-col gap-6">
      {/* `-mt-8` meets the B2B bar, as the storefront's hero meets the header. */}
      <section className="-mt-8 border-b border-trade-200 bg-trade-100/70">
        <Container size="wide" className="flex flex-col gap-5 py-8">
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
        </Container>
      </section>

      <Container size="wide" className="flex flex-col gap-6">
        <header className="flex flex-col gap-4 border-b border-border-subtle pb-5 lg:flex-row lg:items-end lg:justify-between lg:gap-8">
          <div className="min-w-0">
            <h2 id="wholesale-results" className="text-xl font-semibold leading-tight tracking-tight text-ink sm:text-2xl">
              {q ? `Results for “${q}”` : categoryName ?? 'All wholesale listings'}
            </h2>
            {pagination ? (
              <p className="mt-1 text-sm tabular-nums text-muted">
                {complete && shown.length !== items.length
                  ? `${shown.length} of ${items.length} listings`
                  : `${pagination.total} ${pagination.total === 1 ? 'listing' : 'listings'}`}
              </p>
            ) : (
              <Skeleton className="mt-2 h-4 w-32" />
            )}
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center lg:shrink-0">
            <ListingSearchField
              id="wholesale-search"
              label="Search wholesale products"
              placeholder="Product name, brand or SKU"
              value={term}
              onChange={setTerm}
              className="sm:flex-1 lg:w-80 lg:flex-none"
            />

            <div className="flex items-center gap-2">
              <FiltersButton count={activeFilters.length} open={draft !== null} onClick={openFilters} />
              {/*
                Sorting is done here, on the loaded listings, so it is offered
                only when every match is loaded — as it always was.
              */}
              {complete && items.length > 1 && (
                <ListingSortSelect
                  id="wholesale-sort"
                  value={refine.sort}
                  onChange={(sort) => update({ sort }, { resetPage: false })}
                  options={SORT_OPTIONS}
                />
              )}
            </div>
          </div>
        </header>

        <ActiveFilterChips
          filters={activeFilters}
          onRemove={(filter) => update({ [filter.key]: '' })}
          onClearAll={clearAll}
        />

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

        <section aria-labelledby="wholesale-results" className="flex min-w-0 flex-col gap-5">
          {isPending && <SkeletonProductGrid items={12} grid={LISTING_GRID} label="Loading wholesale products…" />}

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
              className="py-10"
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
            <ul className={cn(LISTING_GRID, isFetching && 'opacity-60 transition-opacity')}>
              {shown.map((product) => (
                <li key={product.id}>
                  <WholesaleProductCard product={product} onQuickView={setQuickView} quoteAction />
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
                onClick={() => update({ page: page - 1 }, { resetPage: false })}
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
                onClick={() => update({ page: page + 1 }, { resetPage: false })}
              >
                Next <span aria-hidden="true">→</span>
              </Button>
            </nav>
          )}
        </section>
      </Container>

      {quickView && <WholesaleQuickView product={quickView} onClose={() => setQuickView(null)} />}

      {draft && (
        <FilterDrawer
          onClose={closeFilters}
          onApply={applyFilters}
          onClear={clearFromDrawer}
          canClear={activeFilters.length > 0 || JSON.stringify(draft) !== JSON.stringify(NO_FILTERS)}
        >
          <WholesaleFilterPanel
            draft={draft}
            onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
            categoryGroups={categoryGroups}
            countsComplete={countsComplete}
            categoriesLoading={!everything || !categories}
            complete={complete}
            total={pagination?.total}
            brands={brands}
          />
        </FilterDrawer>
      )}
    </div>
  );
}

/**
 * The filters as the drawer edits them — plain values, the price in rupees as
 * typed. `commitFilters` turns it back into the URL parameters the page reads.
 */
const NO_FILTERS = { category: '', ready: false, moq: '', lead: '', brand: '', maxPrice: '' };

function draftFrom(category, refine) {
  return {
    category,
    ready: refine.ready,
    moq: refine.moq,
    lead: refine.lead,
    brand: refine.brand,
    // Paise in the URL, rupees in the box.
    maxPrice: refine.maxPrice ? String(fromMinor(Number(refine.maxPrice))) : '',
  };
}

function commitFilters(draft) {
  return {
    category: draft.category || '',
    ready: draft.ready || '',
    moq: draft.moq || '',
    lead: draft.lead || '',
    brand: draft.brand || '',
    maxPrice: toMinor(draft.maxPrice) ?? '',
  };
}

/**
 * Every filter the wholesale catalogue has, editing the drawer's draft — the
 * same filters it has always had, in the retail drawer's form.
 *
 * Category is the server's filter, over the whole catalogue. Its options are
 * the categories wholesale listings are actually in, named from the category
 * list and grouped under their parent (a heading, not a choice — the listing
 * API filters on a listing's own category). A count shows only when every
 * listing was counted.
 *
 * The rest are applied to the loaded listings, so — as before — they are
 * offered only when every match is on this one page, and the panel says so
 * when it is not.
 */
function WholesaleFilterPanel({ draft, onChange, categoryGroups, countsComplete, categoriesLoading, complete, total, brands }) {
  const categoryOptions = categoryGroups.flatMap((group) => [
    ...(group.id ? [{ heading: true, id: group.id, name: group.name }] : []),
    ...group.children.map((child) => ({
      id: child.id,
      name: child.name,
      count: countsComplete ? child.count : undefined,
      child: Boolean(group.id),
    })),
  ]);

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
        categoriesLoading && (
          <FilterSection title="Category">
            <SkeletonList rows={5} />
          </FilterSection>
        )
      )}

      {complete ? (
        <>
          <FilterSection title="Availability">
            <Checkbox
              label="Ready stock only"
              checked={draft.ready}
              onChange={(event) => onChange({ ready: event.target.checked })}
            />
          </FilterSection>

          <FilterSection title="Minimum order (MOQ)">
            <RadioList
              name="moq"
              label="Minimum order (MOQ)"
              value={draft.moq}
              onChange={(moq) => onChange({ moq })}
              options={MOQ_OPTIONS.map((option) => ({ id: option.value, name: option.label }))}
            />
          </FilterSection>

          <FilterSection title="Lead time">
            <RadioList
              name="lead"
              label="Lead time"
              value={draft.lead}
              onChange={(lead) => onChange({ lead })}
              options={LEAD_OPTIONS.map((option) => ({ id: option.value, name: option.label }))}
            />
          </FilterSection>

          {brands.length > 1 && (
            <FilterSection title="Brand">
              <RadioList
                name="brand"
                label="Brand"
                value={draft.brand}
                onChange={(brand) => onChange({ brand })}
                options={[
                  { id: '', name: 'All brands' },
                  ...brands.map(([name, count]) => ({ id: name, name, count })),
                ]}
              />
            </FilterSection>
          )}

          <FilterSection title="Unit price">
            <PriceField
              label="Max unit price"
              name="maxPrice"
              value={draft.maxPrice}
              onChange={(maxPrice) => onChange({ maxPrice })}
            />
            <p className="mt-1.5 text-xs text-muted">Lowest published price, tiers included</p>
          </FilterSection>
        </>
      ) : (
        total != null && (
          <FilterSection title="More filters">
            <p className="text-sm leading-relaxed text-muted">
              MOQ, lead time, ready stock, brand and price filters work once the results fit on one
              page. Search or pick a category to narrow the {total} listings first.
            </p>
          </FilterSection>
        )
      )}
    </div>
  );
}

export default WholesaleCatalogue;
