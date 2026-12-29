import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAdminStores } from '@/features/admin/useAdminStores';
import { STORE_STATUS_LABELS, formatDay, statusOf } from '@/features/admin/storeStatus';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  STORES (SaaS S5): Admin -> Platform -> Stores
 * ==========================================================================
 *
 * Every seller's store, searchable by name or address, filtered by status, and
 * a view of the address requests waiting for a decision (oldest first). A row
 * opens the store, where it can be suspended or its request decided.
 *
 * No contact details on this list; the store's own page has them (and reading
 * it is audited). Only while the `stores` switch is on: the server answers 403
 * otherwise, whatever this page shows.
 *
 * The mobile console has the same screen (`mobile/app/admin/stores.tsx`).
 */

const PAGE_SIZE = 25;

export function AdminStores() {
  useDocumentTitle('Stores');
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = params.get('status') ?? '';
  // S6d. Stores whose design shoppers see; stores whose design was removed.
  const design = params.get('design') ?? '';
  const requests = params.get('view') === 'requests';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const [draft, setDraft] = useState(q);

  const stores = useAdminStores({
    q,
    status: requests ? '' : status,
    slugRequest: requests ? 'PENDING' : '',
    design: requests ? '' : design,
    page,
    limit: PAGE_SIZE,
  });
  const items = stores.data?.items ?? [];
  const pagination = stores.data?.pagination;
  const pending = stores.data?.pendingSlugRequests ?? 0;

  const setParam = (changes) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === '' || value == null || (key === 'page' && value === 1)) next.delete(key);
      else next.set(key, String(value));
    }
    setParams(next);
  };

  return (
    <Container className="flex flex-col gap-6">
      <PageHeader
        title="Stores"
        description="Sellers’ stores. Suspend a store, or decide a request to change a live store’s address."
      />

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Which stores">
        <Button
          role="tab"
          aria-selected={!requests}
          size="sm"
          variant={requests ? 'secondary' : 'primary'}
          onClick={() => setParam({ view: '', page: 1 })}
          data-testid="admin-stores-tab-all"
        >
          All stores
        </Button>
        <Button
          role="tab"
          aria-selected={requests}
          size="sm"
          variant={requests ? 'primary' : 'secondary'}
          onClick={() => setParam({ view: 'requests', status: '', page: 1 })}
          data-testid="admin-stores-tab-requests"
        >
          Address requests
          {pending > 0 && (
            <span className="ml-1.5 rounded-full bg-warning/15 px-1.5 text-xs font-semibold text-warning" data-testid="admin-stores-pending">
              {pending}
            </span>
          )}
        </Button>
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
            placeholder="Store name or address"
            aria-label="Search stores"
            maxLength={80}
            data-testid="admin-stores-search"
            className="min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 py-2 text-sm"
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        {!requests && (
          <select
            value={status}
            onChange={(event) => setParam({ status: event.target.value, page: 1 })}
            aria-label="Status"
            data-testid="admin-stores-status"
            className="rounded-xl border border-border bg-surface px-3 py-2 text-sm"
          >
            <option value="">Any status</option>
            {Object.entries(STORE_STATUS_LABELS).map(([value, { label }]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
        {!requests && (
          <select
            value={design}
            onChange={(event) => setParam({ design: event.target.value, page: 1 })}
            aria-label="Design"
            data-testid="admin-stores-design"
            className="rounded-xl border border-border bg-surface px-3 py-2 text-sm"
          >
            <option value="">Any design</option>
            <option value="published">Design published</option>
            <option value="removed">Design removed</option>
          </select>
        )}
      </div>

      {stores.isError && (
        <Alert tone="danger" title="Could not load the stores">
          {stores.error.message}
        </Alert>
      )}

      {stores.isPending ? (
        <div className="flex items-center gap-2 py-12 text-sm text-muted">
          <Spinner size="sm" /> Loading stores…
        </div>
      ) : items.length === 0 && !stores.isError ? (
        <p
          className="rounded-2xl border border-border-subtle bg-surface px-4 py-10 text-center text-sm text-muted"
          data-testid="admin-stores-empty"
        >
          {requests ? 'No address requests are waiting.' : q ? `No store matches “${q}”.` : 'No stores yet.'}
        </p>
      ) : (
        <Card>
          <ul
            className={cn('divide-y divide-border-subtle', stores.isFetching && 'opacity-60 transition-opacity')}
            data-testid="admin-stores-list"
          >
            {items.map((store) => {
              const { label, tone } = statusOf(store.status);
              return (
                <li key={store.id}>
                  <Link
                    to={`/admin/stores/${store.id}`}
                    className="flex flex-col gap-1 px-5 py-4 text-ink no-underline hover:bg-surface-sunken hover:no-underline sm:flex-row sm:items-center sm:justify-between"
                    data-testid="admin-stores-row"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{store.name}</span>
                        <Badge tone={tone}>{label}</Badge>
                        {store.slugRequest?.status === 'PENDING' && <Badge tone="warning">Address request</Badge>}
                        {store.design?.removed && <Badge tone="danger">Design removed</Badge>}
                      </span>
                      <span className="text-sm text-muted">
                        {store.path}
                        {store.slugRequest?.status === 'PENDING' && ` → /store/${store.slugRequest.slug}`}
                      </span>
                    </span>
                    <span className="text-sm text-muted">
                      {store.seller?.businessName ?? 'Seller'}
                      {' · '}
                      {requests ? `asked ${formatDay(store.slugRequest?.requestedAt)}` : `changed ${formatDay(store.updatedAt)}`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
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
    </Container>
  );
}

export default AdminStores;
