import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton, SkeletonProductGrid } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { ProductCard } from '@/features/catalog/ProductCard';
import { QuickView } from '@/features/catalog/QuickView';
import { LISTING_GRID as GRID } from '@/features/catalog/listing';
import { storeProductPath, usePublicStore, usePublicStoreProducts } from '@/features/stores/usePublicStore';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { StoreSections } from '@/features/stores/StoreSections';
import { StoreFooter, StoreMenu } from '@/features/stores/StoreNav';
import { sizedImageProps } from '@/lib/imageSize';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  A SELLER'S STORE (SaaS S4a) — /store/:slug
 * ==========================================================================
 *
 * What shoppers see of a PUBLISHED store: its banner, logo, name and
 * description, the contact details the seller chose to show, and its own
 * products (the marketplace search, narrowed on the server to this seller).
 * No sponsored placements here: a store shows its own products only.
 *
 * Any store a shopper may not see answers one 404, shown as one "not found".
 * Product links go to the store's own product address (/store/:slug/products/
 * :handle, S4b; the id when a product has no handle yet); cart and checkout
 * are shared.
 *
 * S6a. Drawn in the store's PUBLISHED theme when it has one (the API sends it
 * only while the store builder is switched on); otherwise the marketplace look.
 *
 * S6b. The store's PUBLISHED home page sections come first when it has any
 * (again only while the builder is on), then all its products, as before.
 * The quick view, from either, wears the store's theme and leads to the
 * store's own product address.
 *
 * S6c. The store's header menu sits under its name and its footer (its own
 * links, then the platform's policy pages) at the bottom, on every store
 * page. `view="catalog"` is /store/:slug/products: every product, without
 * the home page sections (the "All products" menu link).
 */

const SORTS = [
  ['newest', 'Newest'],
  ['price_asc', 'Price: low to high'],
  ['price_desc', 'Price: high to low'],
  ['name_asc', 'Name: A to Z'],
  ['discount', 'Biggest discount'],
];
const PAGE_SIZE = 24;

export function StorePage({ view = 'home' }) {
  const { slug = '' } = useParams();
  const store = usePublicStore(slug);
  useDocumentTitle(store.data?.name ? (view === 'catalog' ? `All products · ${store.data.name}` : store.data.name) : 'Store');
  const navigate = useNavigate();
  const { search } = useLocation();
  const current = store.data?.slug;
  const suffix = view === 'catalog' ? '/products' : '';

  // S5. An address the store gave up still finds it: move to the current one.
  useEffect(() => {
    if (current && current !== slug) navigate(`/store/${encodeURIComponent(current)}${suffix}${search}`, { replace: true });
  }, [current, slug, suffix, search, navigate]);

  if (store.isPending) {
    return (
      <Container className="py-8">
        <div className="flex flex-col gap-6" aria-label="Loading the store">
          <Skeleton className="h-44 w-full rounded-2xl" />
          <Skeleton className="h-8 w-64 rounded-lg" />
          <SkeletonProductGrid />
        </div>
      </Container>
    );
  }

  if (store.isError && store.error?.status === 404) return <StoreNotFound />;

  if (store.isError) {
    return (
      <Container className="py-10">
        <div data-testid="store-public-error">
          <Alert tone="danger" title="Could not load this store">
            {store.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => store.refetch()}>
              Try again
            </button>
          </Alert>
        </div>
      </Container>
    );
  }

  return <StoreFront store={store.data} view={view} />;
}

/** S6c. /store/:slug/products: every product of the store. */
export function StoreCatalogPage() {
  return <StorePage view="catalog" />;
}

export function StoreNotFound() {
  useDocumentTitle('Store not found');
  return (
    <Container
      className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center"
    >
      <div data-testid="store-not-found" className="flex flex-col items-center gap-3">
        <p className="font-display text-7xl font-bold tracking-tight text-brand-600">404</p>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Store not found</h1>
        <p className="max-w-md text-sm text-muted">
          This store does not exist, or is not open right now.
        </p>
        <Link to="/products">
          <Button variant="secondary">Browse all products</Button>
        </Link>
      </div>
    </Container>
  );
}

function StoreFront({ store, view }) {
  const [quickView, setQuickView] = useState(null);
  const openQuickView = (product, handle) =>
    setQuickView({ product, href: storeProductPath(store.slug, handle ?? product.id) });
  const catalog = view === 'catalog';

  return (
    <StoreThemeProvider theme={store.theme} data-testid="store-theme">
      <Container className="flex flex-col gap-8 py-6 sm:py-8">
        <div className="flex flex-col gap-4">
          <StoreHeader store={store} compact={catalog} />
          <StoreMenu navigation={store.navigation} />
        </div>
        {!catalog && <StoreSections sections={store.sections} slug={store.slug} onQuickView={openQuickView} />}
        <StoreProducts store={store} onQuickView={openQuickView} title={catalog ? 'All products' : 'Products'} />
        <StoreFooter navigation={store.navigation} storeName={store.name} />
      </Container>
      {quickView && (
        <QuickView product={quickView.product} detailsHref={quickView.href} onClose={() => setQuickView(null)} />
      )}
    </StoreThemeProvider>
  );
}

/**
 * The store's name and picture. `compact` (S6c, the store's inner pages): just
 * the logo and the name, leading back to the store's home.
 */
