import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { QuickView } from '@/features/catalog/QuickView';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { StoreSections } from '@/features/stores/StoreSections';
import { useStoreDraftPreview } from '@/features/stores/useStoreDesign';
import { StoreFooter, StoreMenu } from '@/features/stores/StoreNav';
import { StoreHeader } from '@/pages/StorePage';
import { AboutBody } from '@/pages/StoreInfoPage';

/**
 * ==========================================================================
 *  STORE PREVIEW (SaaS S6b) — /vendor/store/preview
 * ==========================================================================
 *
 * The seller's DRAFT (theme and home page sections), drawn by the same
 * components as the live store page, exactly as shoppers would see it once
 * published. Only the signed-in owner can open it: the data comes from the
 * owner's own preview route (by their token, never cached), so there is no
 * link or token that could show a draft to anyone else.
 *
 * Works before the store is open. Links are drawn but inert here (a closed
 * store answers "not found"); product cards open the marketplace's page.
 *
 * S6c. The draft menus and footer too, and the draft About page below.
 */
export function VendorStorePreview() {
  useDocumentTitle('Store preview');
  const preview = useStoreDraftPreview();
  const disabled = preview.isError && preview.error?.code === 'FEATURE_DISABLED';
  const [quickView, setQuickView] = useState(null);

  return (
    <div data-testid="store-preview-page">
      <div className="border-b border-accent-300 bg-accent-50">
        <Container className="flex flex-wrap items-center justify-between gap-3 py-3">
          <p className="text-sm font-semibold text-ink" data-testid="store-preview-banner">
            Preview — only you can see this. Shoppers see your published design.
            {preview.data?.hasUnpublishedChanges && (
              <span className="ml-2 font-normal text-ink-soft" data-testid="store-preview-unpublished">
                (This draft has changes that are not published.)
              </span>
            )}
          </p>
          <div className="flex flex-wrap gap-4 text-sm font-semibold">
            <Link to="/vendor/store/sections" className="text-brand-700" data-testid="store-preview-edit">
              Edit sections
            </Link>
            <Link to="/vendor/store/design" className="text-brand-700">
              Edit theme
            </Link>
            <Link to="/vendor/store/navigation" className="text-brand-700" data-testid="store-preview-edit-menus">
              Edit menus
            </Link>
            <Link to="/vendor/store/pages" className="text-brand-700">
              Edit About page
            </Link>
          </div>
        </Container>
      </div>

      {preview.isPending && (
        <Container className="flex flex-col gap-6 py-8" aria-label="Loading your preview">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </Container>
      )}

      {disabled && (
        <Container className="py-8" data-testid="store-preview-disabled">
          <Alert tone="info" title="Store design is not switched on yet">
            Your store keeps the marketplace&rsquo;s look for now.
          </Alert>
        </Container>
      )}

      {preview.isError && !disabled && (
        <Container className="py-8" data-testid="store-preview-error">
          <Alert tone="danger" title="Could not load your preview">
            {preview.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => preview.refetch()}>
              Try again
            </button>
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
              <StoreSections
                sections={preview.data.sections}
                slug={preview.data.store.slug}
                onQuickView={(product) => setQuickView(product)}
                preview
              />
            ) : (
              <p
                className="rounded-2xl border border-dashed border-border-strong px-4 py-10 text-center text-sm text-muted"
                data-testid="store-preview-empty"
              >
                No sections in your draft yet. Shoppers see your products under your store&rsquo;s name.{' '}
                <Link to="/vendor/store/sections" className="font-semibold text-brand-700">
                  Add sections
                </Link>
              </p>
            )}
            <p className="text-sm text-muted">
              On your live page, all your products on sale are listed below these sections.
            </p>
            {preview.data.about && (
              <section className="rounded-2xl border border-dashed border-border-strong p-5" data-testid="store-preview-about">
                <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted">Your About page</p>
                <h2 className="mb-3 font-display text-xl font-semibold tracking-tight text-ink">
                  {preview.data.about.heading ?? 'About us'}
                </h2>
                <AboutBody body={preview.data.about.body} />
              </section>
            )}
            <StoreFooter navigation={preview.data.store.navigation} storeName={preview.data.store.name} preview />
          </Container>
          {quickView && <QuickView product={quickView} onClose={() => setQuickView(null)} />}
        </StoreThemeProvider>
      )}
    </div>
  );
}

export default VendorStorePreview;
