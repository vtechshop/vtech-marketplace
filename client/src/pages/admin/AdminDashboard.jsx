import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Skeleton, SkeletonCards } from '@/components/ui/Skeleton';
import { PageHeader } from '@/components/ui/PageHeader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAdminDashboard } from '@/features/admin/useAdmin';
import { formatMoney } from '@/lib/money';

/**
 * The platform console home.
 *
 * WHAT AN OPERATOR OPENS THIS PAGE TO FIND OUT
 * --------------------------------------------
 * "What needs me?" — so the queues come first, above the totals, and each one
 * links to the screen where the work is done. A dashboard whose top half is
 * cumulative counts makes somebody scroll past the numbers that never change
 * to reach the four that do.
 *
 * THE MONEY COMES FROM THE LEDGER
 * -------------------------------
 * Phase J showed no money here, because a dashboard figure that approximates
 * the ledger is one somebody quotes in a meeting and then has to reconcile.
 * Phase K built the ledger, so the financial block is now the same aggregation
 * the settlement screen runs — not a second opinion about it.
 *
 * Seller and affiliate money are shown in separate blocks and are never added
 * together. They are separate collections, separate services and separate
 * payouts; a combined "total owed" would be a number with no operation behind
 * it.
 *
 * Every number arrives already computed. See `useAdmin.js`.
 */

/** One queue that needs a human. Zero is a good state and is shown as such. */
/**
 * One queue.
 *
 * `to` is optional on purpose. A queue the server counts but the console cannot
 * yet open still belongs on this page — the number is the point — but it must
 * not offer a button that lands on Not Found. No destination, no button.
 */
function QueueCard({ label, count, to = null, description }) {
  const waiting = count > 0;

  return (
    <Card className={waiting ? 'border-warning/40' : undefined}>
      <Card.Body className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-display text-3xl font-semibold tabular-nums text-ink">{count}</span>
            {waiting && <Badge tone="warning">needs review</Badge>}
          </div>
          <p className="mt-1 font-medium text-ink">{label}</p>
          <p className="text-xs text-muted">{description}</p>
        </div>
        {waiting && to && (
          <Link to={to}>
            <Button size="sm" variant="secondary">
              Open
            </Button>
          </Link>
        )}
      </Card.Body>
    </Card>
  );
}

/**
 * The financial position.
 *
 * Amounts rather than counts, so it gets its own component with its own
 * formatting — and its own separation between seller and affiliate money, which
 * is the one thing this block must never blur.
 */
function FinanceSection({ finance }) {
  const cell = (label, amount, hint) => (
    <div key={label}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-display text-xl font-semibold tabular-nums text-ink">{formatMoney(amount ?? 0)}</dd>
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );

  return (
    <section>
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.08em] text-muted">Money</h2>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <Card.Header>
            <h3 className="text-sm font-semibold text-ink">Sellers</h3>
          </Card.Header>
          <Card.Body>
            <dl className="grid grid-cols-2 gap-4">
              {cell('On hold', finance.seller.held, 'Inside the return window')}
              {cell('Payable', finance.seller.payable, 'Claimable now')}
              {cell('Paying out', finance.seller.processing)}
              {cell('Paid', finance.seller.paid)}
            </dl>
          </Card.Body>
        </Card>

        <Card>
          <Card.Header>
            <h3 className="text-sm font-semibold text-ink">Affiliates</h3>
          </Card.Header>
          <Card.Body>
            <dl className="grid grid-cols-2 gap-4">
              {cell('Approved', finance.affiliate.approved)}
              {cell('Payable', finance.affiliate.payable)}
              {cell('Paid', finance.affiliate.paid)}
              {cell('Reversed', finance.affiliate.reversed)}
            </dl>
          </Card.Body>
        </Card>

        <Card>
          <Card.Header>
            <h3 className="text-sm font-semibold text-ink">Platform</h3>
          </Card.Header>
          <Card.Body>
            <dl className="grid grid-cols-2 gap-4">
              {cell('Fees earned', finance.platform.feesEarned, 'Net of refunds')}
              {cell('Gross settled', finance.platform.grossSettled)}
              {cell('Reversed', finance.platform.reversed)}
              {cell('Payouts failed', finance.payouts.SELLER.failed + finance.payouts.AFFILIATE.failed)}
            </dl>
          </Card.Body>
        </Card>
      </div>
    </section>
  );
}

/** A block of plain counts. */
function StatBlock({ title, stats }) {
  return (
    <Card>
      <Card.Header>
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
      </Card.Header>
      <Card.Body>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {stats.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs text-muted">{label}</dt>
              <dd className="font-display text-xl font-semibold tabular-nums text-ink">{value ?? 0}</dd>
            </div>
          ))}
        </dl>
      </Card.Body>
    </Card>
  );
}

