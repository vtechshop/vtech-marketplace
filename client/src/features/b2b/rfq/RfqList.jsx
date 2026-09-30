import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/features/notifications/notificationDisplay';
import { useMyRfqs, useVendorRfqs, useRfqSummary } from '@/features/b2b/useB2B';
import { AttentionPill, RfqThumb, StageBadge, UnreadDot } from './RfqBits';
import { VIEW_OPTIONS, counterpartyLabel, isView, requestTitle, totalQuantity, unitWord } from './rfqDisplay';

/**
 * Every request, for either side of it, in one list.
 *
 * Replaces the buyer's separate "requests", "quotations", "counter-offers" and
 * "accepted" tabs and the supplier's two queues: a request and its quotation
 * are one conversation, so they are one row — with where it stands, and whether
 * it is waiting on the person reading.
 *
 * The filter is in the URL (`?view=`), so a filtered list survives a reload
 * and can be linked to; the counts on the chips are the server's, over the same
 * rows the chips show.
 */
export function RfqList({ audience, limit = 20, showFilters = true, emptyAction }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('view');
  const view = isView(requested) ? requested : 'all';

  const scope = audience === 'SELLER' ? 'vendor' : 'customer';
  const summary = useRfqSummary(scope, { enabled: showFilters });

  const setView = (next) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'all') params.delete('view');
    else params.set('view', next);
    setSearchParams(params);
  };

  return (
    <div className="flex flex-col gap-4">
      {showFilters && (
        <nav aria-label="Filter requests" className="scroll-row -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <ul className="flex w-max gap-1.5 pb-0.5">
            {VIEW_OPTIONS.map((option) => {
              const active = view === option.value;
              const count = summary.data?.[option.value];
              return (
                <li key={option.value}>
                  <button
                    type="button"
                    onClick={() => setView(option.value)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-sm font-semibold transition-colors',
                      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
                      active
                        ? 'border-trade-900 bg-trade-900 text-white'
                        : 'border-border-subtle bg-surface text-ink-soft hover:border-border-strong hover:text-ink',
                    )}
                  >
                    {option.label}
                    {count != null && (
                      <span
                        className={cn(
                          'min-w-5 rounded-full px-1.5 text-center text-xs tabular-nums',
                          active
                            ? 'bg-white/15 text-white'
                            : option.value === 'action' && count > 0
                              ? 'bg-brand-600 text-white'
                              : 'bg-surface-sunken text-muted',
                        )}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      {/* Keyed on the view so a new filter starts at page one. */}
      <RfqRows key={view} audience={audience} view={view} limit={limit} emptyAction={emptyAction} />
    </div>
  );
}

function RfqRows({ audience, view, limit, emptyAction }) {
  const [page, setPage] = useState(1);
  const params = { page, limit, ...(view !== 'all' && { view }) };
  const buyerQuery = useMyRfqs(params, { enabled: audience === 'BUYER' });
  const sellerQuery = useVendorRfqs(params, { enabled: audience === 'SELLER' });
  const { data, isPending, isError, error, refetch } = audience === 'SELLER' ? sellerQuery : buyerQuery;

  if (isPending) {
    return (
      <div role="status" aria-live="polite" className="flex flex-col gap-3">
        <span className="sr-only">Loading requests…</span>
        {[0, 1, 2].map((index) => (
          <div key={index} aria-hidden="true" className="flex gap-3 rounded-xl border border-border-subtle bg-surface p-4">
            <Skeleton className="size-14 rounded-lg" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <Alert tone="danger" title="Could not load your requests">
        <p>{error?.message ?? 'Something went wrong.'}</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
          Try again
        </Button>
      </Alert>
    );
  }

  if (data.items.length === 0) {
    const filtered = view !== 'all';
    return (
      <EmptyState
        title={filtered ? 'Nothing here' : 'No RFQs yet'}
        description={
          filtered
            ? 'No requests match this filter right now.'
            : audience === 'SELLER'
              ? 'When a business buyer asks you for a quotation, it appears here.'
              : 'Request a quote on a wholesale product and the supplier’s reply will appear here.'
        }
        action={!filtered ? emptyAction : undefined}
      />
    );
  }

  const pagination = data.pagination;

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-3">
        {data.items.map((row) => (
          <li key={row.id}>
            <RfqRow row={row} audience={audience} />
          </li>
        ))}
      </ul>

      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
          <Button variant="secondary" size="sm" disabled={!pagination.hasPrevPage} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span className="text-sm tabular-nums text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button variant="secondary" size="sm" disabled={!pagination.hasNextPage} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </nav>
      )}
    </div>
  );
}

/**
 * One request: the product, where it stands, who has to move, and the terms on
 * the table. A card at every width; from `sm` the price and the way in sit to
 * the right of it rather than under it.
 */
export function RfqRow({ row, audience }) {
  const href = audience === 'SELLER' ? `/vendor/b2b/rfqs/${row.id}` : `/b2b/rfqs/${row.id}`;
  const quantity = row.latest?.quantity ?? totalQuantity(row.lines);
  const unit = row.lines[0]?.moqUnit;
  const required = row.progress?.attention === 'REQUIRED';

  return (
    <article
      className={cn(
        'grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-3 rounded-xl border bg-surface p-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center sm:gap-x-4 sm:p-4',
        required ? 'border-brand-300 shadow-soft' : 'border-border-subtle',
      )}
    >
      <RfqThumb src={row.lines[0]?.image} className="size-14 sm:size-16" />

      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <StageBadge progress={row.progress} />
          <AttentionPill progress={row.progress} />
        </div>
        <h3 className="font-sans text-[0.9375rem] leading-snug font-semibold tracking-normal text-ink">
          <Link to={href} className="break-words text-ink no-underline hover:text-brand-800 hover:underline">
            {requestTitle(row.lines)}
          </Link>
        </h3>
        <p className="flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-muted">
          <span className="font-mono">{row.rfqNumber}</span>
          <span aria-hidden="true">·</span>
          <span>{counterpartyLabel(row.counterparty, audience)}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {quantity} {unitWord(unit, quantity)}
          </span>
          <span aria-hidden="true">·</span>
          <span>Updated {relativeTime(row.lastActivityAt ?? row.updatedAt)}</span>
        </p>
        <UnreadDot count={row.unreadMessages} />
      </div>

      <div className="col-span-2 flex items-center justify-between gap-3 border-t border-border-subtle pt-3 sm:col-span-1 sm:flex-col sm:items-end sm:justify-center sm:border-0 sm:pt-0">
        <PriceSummary row={row} unit={unit} />
        <Link
          to={href}
          aria-label={`Open RFQ ${row.rfqNumber}`}
          className={buttonClassName({
            variant: required ? 'primary' : 'secondary',
            size: 'sm',
            className: cn('shrink-0 no-underline hover:no-underline', required && 'text-white hover:text-white'),
          })}
        >
          Open RFQ
        </Link>
      </div>
    </article>
  );
}

/** The terms on the table, or what the buyer hoped for, or nothing yet — never a guess. */
function PriceSummary({ row, unit }) {
  const { latest } = row;

  if (latest && latest.unitPrice != null) {
    const single = latest.lineCount === 1;
    return (
      <div className="flex flex-col sm:items-end">
        <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted">
          {latest.authorType === 'BUYER' ? 'Counter-offer' : 'Latest quote'}
        </span>
        <span className="text-base leading-6 font-bold tabular-nums text-ink">
          {single ? (
            <>
              {formatMoney(latest.unitPrice)}
              <span className="text-xs font-medium text-muted"> / {unitWord(unit, 1)}</span>
            </>
          ) : (
            formatMoney(latest.grandTotal)
          )}
        </span>
        {single && latest.grandTotal != null && (
          <span className="text-xs tabular-nums text-muted">{formatMoney(latest.grandTotal)} total</span>
        )}
      </div>
    );
  }

  const target = row.lines[0]?.targetUnitPrice;
  return (
    <div className="flex flex-col sm:items-end">
      <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted">
        {target != null ? 'Target price' : 'Price'}
      </span>
      <span className="text-sm font-semibold tabular-nums text-ink-soft">
        {target != null ? `${formatMoney(target)} / ${unitWord(unit, 1)}` : 'No quote yet'}
      </span>
    </div>
  );
}

export default RfqList;
