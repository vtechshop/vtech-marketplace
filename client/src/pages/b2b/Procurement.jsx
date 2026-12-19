import { useMemo } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { SkeletonProductGrid } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { cn } from '@/lib/cn';
import { useMyRfqs, useWholesaleProducts } from '@/features/b2b/useB2B';
import { HomeBanners } from '@/features/banners/HomeBanners';
import { useCategories } from '@/features/catalog/useCatalog';
import { WholesaleProductCard } from '@/features/b2b/WholesaleProductCard';
import { BecomeBusinessBuyer } from '@/features/b2b/BecomeBusinessBuyer';
import { useMyBuyerApplication } from '@/features/b2b/useBusinessBuyerApplication';
import { groupWholesaleCategories } from '@/features/b2b/wholesale';
import { RfqList, RfqRow } from '@/features/b2b/rfq/RfqList';

/**
 * `/b2b` — the wholesale side's home, and its procurement workspace.
 *
 * ONE ROUTE, TWO VIEWS, CHOSEN BY THE URL
 * ---------------------------------------
 * With no `?tab=`, this is B2B home: a sourcing search, the way into a request
 * for quotation, the categories and listings the wholesale catalogue actually
 * holds, and the buyer's most recent requests.
 *
 * With `?tab=`, it is the procurement workspace the buyer works from: every
 * request as ONE list (`?tab=rfqs`) — a request and its quotation are one
 * conversation, so they are one row, filtered by where it stands with
 * `&view=` — and the requests with quotations to compare (`?tab=compare`).
 * Each is a link, so it can be bookmarked, shared and reached with the back
 * button, and the B2B bar's "RFQs & quotations" and "Compare" land on them.
 *
 * The tabs this replaced — quotations, counter-offers, accepted — still
 * resolve: each lands on the list with the filter that answers the same
 * question, so an old bookmark is not a dead end.
 *
 * Every number and list here is a real query: counts are the totals the list
 * endpoints report, categories are the ones wholesale listings are filed in,
 * and nothing about suppliers is shown that the API does not return.
 */

const TABS = [
  { key: 'rfqs', label: 'Requests' },
  { key: 'compare', label: 'Compare' },
];

/** Tabs that became filters of the one list. */
const LEGACY_TABS = { quotations: null, counter: 'negotiating', accepted: 'accepted' };

/** The sequence every wholesale purchase follows here. Numbered because it IS an order. */
const FLOW = [
  { title: 'Find a product', text: 'Wholesale price, MOQ, tiers and lead time.' },
  { title: 'Request a quote', text: 'Your quantity, target price and delivery.' },
  { title: 'Supplier quotes', text: 'A priced quotation for your request.' },
  { title: 'Review', text: 'Compare offers, ask questions.' },
  { title: 'Negotiate', text: 'Counter, accept or decline.' },
  { title: 'B2B order', text: 'The agreed terms become an order.' },
];

export function Procurement() {
  const [searchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const tab = TABS.some((entry) => entry.key === requested) ? requested : null;
  const legacy = Object.hasOwn(LEGACY_TABS, requested ?? '');

  /**
   * The workspace tabs are procurement, not browsing: every one of them reads
   * an endpoint behind `b2b:quote:request`. A browse-only visitor can still
   * type `/b2b?tab=rfqs`, so the guard is here rather than only on the links —
   * and it explains itself instead of bouncing them somewhere they did not ask
   * to go, which would leave the URL disagreeing with the page.
   */
  const { hasPermission } = useAuth();
  const canTransact = hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);
  /**
   * Phase 3. An account with a business buyer application — under review,
   * moved to verification, or withdrawn — keeps its own history, read-only.
   * The server answers those reads (B2B_HISTORY_READ_OWN) and refuses anything new.
   */
  const application = useMyBuyerApplication({
    enabled: Boolean(tab) && !canTransact && hasPermission(PERMISSIONS.B2B_HISTORY_READ_OWN),
  });
  const keepsHistory = Boolean(application.data?.application);

  if (legacy) {
    const view = LEGACY_TABS[requested];
    return <Navigate to={`/b2b?tab=rfqs${view ? `&view=${view}` : ''}`} replace />;
  }
  if (tab) {
    if (canTransact) return <Workspace tab={tab} />;
    if (keepsHistory) return <Workspace tab={tab} readOnly />;
    return <WorkspaceUnavailable />;
  }
  return <B2BHome />;
}

