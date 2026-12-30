import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { SectionIcon } from '@/components/layout/AdminNav';
import { ADMIN_SECTIONS } from '@/components/layout/adminSections';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { useAdminDashboard } from '@/features/admin/useAdmin';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { accountTypeLabel } from '@/lib/accountType';

/**
 * The platform console home — a command centre, read top to bottom:
 *
 *   What needs me?         the review queues, beside health checks
 *   What is the platform?  a rail of headline totals
 *   Where do I go?         quick actions into the console's own screens
 *   What is happening?     orders, catalogue, trade, people, growth
 *   Where is the money?    the ledger, as the stages money moves through
 *
 * EVERY FIGURE IS ONE THE SUMMARY ALREADY RETURNS
 * -----------------------------------------------
 * One request, `useAdminDashboard()`, as before. Nothing here is fetched for
 * decoration, and nothing is invented: no chart, growth rate, forecast or
 * activity feed, because the endpoint reports none of those. The health checks
 * and proportion bars are the endpoint's own counts restated — "2 out of stock"
 * is a count, and a bar of 11 published out of 13 is those two numbers drawn —
 * never a threshold or a score this page made up.
 *
 * THE MONEY COMES FROM THE LEDGER
 * -------------------------------
 * The financial block is the same aggregation the settlement screen runs — not
 * a second opinion about it. Seller and affiliate money are shown apart and are
 * never added together: separate collections, separate services, separate
 * payouts; a combined "total owed" would be a number with no operation behind
 * it.
 *
 * LINKS FOLLOW THE CONSOLE'S OWN GATES
 * ------------------------------------
 * A link appears only where the console navigation would offer the same screen
 * to this operator (`adminSections.js`), so the page never offers a destination
 * that answers 403. See `useAdmin.js` for the data.
 */