export function AdminDashboard() {
  useDocumentTitle('Platform console');

  const { data: summary, isPending, isError, error, refetch, isFetching } = useAdminDashboard();

  if (isPending) {
    /**
     * A skeleton in the shape of the queue cards, not a spinner in the middle
     * of an empty page. The console's first screen is a grid of numbers; the
     * loading state should look like a grid of numbers arriving, so the content
     * does not land with a jump.
     */
    return (
      <Container className="flex flex-col gap-6">
        <div>
          <Skeleton className="h-7 w-56" />
          <Skeleton className="mt-2 h-4 w-72" />
        </div>
        <SkeletonCards cards={6} label="Loading the console…" className="lg:grid-cols-3" />
        <SkeletonCards cards={4} label="" />
      </Container>
    );
  }

  if (isError) {
    return (
      <Container>
        <Alert tone="danger" title="Could not load the console">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  const { people, catalogue, commerce, procurement, growth, finance, actionRequired } = summary;

  return (
    <Container className="flex flex-col gap-6">
      <PageHeader
        title="Platform console"
        description={`Every figure below is counted live. Last counted at ${new Date(
          summary.generatedAt,
        ).toLocaleTimeString()}.`}
        actions={
          <Button variant="secondary" size="sm" onClick={() => refetch()} isLoading={isFetching}>
            Refresh
          </Button>
        }
      />

      <section>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.08em] text-muted">
          Needs attention
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <QueueCard
            label="Seller applications"
            count={actionRequired.sellers}
            to="/admin/sellers"
            description="Awaiting verification review"
          />
          <QueueCard
            label="Products"
            count={actionRequired.products}
            to="/admin/products"
            description="Submitted and awaiting approval"
          />
          <QueueCard
            label="Disputes"
            count={actionRequired.disputes}
            to="/admin/disputes"
            description="Open cases with no decision yet"
          />
          <QueueCard
            label="Sponsored campaigns"
            count={actionRequired.campaigns}
            to="/admin/ads"
            description="Submitted for moderation"
          />
          {/*
            No destination: /admin/affiliates has endpoints
            (`GET /admin/affiliates`, `.../review`) but no page and no route, so
            the "Open" button here led to Not Found. The count stays, because an
            admin needs to know applications are waiting; give this card its `to`
            back on the day the affiliate console exists.
          */}
          <QueueCard
            label="Affiliate applications"
            count={actionRequired.affiliates}
            description="Awaiting a decision"
          />
          <QueueCard
            label="Payouts"
            count={actionRequired.payouts ?? 0}
            to="/admin/reconciliation"
            description="Outcome unknown — money is held"
          />
        </div>
      </section>

      {finance && <FinanceSection finance={finance} />}

      <div className="grid gap-4 lg:grid-cols-2">
        <StatBlock
          title="People"
          stats={[
            ['Users', people.users],
            ['Active', people.activeUsers],
            ['Suspended', people.suspendedUsers],
            ['Sellers', people.sellers],
            ['Approved sellers', people.approvedSellers],
            // Registered, but no documents sent yet — so NOT review work. The
            // queue card above counts only applications a reviewer can act on.
            ['Awaiting documents', people.sellersAwaitingDocuments],
            ['Suspended sellers', people.suspendedSellers],
          ]}
        />
        <StatBlock
          title="Catalogue"
          stats={[
            ['Products', catalogue.products],
            ['Published', catalogue.publishedProducts],
            ['Suspended', catalogue.suspendedProducts],
            ['Low stock', catalogue.lowStockProducts],
            ['Out of stock', catalogue.outOfStockProducts],
          ]}
        />
        <StatBlock
          title="Orders"
          stats={[
            ['Total', commerce.orders],
            ['Retail', commerce.b2cOrders],
            ['Wholesale', commerce.b2bOrders],
            ['Awaiting payment', commerce.awaitingPayment],
            ['Awaiting dispatch', commerce.awaitingFulfilment],
            ['In transit', commerce.inTransit],
            ['Cancelled', commerce.cancelledOrders],
            ['Refund requested', commerce.refundRequested],
            ['Failed payments', commerce.failedPayments],
          ]}
        />
        <StatBlock
          title="Procurement"
          stats={[
            ['Open RFQs', procurement.openRfqs],
            ['Live quotations', procurement.liveQuotations],
            ['Open disputes', procurement.openDisputes],
            ['Under review', procurement.disputesUnderReview],
            ['Resolved', procurement.resolvedDisputes],
          ]}
        />
        <StatBlock
          title="Growth"
          stats={[
            ['Affiliates', growth.affiliates],
            ['Active', growth.activeAffiliates],
            ['Pending commissions', growth.pendingCommissions],
            ['Payable commissions', growth.payableCommissions],
            ['Campaigns', growth.campaigns],
            ['Running', growth.activeCampaigns],
          ]}
        />
      </div>

      <p className="text-xs text-muted">
        Every money figure above is the settlement ledger, aggregated by the same query the
        settlement screen runs — not an approximation of it. Seller and affiliate balances are
        separate and are never combined.
      </p>
    </Container>
  );
}

export default AdminDashboard;