/** Shown when a browse-only account asks for a procurement tab by URL. */
function WorkspaceUnavailable() {
  useDocumentTitle('Procurement');

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">Wholesale Home</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">RFQs &amp; quotations</span>
      </nav>

      <PageHeader
        eyebrow="Wholesale"
        title="Procurement"
        description="Requests for quotation, quotations and negotiations live here."
      />

      <Alert tone="info" title="You need a business buyer account">
        You can browse the wholesale catalogue with this account, but requesting quotes and
        negotiating with suppliers are business buyer features.
      </Alert>

      {/* The way to get one, on this same account. */}
      <BecomeBusinessBuyer />

      <div>
        <Link to="/b2b/products">
          <Button variant="secondary">Browse the wholesale catalogue</Button>
        </Link>
      </div>
    </Container>
  );
}

/* ========================================================================== *
 * B2B home
 * ========================================================================== */

function B2BHome() {
  useDocumentTitle('B2B procurement');

  /**
   * WHO IS LOOKING, AND WHAT THEY MAY ASK FOR.
   *
   * `/b2b` is open to every signed-in account — the mode switch offers it to
   * all of them — but the procurement endpoints below still belong to
   * `b2b:quote:request`. So the privileged queries are switched OFF for a
   * browse-only visitor rather than fired and allowed to 403: an unauthorised
   * request they can do nothing about would render as four broken counters and
   * log a failure on every visit.
   *
   * The server is unchanged and remains the authority. This only stops asking
   * questions whose answer is already known to be "no".
   */
  const { hasPermission } = useAuth();
  const canTransact = hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);

  const rfqs = useMyRfqs({ page: 1, limit: 3 }, { enabled: canTransact });

  const products = useWholesaleProducts({ page: 1, limit: 60 });
  const { data: categories } = useCategories();
  const listings = useMemo(() => products.data?.items ?? [], [products.data]);
  const complete = Boolean(products.data?.pagination) && products.data.pagination.totalPages <= 1;
  const groups = useMemo(() => groupWholesaleCategories(listings, categories), [listings, categories]);

  return (
    <div className="flex flex-col gap-12 pb-4">
      {/* The page heading, for screen readers and the document outline. The
          banners below are images, so nothing visible says where this is. */}
      <h1 className="sr-only">Wholesale home</h1>

      {/*
        The administrator's Wholesale Home banners — the same component and
        behaviour as the retail Home, in the same frame (Home.jsx), showing the
        wholesale (B2B) list rather than the retail one.
      */}
      {/* Edge to edge, as on the retail Home: outside the content column, no page margin beside it. */}
      <div className="-mt-2 -mb-6 flex flex-col gap-4 sm:-mb-8">
        <HomeBanners channel="B2B" />

        {/*
          A browse-only account (a retail customer, a seller, an affiliate) is
          told why there is no "Request a quote" here, and offered the way to
          get it on this same account — the product page's wording and button.
        */}
        {/* The prompt below it keeps the page's content column. */}
        {!canTransact && (
          <Container>
            <div
              className="flex flex-col gap-3 rounded-2xl border border-trade-200 bg-trade-50 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
              data-testid="b2b-business-buyer-prompt"
            >
              <p className="text-sm leading-relaxed text-ink-soft">
                You can browse wholesale listings with this account. Requesting a quote needs a business
                buyer account.
              </p>
              <BecomeBusinessBuyer className="shrink-0 sm:max-w-xs" />
            </div>
          </Container>
        )}
      </div>

      <Container className="flex flex-col gap-12">
        <section aria-labelledby="b2b-flow">
          <h2 id="b2b-flow" className="sr-only">
            How wholesale buying works
          </h2>
          <ol className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {FLOW.map((step, index) => (
              <li key={step.title} className="flex gap-3 rounded-xl border border-trade-200 bg-surface p-3 lg:flex-col lg:gap-2">
                <span
                  aria-hidden="true"
                  className="grid size-7 shrink-0 place-items-center rounded-full bg-trade-900 text-xs font-bold text-white"
                >
                  {index + 1}
                </span>
                <span className="flex flex-col">
                  <span className="text-sm font-semibold text-ink">{step.title}</span>
                  <span className="text-xs leading-relaxed text-muted">{step.text}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>

        <RecentRequests query={rfqs} />

        {groups.length > 0 && (
          <section aria-labelledby="b2b-categories" className="flex flex-col gap-5">
            <SectionHeading
              id="b2b-categories"
              title="Wholesale categories"
              description="Where the wholesale listings are filed, grouped under their parent category."
            />
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {groups.map((group) => (
                <div key={group.id ?? 'top'} className="flex flex-col gap-3 rounded-2xl border border-trade-200 bg-surface p-4">
                  <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-trade-700">{group.name}</h3>
                  <ul className="flex flex-col divide-y divide-trade-100">
                    {group.children.map((child) => (
                      <li key={child.id}>
                        <Link
                          to={`/b2b/products?category=${child.id}`}
                          className="flex items-center justify-between gap-3 py-2 text-sm font-medium text-ink no-underline hover:text-brand-700 hover:no-underline"
                        >
                          <span>{child.name}</span>
                          {complete && (
                            <span className="rounded-full bg-trade-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-trade-800">
                              {child.count} {child.count === 1 ? 'listing' : 'listings'}
                            </span>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        )}

        <section aria-labelledby="b2b-listings" className="flex flex-col gap-5">
          <SectionHeading
            id="b2b-listings"
            title="Wholesale listings"
            description="The newest wholesale listings, with their published terms."
            action={
              <Link
                to="/b2b/products"
                className="inline-flex items-center gap-1 rounded-full border border-trade-300 bg-surface px-4 py-1.5 text-sm font-semibold text-ink no-underline transition-colors hover:border-trade-600 hover:no-underline"
              >
                View all listings <span aria-hidden="true">→</span>
              </Link>
            }
          />
          {products.isPending && <SkeletonProductGrid items={3} label="Loading wholesale listings…" className="sm:grid-cols-2 lg:grid-cols-3" />}
          {products.isError && <LoadError error={products.error} onRetry={products.refetch} />}
          {!products.isPending && !products.isError && listings.length === 0 && (
            <EmptyState title="No wholesale listings yet" description="Suppliers have not published anything for wholesale." />
          )}
          {listings.length > 0 && (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {listings.slice(0, 6).map((product) => (
                <li key={product.id}>
                  <WholesaleProductCard product={product} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-5 rounded-[1.5rem] border border-trade-200 bg-surface p-6 sm:flex-row sm:items-center sm:justify-between sm:p-8">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-trade-700">Bulk purchase</p>
            <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-ink sm:text-2xl">
              Buying several products from one supplier? Put them in one request.
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              An RFQ can carry several lines from the same supplier, each with its own quantity and
              target price. The supplier answers with one quotation you can negotiate line by line.
            </p>
          </div>
          <Link to="/b2b/rfqs/new" className="shrink-0">
            <Button size="lg">Start an RFQ</Button>
          </Link>
        </section>
      </Container>
    </div>
  );
}

function RecentRequests({ query }) {
  const { data, isPending, isError, error, refetch } = query;
  return (
    <section aria-labelledby="b2b-recent" className="flex flex-col gap-4">
      <SectionHeading
        id="b2b-recent"
        title="Your recent requests"
        action={
          <Link to="/b2b?tab=rfqs" className="text-sm font-semibold">
            All requests <span aria-hidden="true">→</span>
          </Link>
        }
      />
      {isPending && <Loading label="Loading your requests…" />}
      {isError && <LoadError error={error} onRetry={refetch} />}
      {data?.items.length === 0 && (
        <p className="rounded-2xl border border-dashed border-trade-300 bg-surface px-5 py-6 text-sm text-muted">
          No requests yet. Find a product in the catalogue and request a quote — the supplier&apos;s
          answer will appear here.
        </p>
      )}
      {data?.items.length > 0 && (
        <ul className="flex flex-col gap-3">
          {data.items.map((row) => (
            <li key={row.id}>
              <RfqRow row={row} audience="BUYER" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SectionHeading({ id, title, description, action }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 id={id} className="text-xl font-semibold tracking-tight text-ink sm:text-2xl">
          {title}
        </h2>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {action}
    </header>
  );
}

/* ========================================================================== *
 * Procurement workspace — the tabs
 * ========================================================================== */

function Workspace({ tab, readOnly = false }) {
  useDocumentTitle('Procurement');

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">Wholesale Home</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">RFQs &amp; quotations</span>
      </nav>

      <PageHeader
        eyebrow="Wholesale"
        title="Procurement"
        description="Every request for quotation and its negotiation, each showing whether it is waiting on you or on the supplier. An accepted quotation becomes a B2B order."
        actions={
          <>
            <Link to="/b2b/orders">
              <Button variant="secondary">Wholesale Orders</Button>
            </Link>
            {!readOnly && (
              <Link to="/b2b/rfqs/new">
                <Button>New request</Button>
              </Link>
            )}
          </>
        }
      />

      {/* Phase 3: history stays readable; the notice says what is needed to buy again. */}
      {readOnly && <BecomeBusinessBuyer />}

      <nav aria-label="Procurement sections" className="scroll-row -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <ul className="flex w-max gap-1 rounded-full border border-trade-200 bg-surface p-1 shadow-soft">
          {TABS.map((entry) => (
            <li key={entry.key}>
              <Link
                to={`/b2b?tab=${entry.key}`}
                aria-current={tab === entry.key ? 'page' : undefined}
                className={cn(
                  'inline-block whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-semibold no-underline transition-colors hover:no-underline',
                  tab === entry.key ? 'bg-trade-900 text-white' : 'text-ink-soft hover:bg-trade-50 hover:text-ink',
                )}
              >
                {entry.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {tab === 'rfqs' && (
        <RfqList
          audience="BUYER"
          emptyAction={
            <Link to="/b2b/products">
              <Button>Find a product to quote</Button>
            </Link>
          }
        />
      )}
      {tab === 'compare' && <CompareList />}
    </Container>
  );
}

/**
 * Requests with quotations to compare. Comparison itself is the existing
 * per-request page (`/b2b/rfqs/:id/compare`); this only finds the requests
 * that have something to compare, from the buyer's most recent fifty.
 */
function CompareList() {
  const { data, isPending, isError, error, refetch } = useMyRfqs({ page: 1, limit: 50 });

  if (isPending) return <Loading label="Loading your requests…" />;
  if (isError) return <LoadError error={error} onRetry={refetch} />;

  const comparable = data.items.filter((rfq) => rfq.quotationCount > 0);

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-2xl text-sm text-muted">
        Put the quotations for one request side by side — totals, lead times and payment terms —
        before you counter or accept.
      </p>
      {comparable.length === 0 ? (
        <EmptyState
          title="Nothing to compare yet"
          description="A request appears here once a supplier has sent a quotation for it."
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {comparable.map((row) => (
            <li key={row.id}>
              <RfqRow row={row} audience="BUYER" />
              <Link to={`/b2b/rfqs/${row.id}/compare`} className="mt-1.5 inline-block text-sm font-semibold">
                Compare quotations for {row.rfqNumber} <span aria-hidden="true">→</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {data.pagination?.totalPages > 1 && (
        <p className="text-xs text-muted">
          Showing requests from your 50 most recent. Older requests are under Requests.
        </p>
      )}
    </div>
  );
}

export function Loading({ label }) {
  return (
    <div className="flex items-center gap-2 py-8 text-sm text-muted">
      <Spinner size="sm" /> {label}
    </div>
  );
}

export function LoadError({ error, onRetry }) {
  return (
    <Alert tone="danger" title="Could not load this">
      <p>{error?.message ?? 'Something went wrong.'}</p>
      {onRetry && (
        <Button variant="secondary" size="sm" className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Alert>
  );
}

export default Procurement;
