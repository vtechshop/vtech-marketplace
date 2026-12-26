import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useFeatureOn, usePlatformFeatures } from '@/features/platform/usePlatformFeatures';
import { usePublicStores } from '@/features/stores/usePublicStore';
import { sizedImageProps } from '@/lib/imageSize';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  THE STORE DIRECTORY (SaaS S4b) — /stores
 * ==========================================================================
 *
 * The open stores, searchable by name. Only while the platform's `stores` AND
 * `storeDirectory` switches are both on; otherwise the API answers 404 and
 * this page says there is nothing here. Lists only what the server lists:
 * open stores of sellers who may sell.
 */

const PAGE_SIZE = 24;

export function StoresDirectory() {
  useDocumentTitle('Stores');
  const flags = usePlatformFeatures();
  const storesOn = useFeatureOn('stores');
  const directoryOn = useFeatureOn('storeDirectory');
  const on = storesOn && directoryOn;
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const sort = params.get('sort') === 'name' ? 'name' : 'newest';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [draft, setDraft] = useState(q);

  const stores = usePublicStores({ q, sort, page, limit: PAGE_SIZE }, { enabled: on });

  const setParam = (changes) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === '' || value == null || (key === 'page' && value === 1)) next.delete(key);
      else next.set(key, String(value));
    }
    setParams(next);
  };

  if (flags.isPending) {
    return (
      <Container className="py-8">
        <Skeleton className="h-8 w-48 rounded-lg" />
      </Container>
    );
  }

  if (!on || (stores.isError && stores.error?.status === 404)) {
    return (
      <Container className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center">
        <div data-testid="stores-directory-off" className="flex flex-col items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">No store list yet</h1>
          <p className="max-w-md text-sm text-muted">The store list is not open right now.</p>
          <Link to="/products">
            <Button variant="secondary">Browse all products</Button>
          </Link>
        </div>
      </Container>
    );
  }

  const items = stores.data?.items ?? [];
  const pagination = stores.data?.pagination;

  return (
    <Container className="flex flex-col gap-6 py-6 sm:py-8">
      <div data-testid="stores-directory" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight text-ink sm:text-3xl">Stores</h1>
          <p className="text-sm text-muted">Shop straight from a seller’s own store.</p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <form
            role="search"
            className="flex flex-1 gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setParam({ q: draft.trim(), page: 1 });
            }}
          >
            <input
              type="search"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Search stores"
              aria-label="Search stores"
              maxLength={80}
              data-testid="stores-directory-search"
              className="min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 py-2 text-sm"
            />
            <Button type="submit" variant="secondary">
              Search
            </Button>
          </form>
          <select
            value={sort}
            onChange={(event) => setParam({ sort: event.target.value === 'name' ? 'name' : '', page: 1 })}
            aria-label="Sort stores"
            data-testid="stores-directory-sort"
            className="rounded-xl border border-border bg-surface px-3 py-2 text-sm"
          >
            <option value="newest">Newest</option>
            <option value="name">Name: A to Z</option>
          </select>
        </div>

        {stores.isPending && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-24 rounded-2xl" />
            ))}
          </div>
        )}

        {stores.isError && (
          <Alert tone="danger" title="Could not load the stores">
            {stores.error.message}
          </Alert>
        )}

        {!stores.isPending && !stores.isError && items.length === 0 && (
          <p
            className="rounded-2xl border border-border-subtle bg-surface px-4 py-10 text-center text-sm text-muted"
            data-testid="stores-directory-empty"
          >
            {q ? `No store matches “${q}”.` : 'No stores are open yet.'}
          </p>
        )}

        {items.length > 0 && (
          <ul
            className={cn('grid gap-4 sm:grid-cols-2 lg:grid-cols-3', stores.isFetching && 'opacity-60 transition-opacity')}
            data-testid="stores-directory-list"
          >
            {items.map((store) => (
              <li key={store.slug}>
                <Link
                  to={store.path}
                  className="flex h-full items-start gap-3 rounded-2xl border border-border-subtle bg-surface p-4 text-ink no-underline shadow-soft transition-colors hover:border-brand-400 hover:no-underline"
                  data-testid="stores-directory-item"
                >
                  {store.logo ? (
                    <img
                      {...sizedImageProps(store.logo.url, { sizes: '48px', fallbackWidth: 96 })}
                      alt=""
                      className="size-12 shrink-0 rounded-xl object-cover"
                      loading="lazy"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-lg font-bold text-brand-700"
                    >
                      {store.name.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-col gap-1">
                    <span className="truncate font-semibold">{store.name}</span>
                    {store.description && <span className="line-clamp-2 text-sm text-muted">{store.description}</span>}
                  </span>
                </Link>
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
      </div>
    </Container>
  );
}

export default StoresDirectory;
