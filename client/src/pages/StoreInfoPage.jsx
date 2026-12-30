import { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { usePublicStorePage } from '@/features/stores/usePublicStore';
import { StoreThemeProvider } from '@/features/stores/StoreThemeProvider';
import { StoreFooter, StoreMenu } from '@/features/stores/StoreNav';
import { RichText } from '@/features/stores/RichText';
import { StoreHeader, StoreNotFound } from '@/pages/StorePage';

/**
 * ==========================================================================
 *  A STORE'S ABOUT AND CONTACT PAGES (SaaS S6c) — /store/:slug/pages/:page
 * ==========================================================================
 *
 * About is what the seller wrote and PUBLISHED, drawn safely (RichText: a few
 * marks, never HTML). Contact is the store's own contact details, the
 * address only when the store shows it. Returns, shipping and refunds are not
 * store pages: the footer links to the platform's policies, which govern
 * every order.
 */

const TITLES = { about: 'About us', contact: 'Contact' };

export function StoreInfoPage() {
  const { slug = '', page = '' } = useParams();
  const navigate = useNavigate();
  const known = Object.hasOwn(TITLES, page);
  const found = usePublicStorePage(slug, known ? page : '');
  const store = found.data?.store;
  useDocumentTitle(store ? `${TITLES[page]} · ${store.name}` : (TITLES[page] ?? 'Page'));

  const current = store?.slug;
  useEffect(() => {
    if (current && current !== slug) navigate(`/store/${encodeURIComponent(current)}/pages/${page}`, { replace: true });
  }, [current, slug, page, navigate]);

  if (!known) return <PageNotFound slug={slug} />;
  if (found.isPending) {
    return (
      <Container className="flex flex-col gap-4 py-8" aria-label="Loading the page">
        <Skeleton className="h-10 w-64 rounded-lg" />
        <Skeleton className="h-40 w-full rounded-2xl" />
      </Container>
    );
  }
  if (found.isError && found.error?.code === 'STORE_NOT_FOUND') return <StoreNotFound />;
  if (found.isError && found.error?.status === 404) return <PageNotFound slug={slug} />;
  if (found.isError) {
    return (
      <Container className="py-10">
        <div data-testid="store-page-error">
          <Alert tone="danger" title="Could not load this page">
            {found.error.message}{' '}
            <button type="button" className="font-semibold underline" onClick={() => found.refetch()}>
              Try again
            </button>
          </Alert>
        </div>
      </Container>
    );
  }

  const content = found.data.page;
  return (
    <StoreThemeProvider theme={store.theme} data-testid="store-theme">
      <Container className="flex flex-col gap-8 py-6 sm:py-8">
        <div className="flex flex-col gap-4">
          <StoreHeader store={store} compact />
          <StoreMenu navigation={store.navigation} />
        </div>
        <article className="max-w-3xl" data-testid={`store-page-${content.key}`}>
          <h1 className="mb-4 font-display text-2xl font-semibold tracking-tight text-ink sm:text-3xl" data-testid="store-page-title">
            {content.key === 'about' ? (content.heading ?? TITLES.about) : TITLES.contact}
          </h1>
          {content.key === 'about' ? <AboutBody body={content.body} /> : <ContactBody page={content} />}
        </article>
        <StoreFooter navigation={store.navigation} storeName={store.name} />
      </Container>
    </StoreThemeProvider>
  );
}

/** The About text, drawn as text (shared with the owner's preview). */
export function AboutBody({ body }) {
  return (
    <div data-testid="store-page-body">
      <RichText text={body} className="flex flex-col gap-3 text-[0.9375rem] leading-relaxed text-ink-soft" />
    </div>
  );
}

function ContactBody({ page }) {
  return (
    <dl className="grid max-w-md grid-cols-[auto,1fr] gap-x-6 gap-y-3 text-[0.9375rem]" data-testid="store-page-contact-details">
      {page.phone && (
        <>
          <dt className="font-semibold text-ink">Phone</dt>
          <dd>
            <a href={`tel:${page.phone}`} className="font-medium text-brand-700">
              {page.phone}
            </a>
          </dd>
        </>
      )}
      {page.email && (
        <>
          <dt className="font-semibold text-ink">Email</dt>
          <dd>
            <a href={`mailto:${page.email}`} className="font-medium text-brand-700">
              {page.email}
            </a>
          </dd>
        </>
      )}
      {page.address && (
        <>
          <dt className="font-semibold text-ink">Address</dt>
          <dd className="text-ink-soft">{page.address}</dd>
        </>
      )}
    </dl>
  );
}

function PageNotFound({ slug }) {
  useDocumentTitle('Page not found');
  return (
    <Container className="flex flex-col items-center gap-4 py-20 text-center">
      <div data-testid="store-page-not-found" className="flex flex-col items-center gap-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Page not found</h1>
        <p className="max-w-md text-sm text-muted">This store has no such page right now.</p>
        <Link to={`/store/${encodeURIComponent(slug)}`}>
          <Button variant="secondary">Back to the store</Button>
        </Link>
      </div>
    </Container>
  );
}

export default StoreInfoPage;
