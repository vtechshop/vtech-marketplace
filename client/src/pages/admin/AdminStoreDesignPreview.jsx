import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { cn } from '@/lib/cn';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { StoreSections } from '@/features/stores/StoreSections';
import { StoreFooter, StoreMenu } from '@/features/stores/StoreNav';
import { useAdminStoreDesign, useAdminStoreDesignPreview } from '@/features/admin/useAdminStores';
import { formatDay } from '@/features/admin/storeStatus';
import { StoreHeader } from '@/pages/StorePage';
import { AboutBody } from '@/pages/StoreInfoPage';

/**
 * ==========================================================================
 *  A STORE'S DESIGN AS SHOPPERS SEE IT (SaaS S6d) — /admin/stores/:id/design
 * ==========================================================================
 *
 * For administrators: the published design, the seller's draft, or a kept
 * revision (?view=published|draft|revision&version=N), drawn by the same
 * components as the live store page. Links and product cards do nothing
 * here. Read-only, and every read is audited by the server.
 */

const TABS = [
  { view: 'published', label: 'Published' },
  { view: 'draft', label: 'Seller’s draft' },
];

export function AdminStoreDesignPreview() {
  const { storeId } = useParams();
  const [params, setParams] = useSearchParams();
  const view = ['published', 'draft', 'revision'].includes(params.get('view')) ? params.get('view') : 'published';
  const version = view === 'revision' ? Number(params.get('version')) || null : null;
  const design = useAdminStoreDesign(storeId);
  const preview = useAdminStoreDesignPreview(storeId, { view, version });
  const name = design.data?.store?.name ?? 'Store';
  useDocumentTitle(`${name} design`);

  const show = (next, nextVersion) =>
    setParams(next === 'revision' ? { view: next, version: String(nextVersion) } : next === 'published' ? {} : { view: next });
  const notFound = preview.isError && preview.error?.status === 404;

  return (
    <div data-testid="admin-design-preview">
      <div className="border-b border-accent-300 bg-accent-50">
        <Container className="flex flex-col gap-3 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold text-ink" data-testid="admin-design-preview-banner">
              {name}: {view === 'draft' ? 'the seller’s draft' : view === 'revision' ? `version ${version}` : 'what shoppers see'}.
              Read-only.
            </p>
            <Link to={`/admin/stores/${storeId}`} className="text-sm font-semibold text-brand-700">
              ← Back to the store
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Which design">
            {TABS.map((tab) => (
              <button
                key={tab.view}
                type="button"
                role="tab"
                aria-selected={view === tab.view}
                onClick={() => show(tab.view)}
                data-testid={`admin-design-preview-tab-${tab.view}`}
                className={cn(
                  'rounded-full border px-3 py-1 text-sm font-semibold',
                  view === tab.view ? 'border-ink bg-ink text-white' : 'border-border bg-surface text-ink',
                )}
              >
                {tab.label}
              </button>
            ))}
            {design.data?.revisions?.length > 0 && (
              <select
                value={view === 'revision' ? String(version) : ''}
                onChange={(event) => event.target.value && show('revision', event.target.value)}
                aria-label="A published version"
                data-testid="admin-design-preview-revision"
                className="rounded-xl border border-border bg-surface px-3 py-1.5 text-sm"
              >
                <option value="">An earlier version…</option>
                {design.data.revisions.map((revision) => (
                  <option key={revision.version} value={revision.version}>
                    Version {revision.version}, {formatDay(revision.publishedAt)}
                    {revision.live ? ' (live)' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
          {preview.data?.removal && (
            <p className="text-sm text-ink" data-testid="admin-design-preview-removal">
              The published design was removed on {formatDay(preview.data.removal.at)}: {preview.data.removal.reason}
            </p>
          )}
        </Container>
      </div>

      {preview.isPending && (
        <Container className="flex flex-col gap-6 py-8" aria-label="Loading the design">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </Container>
      )}

      {notFound && (
        <Container className="py-8">
          <Alert tone="info" title="Nothing to show" data-testid="admin-design-preview-not-found">
            {preview.error.message}
          </Alert>
        </Container>
      )}

      {preview.isError && !notFound && (
        <Container className="py-8">
          <Alert tone="danger" title="Could not load the design" data-testid="admin-design-preview-error">
            {preview.error.message}
          </Alert>
        </Container>
      )}

      {preview.isSuccess && (
        <StoreThemeProvider theme={preview.data.store.theme} data-testid="store-theme">
          <Container className="flex flex-col gap-8 py-6 sm:py-8">
            <div className="flex flex-col gap-4">
              <StoreHeader store={preview.data.store} />
              <StoreMenu navigation={preview.data.store.navigation} preview />
            </div>
            {preview.data.sections.length ? (
              <StoreSections sections={preview.data.sections} slug={preview.data.store.slug} preview />
            ) : (
              <p
                className="rounded-2xl border border-dashed border-border-strong px-4 py-10 text-center text-sm text-muted"
                data-testid="admin-design-preview-empty"
              >
                No sections: shoppers see the store&rsquo;s products under its name.
              </p>
            )}
            {preview.data.about && (
              <section className="rounded-2xl border border-dashed border-border-strong p-5" data-testid="admin-design-preview-about">
                <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted">About page</p>
                <h2 className="mb-3 font-display text-xl font-semibold tracking-tight text-ink">
                  {preview.data.about.heading ?? 'About us'}
                </h2>
                <AboutBody body={preview.data.about.body} />
              </section>
            )}
            <StoreFooter navigation={preview.data.store.navigation} storeName={preview.data.store.name} preview />
          </Container>
        </StoreThemeProvider>
      )}
    </div>
  );
}

export default AdminStoreDesignPreview;