export function AdminDashboard() {
  useDocumentTitle('Platform console');
  const { user, hasPermission } = useAuth();

  const { data: summary, isPending, isError, error, refetch, isFetching } = useAdminDashboard();

  /** The route, if this operator may open it; otherwise nothing to link to. */
  const reach = (to) => {
    const section = ADMIN_SECTIONS.find((entry) => entry.to === to);
    return section && hasPermission(section.permission) ? to : null;
  };

  if (isPending) return <DashboardSkeleton />;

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

  /**
   * The queues. `to` is optional on purpose: a queue the server counts but the
   * console cannot yet open still belongs here — the number is the point — but
   * it must not offer a link that lands on Not Found. No destination, no link.
   */
  const queues = [
    {
      label: 'Seller applications',
      count: actionRequired.sellers,
      to: reach('/admin/sellers'),
      icon: '/admin/sellers',
      description: 'Awaiting verification review',
    },
    {
      label: 'Products',
      count: actionRequired.products,
      to: reach('/admin/products'),
      icon: '/admin/products',
      description: 'Submitted and awaiting approval',
    },
    {
      label: 'Disputes',
      count: actionRequired.disputes,
      to: reach('/admin/disputes'),
      icon: '/admin/disputes',
      description: 'Open cases with no decision yet',
    },
    {
      label: 'Sponsored campaigns',
      count: actionRequired.campaigns,
      to: reach('/admin/ads'),
      icon: '/admin/ads',
      description: 'Submitted for moderation',
    },
    /*
      The affiliate console exists now (/admin/affiliates), so this queue links
      to it like the others — through `reach`, which offers it only to an
      operator holding AFFILIATE_READ_ANY, the permission that screen's
      endpoints require.
    */
    // Phase 3. Business buyer applications awaiting a decision.
    {
      label: 'Business buyer applications',
      count: actionRequired.businessBuyers ?? 0,
      to: reach('/admin/business-buyers'),
      icon: '/admin/business-buyers',
      description: 'PAN and GST documents to verify',
    },
    {
      label: 'Affiliate applications',
      count: actionRequired.affiliates,
      to: reach('/admin/affiliates'),
      icon: 'handshake',
      description: 'Awaiting a decision',
    },
    {
      label: 'Payouts',
      count: actionRequired.payouts ?? 0,
      to: reach('/admin/reconciliation'),
      icon: '/admin/payouts',
      description: 'Outcome unknown — money is held',
    },
  ];

  return (
    <Container className="flex flex-col gap-7">
      <ConsoleHeader
        generatedAt={summary.generatedAt}
        user={user}
        onRefresh={() => refetch()}
        refreshing={isFetching}
      />

      {/* --- What needs me ------------------------------------------------- */}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <AttentionPanel queues={queues} />
        <HealthPanel
          checks={[
            {
              label: 'Catalogue',
              icon: '/admin/products',
              issues: (catalogue.outOfStockProducts ?? 0) + (catalogue.suspendedProducts ?? 0),
              issueText: joinCounts([
                [catalogue.outOfStockProducts, 'out of stock'],
                [catalogue.suspendedProducts, 'suspended'],
              ]),
              okText: 'Every listing in stock, none suspended',
              to: reach('/admin/inventory') ?? reach('/admin/products'),
            },
            {
              label: 'Order exceptions',
              icon: '/admin/orders',
              issues: (commerce.refundRequested ?? 0) + (commerce.failedPayments ?? 0),
              issueText: joinCounts([
                [commerce.refundRequested, 'refund requested', 'refunds requested'],
                [commerce.failedPayments, 'failed payment', 'failed payments'],
              ]),
              okText: 'No refund requests or failed payments',
              to: reach('/admin/orders'),
            },
            {
              label: 'Accounts',
              icon: '/admin/users',
              issues: (people.suspendedUsers ?? 0) + (people.suspendedSellers ?? 0),
              issueText: joinCounts([
                [people.suspendedUsers, 'suspended user', 'suspended users'],
                [people.suspendedSellers, 'suspended seller', 'suspended sellers'],
              ]),
              okText: 'No suspended users or sellers',
              to: reach('/admin/users'),
            },
            {
              label: 'Disputes',
              icon: '/admin/disputes',
              issues: (procurement.openDisputes ?? 0) + (procurement.disputesUnderReview ?? 0),
              issueText: joinCounts([
                [procurement.openDisputes, 'open'],
                [procurement.disputesUnderReview, 'under review'],
              ]),
              okText: 'No open or in-review disputes',
              to: reach('/admin/disputes'),
            },
          ]}
          published={catalogue.publishedProducts ?? 0}
          products={catalogue.products ?? 0}
        />
      </div>

      {/* --- The platform, in six numbers --------------------------------- */}
      <KpiRail
        items={[
          { label: 'Users', value: people.users, detail: `${people.activeUsers ?? 0} active`, to: reach('/admin/users') },
          {
            label: 'Sellers',
            value: people.sellers,
            detail: `${people.approvedSellers ?? 0} approved`,
            to: reach('/admin/sellers'),
          },
          {
            label: 'Products',
            value: catalogue.products,
            detail: `${catalogue.publishedProducts ?? 0} published`,
            to: reach('/admin/products'),
          },
          {
            label: 'Orders',
            value: commerce.orders,
            detail: `${commerce.b2cOrders ?? 0} retail · ${commerce.b2bOrders ?? 0} wholesale`,
            to: reach('/admin/orders'),
          },
          { label: 'Affiliates', value: growth.affiliates, detail: `${growth.activeAffiliates ?? 0} active` },
          {
            label: 'Campaigns',
            value: growth.campaigns,
            detail: `${growth.activeCampaigns ?? 0} running`,
            to: reach('/admin/ads'),
          },
        ]}
      />

      {/* --- Where to go --------------------------------------------------- */}
      <QuickActions
        actions={[
          { to: reach('/admin/sellers'), label: 'Review sellers', icon: '/admin/sellers', waiting: actionRequired.sellers },
          { to: reach('/admin/products'), label: 'Review products', icon: '/admin/products', waiting: actionRequired.products },
          { to: reach('/admin/orders'), label: 'View orders', icon: '/admin/orders' },
          { to: reach('/admin/disputes'), label: 'Check disputes', icon: '/admin/disputes', waiting: actionRequired.disputes },
          { to: reach('/admin/ads'), label: 'Manage ads', icon: '/admin/ads', waiting: actionRequired.campaigns },
          { to: reach('/admin/inventory'), label: 'Inventory', icon: '/admin/inventory' },
          { to: reach('/admin/settlements'), label: 'Settlement', icon: '/admin/settlements' },
          { to: reach('/admin/payouts'), label: 'Payouts', icon: '/admin/payouts' },
        ].filter((action) => action.to)}
      />

      {/* --- What is happening -------------------------------------------- */}
      <section aria-labelledby="operations" className="flex flex-col gap-3">
        <SectionHeading id="operations" title="Operations" hint="Live counts across the marketplace" />
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <OrdersPanel commerce={commerce} to={reach('/admin/orders')} />

          <OpsPanel
            title="Catalogue & inventory"
            icon="/admin/products"
            links={[
              reach('/admin/inventory') && { to: '/admin/inventory', label: 'Inventory' },
              reach('/admin/products') && { to: '/admin/products', label: 'View products', primary: true },
            ]}
          >
            <div className="border-b border-border-subtle px-4 py-3 sm:px-5">
              <ShareBar
                label="Published"
                part={catalogue.publishedProducts ?? 0}
                whole={catalogue.products ?? 0}
                noun="products"
              />
            </div>
            <RowGroups
              groups={[
                {
                  title: 'Listings',
                  rows: [
                    ['Products', catalogue.products],
                    ['Published', catalogue.publishedProducts],
                    ['Suspended', catalogue.suspendedProducts, 'danger'],
                  ],
                },
                {
                  title: 'Stock',
                  rows: [
                    ['Low stock', catalogue.lowStockProducts, 'warning'],
                    ['Out of stock', catalogue.outOfStockProducts, 'danger'],
                  ],
                },
              ]}
            />
          </OpsPanel>

          <OpsPanel
            title="Procurement & disputes"
            icon="/admin/b2b"
            links={[
              reach('/admin/disputes') && { to: '/admin/disputes', label: 'Disputes' },
              reach('/admin/b2b') && { to: '/admin/b2b', label: 'View B2B', primary: true },
            ]}
          >
            <Stages
              label="Dispute stages"
              stages={[
                { label: 'Open', value: procurement.openDisputes, tone: 'warning' },
                { label: 'Under review', value: procurement.disputesUnderReview },
                { label: 'Resolved', value: procurement.resolvedDisputes, tone: 'success' },
              ]}
            />
            <RowGroups
              groups={[
                {
                  title: 'Trade',
                  rows: [
                    ['Open RFQs', procurement.openRfqs],
                    ['Live quotations', procurement.liveQuotations],
                  ],
                },
                {
                  title: 'Disputes',
                  rows: [
                    ['Open disputes', procurement.openDisputes, 'warning'],
                    ['Under review', procurement.disputesUnderReview],
                    ['Resolved', procurement.resolvedDisputes],
                  ],
                },
              ]}
            />
          </OpsPanel>

          <OpsPanel
            title="People"
            icon="/admin/users"
            links={[
              reach('/admin/sellers') && { to: '/admin/sellers', label: 'Sellers' },
              reach('/admin/users') && { to: '/admin/users', label: 'View users', primary: true },
            ]}
          >
            <RowGroups
              groups={[
                {
                  title: 'Accounts',
                  rows: [
                    ['Users', people.users],
                    ['Active', people.activeUsers],
                    ['Suspended', people.suspendedUsers, 'danger'],
                  ],
                },
                {
                  title: 'Sellers',
                  rows: [
                    ['Sellers', people.sellers],
                    ['Approved sellers', people.approvedSellers],
                    // Registered, but no documents sent yet — so NOT review
                    // work. The queue counts only what a reviewer can act on.
                    ['Awaiting documents', people.sellersAwaitingDocuments],
                    ['Suspended sellers', people.suspendedSellers, 'danger'],
                  ],
                },
              ]}
            />
          </OpsPanel>

          <OpsPanel
            title="Growth"
            icon="/admin/ads"
            links={[reach('/admin/ads') && { to: '/admin/ads', label: 'View ads', primary: true }]}
          >
            <RowGroups
              groups={[
                {
                  title: 'Affiliates',
                  rows: [
                    ['Affiliates', growth.affiliates],
                    ['Active', growth.activeAffiliates],
                    ['Pending commissions', growth.pendingCommissions],
                    ['Payable commissions', growth.payableCommissions],
                  ],
                },
                {
                  title: 'Advertising',
                  rows: [
                    ['Campaigns', growth.campaigns],
                    ['Running', growth.activeCampaigns],
                  ],
                },
              ]}
            />
          </OpsPanel>
        </div>
      </section>

      {/* --- Where the money is ------------------------------------------- */}
      {finance && <MoneyCentre finance={finance} reach={reach} />}
    </Container>
  );
}

