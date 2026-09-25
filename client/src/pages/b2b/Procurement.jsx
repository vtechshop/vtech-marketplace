import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { PageHeader } from '@/components/ui/PageHeader';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { SkeletonProductGrid } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { useMyRfqs, useMyQuotations, useWholesaleProducts } from '@/features/b2b/useB2B';
import { useCategories } from '@/features/catalog/useCatalog';
import { WholesaleProductCard } from '@/features/b2b/WholesaleProductCard';
import { groupWholesaleCategories } from '@/features/b2b/wholesale';
import { rfqTone, rfqLabel, quoteTone, quoteLabel } from '@/features/b2b/status';

/**
 * `/b2b` — the wholesale side's home, and its procurement workspace.
 *
 * ONE ROUTE, TWO VIEWS, CHOSEN BY THE URL
 * ---------------------------------------
 * With no `?tab=`, this is B2B home: a sourcing search, the way into a request
 * for quotation, the categories and listings the wholesale catalogue actually
 * holds, and the buyer's most recent requests.
 *
 * With `?tab=`, it is the procurement workspace the buyer works from: their
 * requests, every quotation, the ones in negotiation, the accepted ones, and
 * the requests that have quotations to compare. These are TABS of this page —
 * there is no separate RFQ or quotation list route, and none is invented. Each
 * tab is a link, so it can be bookmarked, shared and reached with the back
 * button, and the B2B bar's "RFQs & quotations" and "Compare" land on them.
 *
 * Every number and list here is a real query: counts are the totals the list
 * endpoints report, categories are the ones wholesale listings are filed in,
 * and nothing about suppliers is shown that the API does not return.
 */

const TABS = [
  { key: 'rfqs', label: 'My requests' },
  { key: 'quotations', label: 'Quotations' },
  { key: 'counter', label: 'Counter-offers' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'compare', label: 'Compare' },
];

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

  /**
   * The workspace tabs are procurement, not browsing: every one of them reads
   * an endpoint behind `b2b:quote:request`. A browse-only visitor can still
   * type `/b2b?tab=rfqs`, so the guard is here rather than only on the links —
   * and it explains itself instead of bouncing them somewhere they did not ask
   * to go, which would leave the URL disagreeing with the page.
   */
  const { hasPermission } = useAuth();
  const canTransact = hasPermission(PERMISSIONS.B2B_QUOTE_REQUEST);

  if (tab) return canTransact ? <Workspace tab={tab} /> : <WorkspaceUnavailable />;
  return <B2BHome />;
}