export function StoreHeader({ store, compact = false, preview = false }) {
  const [bannerFailed, setBannerFailed] = useState(false);
  const { contact, branding } = store;
  if (compact) {
    const name = (
      <span className="flex items-center gap-3">
        {branding.logo && (
          <img
            {...sizedImageProps(branding.logo.url, { sizes: '48px', fallbackWidth: 96 })}
            alt=""
            className="size-11 shrink-0 rounded-xl border border-border-subtle bg-surface object-contain"
            data-testid="store-public-logo"
          />
        )}
        <span className="font-display text-xl font-semibold tracking-tight text-ink" data-testid="store-public-name">
          {store.name}
        </span>
      </span>
    );
    return (
      <header data-testid="store-public" data-compact="true">
        {preview ? name : <Link to={store.path}>{name}</Link>}
      </header>
    );
  }
  const address = contact.address
    ? [contact.address.line, contact.address.city, contact.address.state, contact.address.pincode]
        .filter(Boolean)
        .join(', ')
    : null;

  return (
    <header data-testid="store-public" className="flex flex-col gap-5">
      {branding.banner && !bannerFailed && (
        <div className="overflow-hidden rounded-2xl border border-border-subtle bg-surface-muted">
          <img
            {...sizedImageProps(branding.banner.url, { sizes: '(min-width: 1280px) 1280px, 100vw', fallbackWidth: 1280 })}
            alt={branding.banner.alt ?? ''}
            onError={() => setBannerFailed(true)}
            className="aspect-[4/1] w-full object-cover"
            data-testid="store-public-banner"
          />
        </div>
      )}
      <div className="flex flex-wrap items-start gap-4">
        {branding.logo && (
          <img
            {...sizedImageProps(branding.logo.url, { sizes: '80px', fallbackWidth: 160 })}
            alt=""
            className="size-16 shrink-0 rounded-2xl border border-border-subtle bg-surface object-contain sm:size-20"
            data-testid="store-public-logo"
          />
        )}
        <div className="min-w-0 flex-1">
          <h1
            className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]"
            data-testid="store-public-name"
          >
            {store.name}
          </h1>
          {store.description && (
            <p className="mt-2 max-w-3xl whitespace-pre-line text-sm text-muted" data-testid="store-public-description">
              {store.description}
            </p>
          )}
          {(contact.email || contact.phone || address) && (
            <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-ink-soft" data-testid="store-public-contact">
              {contact.phone && (
                <li>
                  <a href={`tel:${contact.phone}`} className="font-medium">
                    {contact.phone}
                  </a>
                </li>
              )}
              {contact.email && (
                <li>
                  <a href={`mailto:${contact.email}`} className="font-medium">
                    {contact.email}
                  </a>
                </li>
              )}
              {address && <li>{address}</li>}
            </ul>
          )}
        </div>
      </div>
    </header>
  );
}

export function StoreProducts({ store, onQuickView, title = 'Products' }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const q = searchParams.get('q') ?? '';
  const sort = SORTS.some(([value]) => value === searchParams.get('sort')) ? searchParams.get('sort') : 'newest';
  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const [term, setTerm] = useState(q);

  const products = usePublicStoreProducts(store.slug, { q, sort, page, limit: PAGE_SIZE });
  const items = products.data?.items ?? [];
  const pagination = products.data?.pagination;
  const handles = products.data?.handles ?? {};

  const setParam = (changes) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      if (value === '' || value == null || (key === 'page' && value === 1) || (key === 'sort' && value === 'newest')) {
        next.delete(key);
      } else {
        next.set(key, String(value));
      }
    }
    setSearchParams(next);
  };

  return (
    <section aria-labelledby="store-products-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="store-products-heading" className="text-lg font-semibold text-ink">
          {title}
          {pagination && (
            <span className="ml-2 text-sm font-normal text-muted" data-testid="store-public-count">
              {pagination.total} {pagination.total === 1 ? 'product' : 'products'}
            </span>
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <form
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
              setParam({ q: term.trim(), page: 1 });
            }}
            className="flex items-center gap-2"
          >
            <input
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder={`Search ${store.name}`}
              aria-label={`Search ${store.name}`}
              maxLength={120}
              className="h-10 w-56 rounded-xl border border-border-strong bg-surface px-3.5 text-sm text-ink focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
              data-testid="store-public-search"
            />
            <Button type="submit" variant="secondary" size="sm">
              Search
            </Button>
          </form>
          <select
            value={sort}
            onChange={(event) => setParam({ sort: event.target.value, page: 1 })}
            aria-label="Sort products"
            className="h-10 rounded-xl border border-border-strong bg-surface px-3 text-sm text-ink"
            data-testid="store-public-sort"
          >
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {products.isPending && <SkeletonProductGrid />}

      {products.isError && (
        <Alert tone="danger" title="Could not load the products">
          {products.error.message}
        </Alert>
      )}

      {!products.isPending && !products.isError && items.length === 0 && (
        <p className="rounded-2xl border border-border-subtle bg-surface px-4 py-10 text-center text-sm text-muted" data-testid="store-public-empty">
          {q ? `Nothing in this store matches “${q}”.` : 'This store has no products on sale right now.'}
        </p>
      )}

      {items.length > 0 && (
        <ul className={cn(GRID, products.isFetching && 'opacity-60 transition-opacity')} data-testid="store-public-products">
          {items.map((product) => (
            <li key={product.id}>
              <ProductCard
                product={product}
                layout="commerce"
                onQuickView={(picked) => onQuickView(picked, handles[picked.id])}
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
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onClick={() => setParam({ page: pagination.page - 1 })}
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
            onClick={() => setParam({ page: pagination.page + 1 })}
          >
            Next <span aria-hidden="true">→</span>
          </Button>
        </nav>
      )}
    </section>
  );
}

export default StorePage;