/* ========================================================================== *
 * Header
 * ========================================================================== */

function ConsoleHeader({ generatedAt, user, onRefresh, refreshing }) {
  const counted = new Date(generatedAt);
  const initial = (user?.firstName?.[0] ?? user?.email?.[0] ?? '?').toUpperCase();
  // The operator's one account type (`lib/accountType.js`) — "Admin" for an administrator.
  const role = user ? accountTypeLabel(user) : null;

  return (
    <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-[0.6875rem] font-semibold uppercase tracking-[0.12em] text-brand-700">
          <SectionIcon name="console" className="size-3.5" />
          Admin workspace
        </p>
        <h1 className="mt-1 text-[1.625rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Platform console
        </h1>
        <p className="mt-1 text-sm text-muted">Marketplace operations at a glance.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <p className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-surface px-3 py-1.5 text-xs text-muted shadow-soft">
          <span aria-hidden="true" className="relative flex size-2">
            <span className="absolute inline-flex size-full rounded-full bg-success/50 motion-safe:animate-ping" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
          <span>
            Counted live · last at{' '}
            <time dateTime={counted.toISOString()} className="font-semibold tabular-nums text-ink">
              {counted.toLocaleTimeString()}
            </time>
          </span>
        </p>
        {user && (
          <p className="inline-flex min-w-0 items-center gap-2 rounded-full border border-border-subtle bg-surface py-1 pr-3 pl-1 text-xs shadow-soft">
            <span
              aria-hidden="true"
              className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-900 text-[0.6875rem] font-semibold text-white"
            >
              {initial}
            </span>
            <span className="min-w-0 truncate">
              <span className="font-semibold text-ink">{user.fullName}</span>
              {role && <span className="text-muted"> · {role}</span>}
            </span>
          </p>
        )}
        <Button variant="secondary" size="sm" onClick={onRefresh} isLoading={refreshing}>
          {!refreshing && <RefreshIcon className="size-3.5" />}
          Refresh
        </Button>
      </div>
    </header>
  );
}

