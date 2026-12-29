import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton, SkeletonProductGrid } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductCard } from '@/features/catalog/ProductCard';
import { QuickView } from '@/features/catalog/QuickView';
import { LISTING_GRID as GRID } from '@/features/catalog/listing';
import { storeCollectionPath, storeProductPath, usePublicStoreCollection } from '@/features/stores/usePublicStore';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { StoreFooter, StoreMenu } from '@/features/stores/StoreNav';
import { StoreHeader, StoreNotFound } from '@/pages/StorePage';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  A STORE'S COLLECTION (SaaS S6c) — /store/:slug/collections/:ref
 * ==========================================================================
 *
 * `ref` is the collection's handle (or its id, for one made before handles).
 * The server finds it only among this store's VISIBLE collections and lists
 * its products by the shoppers' rules: a hand-picked collection in the
 * seller's order (or a chosen sort), a category collection newest first. A
 * hidden or unknown collection is one "not found".
 *
 * Drawn in the store's theme, with its menus, like every store page; the
 * quick view leads to the store's own product address.
 */

const SORTS = [
  ['featured', 'Featured'],
  ['newest', 'Newest'],
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
];
const PAGE_SIZE = 24;

export function StoreCollectionPage() {
  const { slug = '', ref = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const asked = searchParams.get('sort');
  const sort = SORTS.some(([value]) => value === asked) ? asked : undefined;
  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const found = usePublicStoreCollection(slug, ref, { sort, page, limit: PAGE_SIZE });
  const [quickView, setQuickView] = useState(null);

  const store = found.data?.store;
  const collection = found.data?.collection;
  useDocumentTitle(collection && store ? `${collection.title} · ${store.name}` : 'Collection');

  // The readable address: the store's current one (S5) and the collection's handle.
  const current = store?.slug;
  const currentRef = collection?.ref;
  useEffect(() => {
    if (!current || !currentRef) return;
    if (current !== slug || currentRef !== ref) {
      const query = searchParams.toString();
      navigate(`${storeCollectionPath(current, currentRef)}${query ? `?${query}` : ''}`, { replace: true });
    }
  }, [current, currentRef, slug, ref, searchParams, navigate]);

  if (found.isPending) {
    return (
      <Container className="flex flex-col gap-6 py-8" aria-label="Loading the collection">
        <Skeleton className="h-10 w-64 rounded-lg" />
        <SkeletonProductGrid />
      </Container>
    );
  }
  if (found.isError && found.error?.code === 'STORE_NOT_FOUND') return <StoreNotFound />;
  if (found.isError && found.error?.status === 404) return <CollectionNotFound slug={slug} />;
  if (found.isError) {
    return (
      <Container className="py-10">
        <div data-testid="store-collection-error">
          <Alert tone="danger" title="Could not load this collection">
            {found.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => found.refetch()}>
              Try again
            </button>
          </Alert>
        </div>
      </Container>
    );
  }

  const { items, pagination, handles } = found.data;
  const sorts = collection.kind === 'CATEGORY' ? SORTS.filter(([value]) => value !== 'featured') : SORTS;
  const shownSort = found.data.sort ?? sorts[0][0];
  const setParam = (changes) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value === '' || value == null || (key === 'page' && value === 1)) next.delete(key);
      else next.set(key, String(value));
    }
    setSearchParams(next);
  };
  const openQuickView = (product) =>
    setQuickView({ product, href: storeProductPath(store.slug, handles[product.id] ?? product.id) });

  return (
    <StoreThemeProvider theme={store.theme} data-testid="store-theme">
      <Container className="flex flex-col gap-8 py-6 sm:py-8">
        <div className="flex flex-col gap-4">
          <StoreHeader store={store} compact />
          <StoreMenu navigation={store.navigation} />
        </div>

        <section aria-labelledby="store-collection-title" className="flex flex-col gap-4" data-testid="store-collection">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <h1
                id="store-collection-title"
                className="font-display text-2xl font-semibold tracking-tight text-ink sm:text-3xl"
                data-testid="store-collection-title"
              >
                {collection.title}
              </h1>
              {collection.description && (
                <p className="mt-2 max-w-2xl whitespace-pre-line text-sm text-muted" data-testid="store-collection-description">
                  {collection.description}
                </p>
              )}
              {pagination && (
                <p className="mt-1 text-sm text-muted" data-testid="store-collection-count">
                  {pagination.total} {pagination.total === 1 ? 'product' : 'products'}
                </p>
              )}
            </div>
            <select
              value={shownSort}
              onChange={(event) => setParam({ sort: event.target.value, page: 1 })}
              aria-label="Sort products"
              className="h-10 rounded-xl border border-border-strong bg-surface px-3 text-sm text-ink"
              data-testid="store-collection-sort"
            >
              {sorts.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          {items.length === 0 ? (
            <p className="rounded-2xl border border-border-subtle bg-surface px-4 py-10 text-center text-sm text-muted" data-testid="store-collection-empty">
              Nothing in this collection is on sale right now.
            </p>
          ) : (
            <ul className={cn(GRID, found.isFetching && 'opacity-60 transition-opacity')} data-testid="store-collection-products">
              {items.map((product) => (
                <li key={product.id}>
                  <ProductCard
                    product={product}
                    layout="commerce"
                    onQuickView={openQuickView}
                    href={storeProductPath(store.slug, handles[product.id] ?? product.id)}
                  />
                </li>
              ))}
            </ul>
          )}

          {pagination && pagination.totalPages > 1 && (
            <nav
              aria-label="Pagination"
              className="flex items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-surface px-3 py-2.5 shadow-soft"
            >
              <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => setParam({ page: pagination.page - 1 })}>
                <span aria-hidden="true">←</span> Previous
              </Button>
              <span className="text-sm font-semibold tabular-nums text-ink-soft">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => setParam({ page: pagination.page + 1 })}>
                Next <span aria-hidden="true">→</span>
              </Button>
            </nav>
          )}
        </section>

        <StoreFooter navigation={store.navigation} storeName={store.name} />
      </Container>
      {quickView && (
        <QuickView product={quickView.product} detailsHref={quickView.href} onClose={() => setQuickView(null)} />
      )}
    </StoreThemeProvider>
  );
}

function CollectionNotFound({ slug }) {
  useDocumentTitle('Collection not found');
  return (
    <Container className="flex flex-col items-center gap-4 py-20 text-center">
      <div data-testid="store-collection-not-found" className="flex flex-col items-center gap-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Collection not found</h1>
        <p className="max-w-md text-sm text-muted">This collection is not available, or the link is wrong.</p>
        <Link to={`/store/${encodeURIComponent(slug)}`}>
          <Button variant="secondary">Back to the store</Button>
        </Link>
      </div>
    </Container>
  );
}

export default StoreCollectionPage;