/** Shown when a browse-only account asks for a procurement tab by URL. */
function WorkspaceUnavailable() {
  useDocumentTitle('Procurement');

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">B2B home</Link>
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
  const navigate = useNavigate();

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
  const quotations = useMyQuotations({ page: 1, limit: 1 }, { enabled: canTransact });
  const countered = useMyQuotations(
    { page: 1, limit: 1, status: 'NEGOTIATING' },
    { enabled: canTransact },
  );
  const accepted = useMyQuotations(
    { page: 1, limit: 1, status: 'ACCEPTED' },
    { enabled: canTransact },
  );

  const products = useWholesaleProducts({ page: 1, limit: 60 });
  const { data: categories } = useCategories();
  const listings = useMemo(() => products.data?.items ?? [], [products.data]);
  const complete = Boolean(products.data?.pagination) && products.data.pagination.totalPages <= 1;
  const groups = useMemo(() => groupWholesaleCategories(listings, categories), [listings, categories]);

  const handleSearch = (event) => {
    event.preventDefault();
    const term = new FormData(event.currentTarget).get('q')?.toString().trim();
    navigate(term ? `/b2b/products?q=${encodeURIComponent(term)}` : '/b2b/products');
  };

  const counts = [
    { key: 'rfqs', label: 'Requests', query: rfqs },
    { key: 'quotations', label: 'Quotations', query: quotations },
    { key: 'counter', label: 'In negotiation', query: countered },
    { key: 'accepted', label: 'Accepted', query: accepted },
  ];

  return (
    <div className="flex flex-col gap-12 pb-4">
      {/* `-mt-8` meets the B2B bar above it. */}
      <section className="relative -mt-8 overflow-hidden bg-trade-900 text-white">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(to_right,white_1px,transparent_1px),linear-gradient(to_bottom,white_1px,transparent_1px)] [background-size:32px_32px]"
        />
        <Container className="relative grid gap-10 py-10 sm:py-14 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-center">
          <div className="flex flex-col gap-5">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-trade-300">
              B2B wholesale · Procurement
            </p>
            <h1 className="max-w-2xl text-[2rem] leading-[1.1] font-semibold tracking-tight sm:text-[2.75rem]">
              Source in bulk, at prices you negotiate
            </h1>
            <p className="max-w-xl text-[0.9375rem] leading-relaxed text-trade-100">
              Compare suppliers&apos; published wholesale terms — MOQ, volume tiers, lead time —
              then send a request for quotation and agree the price before you order.
            </p>

            <form role="search" onSubmit={handleSearch} className="flex w-full max-w-xl flex-col gap-2">
              <label htmlFor="b2b-home-search" className="text-sm font-semibold text-white">
                Search wholesale products
              </label>
              <div className="flex flex-col gap-2 sm:relative sm:block">
                <input
                  id="b2b-home-search"
                  name="q"
                  type="search"
                  placeholder="Product name, brand or SKU"
                  className="h-13 w-full rounded-full border border-white/20 bg-white px-5 text-[0.9375rem] text-ink placeholder:text-muted focus:outline-none focus:ring-4 focus:ring-brand-300/40 sm:pr-32"
                />
                <button
                  type="submit"
                  className="inline-flex h-11 cursor-pointer items-center justify-center rounded-full bg-trade-950 px-6 text-sm font-semibold text-white transition-colors hover:bg-brand-700 sm:absolute sm:right-1 sm:top-1"
                >
                  Search
                </button>
              </div>
            </form>

            <div className="flex flex-wrap gap-2">
              {/*
                Offered only to an account that can actually raise one. A
                browse-only visitor following this link would reach a form
                whose submit endpoint refuses them — the catalogue button
                beside it is the action that is genuinely theirs.
              */}
              {canTransact && (
                <Link
                  to="/b2b/rfqs/new"
                  className="inline-flex h-12 items-center justify-center rounded-full bg-brand-600 px-6 text-[0.9375rem] font-semibold text-white no-underline shadow-soft ring-1 ring-white/20 transition-colors hover:bg-brand-700 hover:no-underline focus-visible:outline-white"
                >
                  Request a quote
                </Link>
              )}
              <Link
                to="/b2b/products"
                className="inline-flex h-12 items-center justify-center rounded-full border border-white/30 px-6 text-[0.9375rem] font-semibold text-white no-underline transition-colors hover:bg-white/10 hover:no-underline focus-visible:outline-white"
              >
                Browse the wholesale catalogue
              </Link>
            </div>
          </div>

          {!canTransact ? (
            /*
              The browse-only panel.
              
              A retail customer, a seller or an affiliate sees the wholesale
              marketplace and is told plainly what the missing half is, rather
              than being shown four counters reading "—" for data they have no
              right to. It names the difference between looking and buying, and
              points at the catalogue, which is the thing they CAN do.
            */
            <div className="rounded-[1.5rem] border border-white/15 bg-white/[0.06] p-5 backdrop-blur-sm">
              <h2 className="text-sm font-semibold uppercase tracking-[0.1em] text-trade-300">
                Buying wholesale
              </h2>
              <p className="mt-3 text-[0.9375rem] leading-relaxed text-trade-100">
                You can browse every wholesale listing here. Requesting quotes, negotiating and
                placing wholesale orders need a business buyer account.
              </p>
              <Link
                to="/b2b/products"
                className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-white no-underline hover:underline focus-visible:outline-white"
              >
                Browse the catalogue <span aria-hidden="true">→</span>
              </Link>
            </div>
          ) : (
          <div className="rounded-[1.5rem] border border-white/15 bg-white/[0.06] p-5 backdrop-blur-sm">
            <h2 className="text-sm font-semibold uppercase tracking-[0.1em] text-trade-300">Your procurement</h2>
            <ul className="mt-4 grid grid-cols-2 gap-2">
              {counts.map(({ key, label, query }) => (
                <li key={key}>
                  <Link
                    to={`/b2b?tab=${key}`}
                    className="flex flex-col gap-0.5 rounded-xl bg-white/[0.07] px-4 py-3 text-white no-underline transition-colors hover:bg-white/[0.14] hover:no-underline focus-visible:outline-white"
                  >
                    <span className="font-display text-2xl font-semibold tabular-nums">
                      {query.isPending ? '…' : query.isError ? '—' : (query.data?.pagination?.total ?? query.data?.items.length ?? 0)}
                    </span>
                    <span className="text-xs text-trade-100">{label}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              to="/b2b/orders"
              className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-white no-underline hover:underline focus-visible:outline-white"
            >
              Track your B2B orders <span aria-hidden="true">→</span>
            </Link>
          </div>
          )}
        </Container>
      </section>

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
      {data?.items.length > 0 && <RfqRows rfqs={data.items} />}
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

function Workspace({ tab }) {
  useDocumentTitle('Procurement');

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">B2B home</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">RFQs &amp; quotations</span>
      </nav>

      <PageHeader
        eyebrow="Wholesale"
        title="Procurement"
        description="Your requests for quotation, the suppliers' quotations, and every negotiation in between. An accepted quotation becomes a B2B order."
        actions={
          <>
            <Link to="/b2b/orders">
              <Button variant="secondary">B2B orders</Button>
            </Link>
            <Link to="/b2b/rfqs/new">
              <Button>New request</Button>
            </Link>
          </>
        }
      />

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

      {tab === 'rfqs' && <RfqList />}
      {tab === 'quotations' && <QuotationList />}
      {tab === 'counter' && (
        <div className="flex flex-col gap-8">
          <QuotationList
            status="REVISED"
            title="Revised by the supplier — your move"
            empty="No revised quotations are waiting for you."
          />
          <QuotationList
            status="NEGOTIATING"
            title="Your counter-offer is with the supplier"
            empty="None of your counter-offers is waiting on a supplier."
          />
        </div>
      )}
      {tab === 'accepted' && (
        <QuotationList status="ACCEPTED" empty="You have not accepted a quotation yet." />
      )}
      {tab === 'compare' && <CompareList />}
    </Container>
  );
}

function RfqList() {
  const [page, setPage] = useState(1);
  const { data, isPending, isError, error, refetch } = useMyRfqs({ page, limit: 20 });

  if (isPending) return <Loading label="Loading your requests…" />;
  if (isError) return <LoadError error={error} onRetry={refetch} />;

  if (data.items.length === 0) {
    return (
      <EmptyState
        title="No requests yet"
        description="Send a request for quotation to a supplier and their reply will appear here."
        action={
          <Link to="/b2b/rfqs/new">
            <Button>Create a request</Button>
          </Link>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <RfqRows rfqs={data.items} />
      <Pager pagination={data.pagination} onPage={setPage} />
    </div>
  );
}

/** One request per row: number, status, what was asked for, and where to go next. */
function RfqRows({ rfqs }) {
  return (
    <ul className="flex flex-col gap-3">
      {rfqs.map((rfq) => (
        <li key={rfq.id}>
          <Card>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/b2b/rfqs/${rfq.id}`} className="font-mono text-sm font-semibold text-ink hover:underline">
                    {rfq.rfqNumber}
                  </Link>
                  <Badge tone={rfqTone(rfq.status)}>{rfqLabel(rfq.status)}</Badge>
                  {rfq.quotationCount > 0 && (
                    <Badge tone="brand">
                      {rfq.quotationCount} {rfq.quotationCount === 1 ? 'quotation' : 'quotations'}
                    </Badge>
                  )}
                </div>
                <p className="mt-1 truncate text-sm text-muted">
                  {rfq.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ')}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                {rfq.quotationCount > 0 && (
                  <Link to={`/b2b/rfqs/${rfq.id}/compare`}>
                    <Button variant="secondary" size="sm">
                      Compare
                    </Button>
                  </Link>
                )}
                <Link to={`/b2b/rfqs/${rfq.id}`}>
                  <Button variant="ghost" size="sm">
                    Open
                  </Button>
                </Link>
              </div>
            </Card.Body>
          </Card>
        </li>
      ))}
    </ul>
  );
}

function QuotationList({ status, title, empty }) {
  const [page, setPage] = useState(1);
  const { data, isPending, isError, error, refetch } = useMyQuotations({
    page,
    limit: 20,
    ...(status && { status }),
  });

  const body = (() => {
    if (isPending) return <Loading label="Loading quotations…" />;
    if (isError) return <LoadError error={error} onRetry={refetch} />;
    if (data.items.length === 0) {
      return (
        <EmptyState
          title={title ? 'Nothing here' : 'No quotations yet'}
          description={empty ?? 'Once a supplier responds to one of your requests, their quotation appears here.'}
        />
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <ul className="flex flex-col gap-3">
          {data.items.map((quotation) => (
            <li key={quotation.id}>
              <Card>
                <Card.Body className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/b2b/quotations/${quotation.id}`}
                        className="font-mono text-sm font-semibold text-ink hover:underline"
                      >
                        {quotation.quotationNumber}
                      </Link>
                      <Badge tone={quoteTone(quotation.status)}>{quoteLabel(quotation.status)}</Badge>
                      {quotation.isFinal && <Badge tone="warning">Final offer</Badge>}
                    </div>
                    <p className="mt-1 text-sm text-muted">
                      {quotation.versionCount} {quotation.versionCount === 1 ? 'revision' : 'revisions'}
                      {quotation.validUntil && ` · valid until ${new Date(quotation.validUntil).toLocaleDateString()}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-3">
                    {quotation.grandTotal != null && (
                      <span className="font-display text-lg font-semibold tabular-nums text-ink">
                        {formatMoney(quotation.grandTotal)}
                      </span>
                    )}
                    {quotation.orderId && (
                      <Link to={`/b2b/orders/${quotation.orderId}`}>
                        <Button variant="secondary" size="sm">
                          View order
                        </Button>
                      </Link>
                    )}
                    <Link to={`/b2b/quotations/${quotation.id}`}>
                      <Button variant={quotation.orderId ? 'ghost' : 'secondary'} size="sm">
                        Open
                      </Button>
                    </Link>
                  </div>
                </Card.Body>
              </Card>
            </li>
          ))}
        </ul>
        <Pager pagination={data.pagination} onPage={setPage} />
      </div>
    );
  })();

  if (!title) return body;
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold text-ink">{title}</h2>
      {body}
    </section>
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
        <RfqRows rfqs={comparable} />
      )}
      {data.pagination?.totalPages > 1 && (
        <p className="text-xs text-muted">
          Showing requests from your 50 most recent. Older requests are under My requests.
        </p>
      )}
    </div>
  );
}

function Pager({ pagination, onPage }) {
  if (!pagination || pagination.totalPages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
      <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => onPage(pagination.page - 1)}>
        Previous
      </Button>
      <span className="text-sm tabular-nums text-muted">
        Page {pagination.page} of {pagination.totalPages}
      </span>
      <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => onPage(pagination.page + 1)}>
        Next
      </Button>
    </nav>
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
