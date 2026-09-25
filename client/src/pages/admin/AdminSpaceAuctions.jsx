import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import {
  useSpaceAuctions,
  useAuctionBids,
  useCloseAuction,
  useAwardAuction,
  useCancelAuction,
  useRunAuctionHousekeeping,
} from '@/features/spaces/useSpaces';

/**
 * Monthly placement auction oversight.
 *
 * Step 2 of the fixed-placement system. An administrator watches the bidding,
 * sees WHO bid, and can close or award early.
 *
 * THIS IS THE ONE SURFACE THAT SHOWS BIDDER IDENTITY
 * --------------------------------------------------
 * The vendor side publishes the leading AMOUNT and nothing else — not the
 * bidder, not the list. That asymmetry is enforced by the server rendering two
 * different objects, so nothing on this page could leak into a vendor response
 * even if it were rendered there by mistake.
 *
 * NOTHING HERE DECIDES AN OUTCOME
 * -------------------------------
 * Close and award call the same service path the cron calls, so a manual
 * intervention cannot produce a result the automatic sweep could not. There is
 * no bid action, because an auction the house can enter is not an auction.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'SCHEDULED', label: 'Scheduled' },
  { value: 'OPEN', label: 'Open for bids' },
  { value: 'CLOSED', label: 'Closed, awaiting award' },
  { value: 'AWARDED', label: 'Awarded' },
  { value: 'UNSOLD', label: 'Unsold' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

const TONES = {
  SCHEDULED: 'neutral',
  OPEN: 'info',
  CLOSED: 'warning',
  AWARDED: 'success',
  UNSOLD: 'neutral',
  CANCELLED: 'danger',
};

const LABELS = {
  SCHEDULED: 'Scheduled',
  OPEN: 'Open',
  CLOSED: 'Closed',
  AWARDED: 'Awarded',
  UNSOLD: 'Unsold',
  CANCELLED: 'Cancelled',
};

export function AdminSpaceAuctions() {
  useDocumentTitle('Placement auctions');

  const [params, setParams] = useState({ page: 1, limit: 20 });
  const [selectedId, setSelectedId] = useState(null);

  const { data, isPending, isError, error, refetch } = useSpaceAuctions(params);
  const housekeeping = useRunAuctionHousekeeping();

  const setStatus = (status) =>
    setParams((current) => ({ ...current, page: 1, ...(status ? { status } : { status: undefined }) }));

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Placement auctions</h1>
          <p className="mt-1 text-sm text-muted">
            One sponsored space, one month, one winner. Bidding is open on amount and closed on
            identity — vendors never see who they are bidding against.
          </p>
        </div>
        <Button
          variant="secondary"
          isLoading={housekeeping.isPending}
          onClick={() => housekeeping.mutate({})}
        >
          Run housekeeping
        </Button>
      </header>

      {housekeeping.isError && <Alert tone="danger">{housekeeping.error.message}</Alert>}
      {housekeeping.isSuccess && (
        <Alert tone="success">
          Generated {housekeeping.data?.generated?.created ?? 0} · opened{' '}
          {housekeeping.data?.opened?.opened ?? 0} · closed {housekeeping.data?.closed?.closed ?? 0}{' '}
          · awarded {housekeeping.data?.awarded?.awarded ?? 0}
        </Alert>
      )}

      <Card>
        <Card.Header>
          <Select
            label="Filter by status"
            value={params.status ?? ''}
            onChange={(event) => setStatus(event.target.value)}
            options={STATUS_FILTERS}
          />
        </Card.Header>
        <Card.Body>
          {isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}

          {/*
            Guarded before anything reads `data` — `isPending` goes false on an
            error too, so checking it alone would treat a failure as a success.
          */}
          {!isPending && isError && (
            <Alert tone="danger" title="Could not load auctions">
              <p className="text-sm">{error?.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && data.items.length === 0 && (
            <EmptyState
              title="No auctions yet"
              description="Auctions are generated three months ahead for every active space. Run housekeeping to create them."
            />
          )}

          {!isPending && !isError && data.items.length > 0 && (
            <ul className="divide-y divide-border">
              {data.items.map((auction) => (
                <li key={auction.id} className="py-3">
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center gap-3 text-left"
                    onClick={() => setSelectedId(selectedId === auction.id ? null : auction.id)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">
                          {auction.space?.name ?? 'Space'}
                        </span>
                        <Badge tone={TONES[auction.status] ?? 'neutral'}>
                          {LABELS[auction.status] ?? auction.status}
                        </Badge>
                        <Badge tone="neutral">{auction.period}</Badge>
                      </div>
                      <p className="mt-0.5 font-mono text-xs text-muted">{auction.space?.key}</p>
                    </div>

                    <div className="text-right text-sm">
                      <div className="text-xs uppercase tracking-wide text-muted">Highest bid</div>
                      <div className="text-ink">
                        {auction.highestBid ? formatMoney(auction.highestBid.amount) : '—'}
                      </div>
                    </div>

                    <div className="text-right text-sm">
                      <div className="text-xs uppercase tracking-wide text-muted">Bids</div>
                      <div className="text-ink">{auction.bidCount}</div>
                    </div>
                  </button>

                  {selectedId === auction.id && <AuctionDetail auction={auction} />}
                </li>
              ))}
            </ul>
          )}

          {!isPending && !isError && data.pagination && data.pagination.totalPages > 1 && (
            <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
              <Button
                variant="secondary"
                disabled={params.page <= 1}
                onClick={() => setParams((p) => ({ ...p, page: p.page - 1 }))}
              >
                Previous
              </Button>
              <span className="text-sm text-muted">
                Page {data.pagination.page} of {data.pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                disabled={params.page >= data.pagination.totalPages}
                onClick={() => setParams((p) => ({ ...p, page: p.page + 1 }))}
              >
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>
    </Container>
  );
}

function AuctionDetail({ auction }) {
  const bids = useAuctionBids(auction.id);
  const close = useCloseAuction();
  const award = useAwardAuction();
  const cancel = useCancelAuction();

  const [reason, setReason] = useState('');

  const busy = close.isPending || award.isPending || cancel.isPending;
  const failure = close.error ?? award.error ?? cancel.error;

  return (
    <div className="mt-3 flex flex-col gap-4 rounded-lg bg-surface-muted p-4">
      {failure && <Alert tone="danger">{failure.message}</Alert>}

      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <Field label="Reserve" value={formatMoney(auction.reservePrice)} />
        <Field
          label="Bidding closes"
          value={new Date(auction.bidsCloseAt).toLocaleString()}
        />
        <Field
          label="Runs"
          value={`${new Date(auction.periodStart).toLocaleDateString()} — ${new Date(
            auction.periodEnd,
          ).toLocaleDateString()}`}
        />
        <Field
          label="Winner"
          value={auction.winnerId ? `${auction.winnerId} (${formatMoney(auction.winningAmount)})` : '—'}
        />
        <Field
          label="Payment due"
          value={auction.paymentDeadlineAt ? new Date(auction.paymentDeadlineAt).toLocaleString() : '—'}
        />
        <Field
          label="Settled"
          value={auction.winnerSettledAt ? new Date(auction.winnerSettledAt).toLocaleString() : 'Not yet'}
        />
      </dl>

      {/* -------------------------------------------------- bid history */}
      <div>
        <h3 className="text-sm font-medium text-ink">Bid history</h3>
        {bids.isPending && (
          <div className="flex items-center gap-2 py-3 text-sm text-muted">
            <Spinner size="sm" /> Loading…
          </div>
        )}
        {!bids.isPending && bids.isError && (
          <Alert tone="danger" className="mt-2">
            {bids.error?.message}
          </Alert>
        )}
        {!bids.isPending && !bids.isError && bids.data.items.length === 0 && (
          <p className="mt-1 text-sm text-muted">No bids were placed.</p>
        )}
        {!bids.isPending && !bids.isError && bids.data.items.length > 0 && (
          <ul className="mt-2 divide-y divide-border text-sm">
            {bids.data.items.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="flex-1 font-mono text-xs text-muted">{row.sellerId}</span>
                <span className="text-ink">{formatMoney(row.amount)}</span>
                <Badge tone={row.status === 'WON' ? 'success' : 'neutral'}>{row.status}</Badge>
                <span className="text-xs text-muted">
                  {new Date(row.placedAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ---------------------------------------------------- actions */}
      <div className="flex flex-wrap items-end justify-end gap-2">
        {auction.status === 'OPEN' && (
          <Button
            variant="secondary"
            disabled={busy}
            isLoading={close.isPending}
            onClick={() => close.mutate({ auctionId: auction.id })}
          >
            Close bidding
          </Button>
        )}
        {auction.status === 'CLOSED' && (
          <Button
            disabled={busy}
            isLoading={award.isPending}
            onClick={() => award.mutate({ auctionId: auction.id })}
          >
            Award
          </Button>
        )}
        {!['CANCELLED', 'UNSOLD'].includes(auction.status) && (
          <>
            <Input
              label="Reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              hint="Recorded against the cancellation."
            />
            <Button
              variant="danger"
              disabled={busy}
              isLoading={cancel.isPending}
              onClick={() =>
                cancel.mutate({ auctionId: auction.id, reason: reason.trim() || undefined })
              }
            >
              Cancel auction
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value ?? '—'}</dd>
    </div>
  );
}

export default AdminSpaceAuctions;