/* ========================================================================== *
 * What needs me
 * ========================================================================== */

function AttentionPanel({ queues }) {
  const waiting = queues.filter((queue) => queue.count > 0);
  const clear = waiting.length === 0;

  return (
    <section
      aria-labelledby="needs-attention"
      className={cn(
        'min-w-0 overflow-hidden rounded-card border bg-surface shadow-soft',
        clear ? 'border-border-subtle' : 'border-warning/40',
      )}
    >
      <div
        className={cn(
          'flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b px-4 py-3.5 sm:px-5',
          clear ? 'border-border-subtle' : 'border-warning/25 bg-warning/[0.04]',
        )}
      >
        <div className="min-w-0">
          <h2 id="needs-attention" className="text-lg font-semibold tracking-tight text-ink">
            Needs attention
          </h2>
          <p className="text-sm text-muted">Everything important that currently needs review.</p>
        </div>
        {clear ? (
          <StatusPill tone="success" icon="check">
            All queues clear
          </StatusPill>
        ) : (
          <StatusPill tone="warning" icon="alert">
            {waiting.length} {waiting.length === 1 ? 'queue has' : 'queues have'} work waiting
          </StatusPill>
        )}
      </div>

      {clear && (
        <div className="flex items-start gap-3 border-b border-border-subtle bg-success/[0.05] px-4 py-3 sm:px-5">
          <span aria-hidden="true" className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-success text-white">
            <SectionIcon name="check" className="size-3.5" />
          </span>
          <p className="text-sm text-ink-soft">
            <span className="font-semibold text-ink">Everything is clear.</span> No seller
            applications, products, disputes, campaigns, affiliate applications or payouts currently
            require action.
          </p>
        </div>
      )}

      <ul className="grid gap-px bg-border-subtle sm:grid-cols-2">
        {queues.map((queue) => (
          <QueueRow key={queue.label} {...queue} />
        ))}
      </ul>
    </section>
  );
}

/** One queue. Zero is a calm, good state — muted and ticked, never an error. */
function QueueRow({ label, count, to, icon, description }) {
  const waiting = count > 0;

  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'grid size-9 shrink-0 place-items-center rounded-lg',
          waiting ? 'bg-warning/12 text-warning' : 'bg-surface-sunken text-muted',
        )}
      >
        <SectionIcon name={icon} className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-semibold text-ink">{label}</span>
        <span className="text-xs text-muted">{description}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <span
          className={cn(
            'text-[1.375rem] font-semibold leading-none tabular-nums tracking-tight',
            waiting ? 'text-ink' : 'text-muted',
          )}
        >
          {count}
        </span>
        <span
          className={cn(
            'text-[0.6875rem] font-semibold',
            waiting ? 'text-warning' : 'text-success',
          )}
        >
          {waiting ? 'Waiting' : 'Clear'}
        </span>
      </span>
      {to && (
        <SectionIcon
          name="chevron"
          className={cn(
            'size-4 transition-transform group-hover:translate-x-0.5',
            waiting ? 'text-ink-soft' : 'text-border-strong',
          )}
        />
      )}
    </>
  );

  const shell = cn(
    'relative flex h-full items-center gap-3 bg-surface px-4 py-3 sm:px-5',
    waiting && 'before:absolute before:inset-y-2.5 before:left-0 before:w-[3px] before:rounded-r-full before:bg-warning',
  );

  return (
    <li className="min-w-0 bg-surface">
      {to ? (
        <Link
          to={to}
          className={cn(
            shell,
            'group no-underline transition-colors hover:bg-surface-muted hover:no-underline',
            'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600',
          )}
        >
          {body}
        </Link>
      ) : (
        <div className={shell}>{body}</div>
      )}
    </li>
  );
}

/**
 * Health checks. Each is the endpoint's own problem counts restated as a line:
 * any non-zero count is shown as needing a look, with the counts themselves,
 * and nothing else. There is no score and no threshold.
 */
function HealthPanel({ checks, published, products }) {
  const flagged = checks.filter((check) => check.issues > 0).length;

  return (
    <section
      aria-labelledby="platform-health"
      className="min-w-0 overflow-hidden rounded-card border border-border-subtle bg-surface shadow-soft"
    >
      <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h2 id="platform-health" className="text-lg font-semibold tracking-tight text-ink">
            Platform health
          </h2>
          <p className="text-sm text-muted">Problem counts across the marketplace.</p>
        </div>
        <span className="shrink-0 text-right">
          <span className="block text-[1.375rem] font-semibold leading-none tabular-nums text-ink">
            {checks.length - flagged}
            <span className="text-base text-muted">/{checks.length}</span>
          </span>
          <span className="text-[0.6875rem] font-semibold text-muted">checks clear</span>
        </span>
      </div>

      <ul className="divide-y divide-border-subtle">
        {checks.map((check) => {
          const ok = check.issues === 0;
          const body = (
            <>
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-lg',
                  ok ? 'bg-success/10 text-success' : 'bg-warning/12 text-warning',
                )}
              >
                <SectionIcon name={ok ? 'check' : 'alert'} className="size-4" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-semibold text-ink">{check.label}</span>
                <span className={cn('text-xs', ok ? 'text-muted' : 'font-medium text-warning')}>
                  {ok ? check.okText : check.issueText}
                </span>
              </span>
              {check.to && <SectionIcon name="chevron" className="size-4 text-border-strong group-hover:text-ink-soft" />}
            </>
          );
          const shell = 'flex items-center gap-3 px-4 py-3 sm:px-5';

          return (
            <li key={check.label}>
              {check.to ? (
                <Link
                  to={check.to}
                  className={cn(
                    shell,
                    'group no-underline transition-colors hover:bg-surface-muted hover:no-underline',
                    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600',
                  )}
                >
                  {body}
                </Link>
              ) : (
                <div className={shell}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="border-t border-border-subtle bg-surface-muted px-4 py-3 sm:px-5">
        <ShareBar label="Catalogue published" part={published} whole={products} noun="products" />
      </div>
    </section>
  );
}

/* ========================================================================== *
 * The platform, in six numbers
 * ========================================================================== */

/**
 * The one dark surface on the page, on purpose: the headline totals are the
 * page's anchor, so they get a band of their own rather than a seventh white
 * card.
 */
function KpiRail({ items }) {
  return (
    <section aria-labelledby="platform-snapshot" className="flex flex-col gap-3">
      <SectionHeading id="platform-snapshot" title="Platform snapshot" hint="Totals to date" />
      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-card bg-white/10 shadow-lift sm:grid-cols-3 lg:grid-cols-6 [&>li]:bg-brand-950">
        {items.map((item) => {
          const body = (
            <>
              <span className="flex items-center justify-between gap-2 text-[0.6875rem] font-semibold uppercase tracking-[0.1em] text-white/60">
                <span className="truncate">{item.label}</span>
                {item.to && (
                  <SectionIcon name="chevron" className="size-3.5 text-white/50 transition-transform group-hover:translate-x-0.5 group-hover:text-white" />
                )}
              </span>
              <span className="text-[1.875rem] font-semibold leading-none tabular-nums tracking-tight text-white">
                {item.value ?? 0}
              </span>
              <span className="text-xs text-white/65">{item.detail}</span>
            </>
          );
          const shell = 'flex h-full flex-col gap-2 p-4 sm:p-5';

          return (
            <li key={item.label} className="min-w-0">
              {item.to ? (
                <Link
                  to={item.to}
                  className={cn(
                    shell,
                    'group no-underline transition-colors hover:bg-white/[0.06] hover:no-underline',
                    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white',
                  )}
                >
                  {body}
                </Link>
              ) : (
                <div className={shell}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* ========================================================================== *
 * Where to go
 * ========================================================================== */

function QuickActions({ actions }) {
  if (actions.length === 0) return null;

  return (
    <section aria-labelledby="quick-actions" className="flex flex-col gap-3">
      <SectionHeading id="quick-actions" title="Quick actions" />
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        {actions.map((action) => (
          <li key={action.label} className="min-w-0">
            <Link
              to={action.to}
              className="group relative flex h-full min-w-0 items-center gap-2.5 rounded-xl border border-border-subtle bg-surface px-3 py-2.5 text-sm font-semibold text-ink no-underline shadow-soft transition-colors hover:border-brand-300 hover:bg-brand-50/60 hover:text-ink hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 xl:flex-col xl:items-start xl:gap-2 xl:py-3"
            >
              <span
                aria-hidden="true"
                className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700 transition-colors group-hover:bg-brand-600 group-hover:text-white"
              >
                <SectionIcon name={action.icon} className="size-4" />
              </span>
              <span className="min-w-0 flex-1 leading-tight">{action.label}</span>
              {action.waiting > 0 && (
                <span className="shrink-0 rounded-full bg-warning/12 px-1.5 text-[0.6875rem] font-bold leading-5 tabular-nums text-warning xl:absolute xl:top-3 xl:right-3">
                  {action.waiting}
                  <span className="sr-only"> waiting</span>
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ========================================================================== *
 * What is happening
 * ========================================================================== */

function OrdersPanel({ commerce, to }) {
  return (
    <OpsPanel
      title="Orders"
      icon="/admin/orders"
      className="lg:col-span-2"
      aside={
        <span className="text-sm text-muted">
          <span className="font-semibold tabular-nums text-ink">{commerce.orders ?? 0}</span> total
        </span>
      }
      links={[to && { to, label: 'View orders', primary: true }]}
    >
      <div className="grid gap-px bg-border-subtle lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="bg-surface">
          <Stages
            label="Fulfilment pipeline"
            stages={[
              { label: 'Awaiting payment', value: commerce.awaitingPayment },
              { label: 'Awaiting dispatch', value: commerce.awaitingFulfilment, tone: 'warning' },
              { label: 'In transit', value: commerce.inTransit, tone: 'brand' },
            ]}
          />
          <div className="border-t border-border-subtle px-4 py-3 sm:px-5">
            <ShareBar
              label="Retail share"
              part={commerce.b2cOrders ?? 0}
              whole={commerce.orders ?? 0}
              noun="orders"
              rest={`${commerce.b2bOrders ?? 0} wholesale`}
            />
          </div>
        </div>
        <RowGroups
          groups={[
            {
              title: 'Exceptions',
              rows: [
                ['Refund requested', commerce.refundRequested, 'warning'],
                ['Failed payments', commerce.failedPayments, 'danger'],
                ['Refunded payments', commerce.refundedPayments],
                ['Cancelled', commerce.cancelledOrders],
              ],
            },
            {
              title: 'By channel',
              rows: [
                ['Total', commerce.orders],
                ['Retail', commerce.b2cOrders],
                ['Wholesale', commerce.b2bOrders],
                ['Payment verified', commerce.paidOrders],
              ],
            },
          ]}
        />
      </div>
    </OpsPanel>
  );
}

function OpsPanel({ title, icon, links = [], aside, className, children }) {
  const shown = links.filter(Boolean);

  return (
    <section
      aria-label={title}
      className={cn('min-w-0 overflow-hidden rounded-card border border-border-subtle bg-surface shadow-soft', className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border-subtle px-4 py-3 sm:px-5">
        <span className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-700">
            <SectionIcon name={icon} className="size-3.5" />
          </span>
          <h3 className="text-[0.9375rem] font-semibold text-ink">{title}</h3>
          {aside}
        </span>
        {shown.length > 0 && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {shown.map((link) => (
              <Link
                key={link.to}
                to={link.to}
                className={cn('text-xs font-semibold', !link.primary && 'text-ink-soft hover:text-ink')}
              >
                {link.label}
                {link.primary && <span aria-hidden="true"> →</span>}
              </Link>
            ))}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * Counts that are stages of one flow, drawn in order with the step between
 * them. Only the endpoint's own counts; the arrows are the order of the
 * stages, not a rate.
 */
function Stages({ label, stages }) {
  return (
    <div className="px-4 py-4 sm:px-5">
      <p className="mb-2.5 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">{label}</p>
      <ol className="grid grid-cols-3 overflow-hidden rounded-xl border border-border-subtle">
        {stages.map((stage, index) => {
          const value = stage.value ?? 0;
          const lit = value > 0;
          return (
            <li
              key={stage.label}
              className={cn(
                'relative flex min-w-0 flex-col gap-1 px-3 py-3',
                index > 0 && 'border-l border-border-subtle',
                lit && stage.tone === 'warning' && 'bg-warning/[0.06]',
                lit && stage.tone === 'brand' && 'bg-brand-50',
                lit && stage.tone === 'success' && 'bg-success/[0.06]',
              )}
            >
              <span
                className={cn(
                  'text-[1.5rem] font-semibold leading-none tabular-nums tracking-tight',
                  lit ? 'text-ink' : 'text-muted',
                )}
              >
                {value}
              </span>
              <span className="text-xs leading-snug text-ink-soft">{stage.label}</span>
              {index < stages.length - 1 && (
                <span
                  aria-hidden="true"
                  className="absolute top-1/2 -right-2 z-10 grid size-4 -translate-y-1/2 place-items-center rounded-full border border-border-subtle bg-surface text-muted"
                >
                  <SectionIcon name="chevron" className="size-2.5" />
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * Two real counts drawn as a share. With nothing to divide, it says so rather
 * than drawing an empty bar that reads as zero per cent of something.
 */
function ShareBar({ label, part, whole, noun, rest }) {
  const share = whole > 0 ? Math.round((part / whole) * 100) : 0;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="font-semibold text-ink-soft">{label}</span>
        <span className="tabular-nums text-muted">
          {whole > 0 ? (
            <>
              <span className="font-semibold text-ink">{part}</span> of {whole} {noun}
              {rest && ` · ${rest}`}
            </>
          ) : (
            `No ${noun} yet`
          )}
        </span>
      </div>
      <span aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken">
        <span className="block h-full rounded-full bg-brand-600" style={{ width: `${share}%` }} />
      </span>
    </div>
  );
}

/**
 * Label/value rows in small named groups. `tone` marks rows whose non-zero
 * value is itself a problem (a failed payment, a suspended account); a zero in
 * those rows stays muted like any other.
 */
function RowGroups({ groups }) {
  return (
    <div className={cn('grid gap-px bg-border-subtle', groups.length > 1 && 'sm:grid-cols-2')}>
      {groups.map((group) => (
        <div key={group.title} className="min-w-0 bg-surface px-4 py-3 sm:px-5">
          <p className="mb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
            {group.title}
          </p>
          <dl className="flex flex-col divide-y divide-border-subtle/70">
            {group.rows.map(([label, value, tone]) => {
              const count = value ?? 0;
              return (
                <div key={label} className="flex items-baseline justify-between gap-3 py-1.5">
                  <dt className="min-w-0 text-sm text-ink-soft">{label}</dt>
                  <dd
                    className={cn(
                      'shrink-0 text-sm font-semibold tabular-nums',
                      count === 0
                        ? 'text-muted'
                        : tone === 'danger'
                          ? 'text-danger'
                          : tone === 'warning'
                            ? 'text-warning'
                            : 'text-ink',
                    )}
                  >
                    {count}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      ))}
    </div>
  );
}

/* ========================================================================== *
 * Where the money is
 * ========================================================================== */

/**
 * The financial position, as the stages money moves through. Every amount is
 * the endpoint's own figure; the arrangement is this component's, and the
 * seller and affiliate columns are never summed.
 */
function MoneyCentre({ finance, reach }) {
  const payoutsFailed = finance.payouts.SELLER.failed + finance.payouts.AFFILIATE.failed;

  const heroes = [
    { label: 'Seller payable', amount: finance.seller.payable, hint: 'Claimable by sellers now', icon: '/admin/sellers' },
    { label: 'Affiliate payable', amount: finance.affiliate.payable, hint: 'Claimable by affiliates now', icon: 'handshake' },
    // Product commission (PLATFORM_FEE rows). New sales carry 0%, so this is what
    // earlier orders earned, net of refunds. Advertising and affiliate money are not in it.
    {
      label: 'Product commission',
      amount: finance.platform.feesEarned,
      hint: '0% on new sales · earlier orders, net of refunds',
      icon: 'percent',
    },
  ];

  return (
    <section aria-labelledby="money" className="flex flex-col gap-3">
      <SectionHeading id="money" title="Money" hint="From the settlement ledger" />

      <div className="overflow-hidden rounded-card border border-border-subtle bg-surface shadow-soft">
        {/* The three figures somebody opens this block to read. */}
        <ul className="grid gap-px border-b border-border-subtle bg-border-subtle sm:grid-cols-3">
          {heroes.map((hero) => (
            <li key={hero.label} className="flex min-w-0 items-center gap-3 bg-linear-to-b from-brand-50/70 to-surface px-4 py-4 sm:px-5">
              <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-900 text-white">
                <SectionIcon name={hero.icon} className="size-[1.125rem]" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-xs font-semibold text-ink-soft">{hero.label}</span>
                <span className="text-[1.5rem] font-semibold leading-tight tabular-nums tracking-tight text-ink wrap-anywhere">
                  {formatMoney(hero.amount ?? 0)}
                </span>
                <span className="text-[0.6875rem] text-muted">{hero.hint}</span>
              </span>
            </li>
          ))}
        </ul>

        <div className="grid gap-px bg-border-subtle lg:grid-cols-3">
          <MoneyFlow
            title="Seller settlements"
            to={reach('/admin/settlements')}
            linkLabel="Settlement"
            steps={[
              ['On hold', finance.seller.held, 'Inside the replacement window or hold period'],
              ['Payable', finance.seller.payable, 'Claimable now'],
              ['Paying out', finance.seller.processing],
              ['Paid', finance.seller.paid],
            ]}
          />
          <MoneyFlow
            title="Affiliate commissions"
            to={reach('/admin/payouts')}
            linkLabel="Payouts"
            steps={[
              ['Approved', finance.affiliate.approved],
              ['Payable', finance.affiliate.payable],
              ['Paid', finance.affiliate.paid],
            ]}
            after={[['Reversed', finance.affiliate.reversed]]}
          />
          <MoneyFlow
            title="Platform"
            to={reach('/admin/reconciliation')}
            linkLabel="Reconciliation"
            steps={[
              ['Gross settled', finance.platform.grossSettled],
              ['Product commission', finance.platform.feesEarned, '0% on new sales'],
            ]}
            after={[
              ['Reversed', finance.platform.reversed],
              ['Payouts failed', payoutsFailed, null, payoutsFailed > 0 ? 'danger' : undefined],
            ]}
          />
        </div>

        <p className="flex items-start gap-2 border-t border-border-subtle bg-surface-muted px-4 py-2.5 text-xs text-muted sm:px-5">
          <SectionIcon name="/admin/audit" className="mt-px size-3.5" />
          <span>
            Every money figure here is the settlement ledger, aggregated by the same query the
            settlement screen runs — not an approximation of it. Seller and affiliate balances are
            separate and are never combined.
          </span>
        </p>
      </div>
    </section>
  );
}

/** Amounts in the order money moves, then any outside the flow. */
function MoneyFlow({ title, to, linkLabel, steps, after = [] }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col bg-surface px-4 py-4 sm:px-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {to && (
          <Link to={to} className="text-xs font-semibold">
            {linkLabel} <span aria-hidden="true">→</span>
          </Link>
        )}
      </div>

      <ol className="mt-3 flex flex-col">
        {steps.map(([label, amount, hint], index) => (
          <li key={label} className="relative flex gap-3 pb-3 last:pb-0">
            <span aria-hidden="true" className="relative flex w-3 shrink-0 justify-center">
              <span className={cn('mt-1.5 size-2.5 rounded-full border-2', amount > 0 ? 'border-brand-600 bg-brand-600' : 'border-border-strong bg-surface')} />
              {index < steps.length - 1 && <span className="absolute top-4 -bottom-1 w-px bg-border-strong" />}
            </span>
            <span className="flex min-w-0 flex-1 items-baseline justify-between gap-3">
              <span className="min-w-0 text-sm text-ink-soft">
                {label}
                {hint && <span className="block text-xs text-muted">{hint}</span>}
              </span>
              <span className={cn('shrink-0 text-sm font-semibold tabular-nums', amount > 0 ? 'text-ink' : 'text-muted')}>
                {formatMoney(amount ?? 0)}
              </span>
            </span>
          </li>
        ))}
      </ol>

      {after.length > 0 && (
        <dl className="mt-3 flex flex-col divide-y divide-border-subtle border-t border-border-subtle">
          {after.map(([label, amount, hint, tone]) => (
            <div key={label} className="flex items-baseline justify-between gap-3 py-2 last:pb-0">
              <dt className="min-w-0 text-sm text-ink-soft">
                {label}
                {hint && <span className="block text-xs text-muted">{hint}</span>}
              </dt>
              <dd
                className={cn(
                  'shrink-0 text-sm font-semibold tabular-nums',
                  tone === 'danger' ? 'text-danger' : amount > 0 ? 'text-ink' : 'text-muted',
                )}
              >
                {formatMoney(amount ?? 0)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

/* ========================================================================== *
 * Loading
 * ========================================================================== */

/**
 * The loading state has the page's shape, so the figures land without a jump
 * — and, crucially, it claims nothing. "All queues clear" is only said once the
 * counts have actually arrived.
 */
function DashboardSkeleton() {
  return (
    <Container className="flex flex-col gap-7">
      <span className="sr-only" role="status">
        Loading the console…
      </span>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-4 w-56 max-w-full" />
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="overflow-hidden rounded-card border border-border-subtle bg-surface">
          <div className="border-b border-border-subtle px-5 py-4">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="mt-2 h-3.5 w-64 max-w-full" />
          </div>
          <div className="grid gap-px bg-border-subtle sm:grid-cols-2">
            {Array.from({ length: 6 }, (_, row) => (
              <div key={row} className="flex items-center gap-3 bg-surface px-5 py-3.5">
                <Skeleton className="size-9 rounded-lg" />
                <div className="flex flex-1 flex-col gap-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-40 max-w-full" />
                </div>
                <Skeleton className="h-6 w-6" />
              </div>
            ))}
          </div>
        </div>
        <div className="overflow-hidden rounded-card border border-border-subtle bg-surface">
          <div className="border-b border-border-subtle px-5 py-4">
            <Skeleton className="h-5 w-36" />
          </div>
          {Array.from({ length: 4 }, (_, row) => (
            <div key={row} className="flex items-center gap-3 border-b border-border-subtle px-5 py-3.5 last:border-0">
              <Skeleton className="size-8 rounded-lg" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-3 w-44 max-w-full" />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-card bg-brand-950/10 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, cell) => (
          <div key={cell} className="flex flex-col gap-2 bg-brand-950/[0.04] p-5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-7 w-12" />
            <Skeleton className="h-3 w-20" />
          </div>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        {[0, 1].map((panel) => (
          <Skeleton key={panel} className="h-52 w-full rounded-card" />
        ))}
      </div>
    </Container>
  );
}

/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

function SectionHeading({ id, title, hint }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 id={id} className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-soft">
        {title}
      </h2>
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </div>
  );
}

function StatusPill({ tone, icon, children }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold',
        tone === 'success' ? 'bg-success/10 text-success' : 'bg-warning/12 text-warning',
      )}
    >
      <SectionIcon name={icon} className="size-3.5" />
      {children}
    </span>
  );
}

function RefreshIcon({ className }) {
  return <SectionIcon name="/admin/reconciliation" className={className} />;
}

/** "2 out of stock · 1 suspended", skipping zeros. Only the endpoint's counts. */
function joinCounts(parts) {
  return parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : (many ?? one)}`)
    .join(' · ');
}

export default AdminDashboard;
