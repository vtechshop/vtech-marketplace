import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useAffiliateCommissions, useAffiliateCommission } from '@/features/affiliate/useAffiliate';
import {
  COMMISSION_EXPLANATIONS,
  commissionLabel,
  commissionTone,
  formatRateBasisPoints,
} from '@/features/affiliate/commissionDisplay';

/**
 * The affiliate's commission ledger.
 *
 * Every row shows the GROSS amount and, where they differ, what was reversed —
 * because the number that matters to an affiliate is what they will actually be
 * paid, and a list that showed only the gross would make a refund look like a
 * disappearing act.
 *
 * There is no order link and no customer anywhere on this page. The API does
 * not return either, deliberately: an affiliate is owed a figure and an
 * explanation of how it was reached, not the buyer's shopping.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  { value: 'PENDING', label: 'Awaiting delivery' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'PAYABLE', label: 'Cleared' },
  { value: 'PAID', label: 'Paid' },
  { value: 'REVERSED', label: 'Reversed' },
];

export function AffiliateCommissions() {
  useDocumentTitle('Commissions');

  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const params = { page, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useAffiliateCommissions(params);

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/affiliate" className="hover:underline">
          Affiliate
        </Link>{' '}
        / Commissions
      </nav>

      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Commissions</h1>
        <p className="mt-1 text-sm text-muted">
          Every commission you have earned, and what happened to it.
        </p>
      </header>

      <Select
        label="Filter by status"
        value={status}
        onChange={(event) => {
          setStatus(event.target.value);
          setPage(1);
        }}
        options={STATUS_FILTERS}
        containerClassName="max-w-xs"
      />

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading commissions…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load your commissions">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState
          title={status ? 'Nothing with that status' : 'Nothing earned yet'}
          description={
            status
              ? 'Try a different filter.'
              : 'A commission appears when an order from your referral link is paid for.'
          }
        />
      )}

      {data?.items.length > 0 && (
        <div className="overflow-x-auto rounded-card border border-border-subtle bg-surface shadow-soft">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-border-subtle bg-surface-muted text-left text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Goods value</th>
                <th className="px-4 py-3 text-right">Rate</th>
                <th className="px-4 py-3 text-right">You earn</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((commission) => (
                <tr key={commission.id} className="border-b border-border-subtle last:border-0">
                  <td className="px-4 py-3">
                    <span className="block font-medium text-ink">{commission.orderNumber}</span>
                    <span className="text-xs text-muted">
                      {new Date(commission.createdAt).toLocaleDateString()} · {commission.channel}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone={commissionTone(commission.status)}>
                      {commissionLabel(commission.status)}
                    </Badge>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-muted">
                    {formatMoney(commission.basisAmount)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-muted">
                    {formatRateBasisPoints(commission.rateBasisPoints)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className="block tabular-nums font-semibold text-ink">
                      {formatMoney(commission.netAmount)}
                    </span>
                    {commission.reversedAmount > 0 && (
                      <span className="text-xs text-danger">
                        −{formatMoney(commission.reversedAmount)} reversed
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link to={`/affiliate/commissions/${commission.id}`}>
                      <Button variant="ghost" size="sm">
                        Open
                      </Button>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data?.pagination && data.pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={!data.pagination.hasPrevPage}
            onClick={() => setPage((current) => current - 1)}
          >
            Previous
          </Button>
          <span className="text-sm tabular-nums text-muted">
            Page {data.pagination.page} of {data.pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!data.pagination.hasNextPage}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </Container>
  );
}

/**
 * One commission, with the arithmetic shown.
 *
 * Basis, rate and result are all on screen, because "why is this the amount?"
 * is the only question a commission detail page exists to answer.
 */
export function AffiliateCommissionDetail() {
  const { commissionId } = useParams();
  const { data, isPending, isError, error } = useAffiliateCommission(commissionId);

  useDocumentTitle('Commission');

  if (isPending) return <PageLoader label="Loading…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Commission not found' : 'Could not load this commission'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404
            ? 'This commission does not exist, or it is not yours.'
            : error.message}
        </p>
        <Link to="/affiliate/commissions">
          <Button variant="secondary">Back to commissions</Button>
        </Link>
      </Container>
    );
  }

  const { commission } = data;

  return (
    <Container size="narrow" className="flex flex-col gap-6 py-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/affiliate/commissions" className="hover:underline">
          Commissions
        </Link>{' '}
        / {commission.orderNumber}
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{commission.orderNumber}</h1>
          <p className="mt-1 text-sm text-muted">
            {new Date(commission.createdAt).toLocaleString()} · {commission.channel}
          </p>
        </div>
        <Badge tone={commissionTone(commission.status)}>{commissionLabel(commission.status)}</Badge>
      </header>

      <Alert tone={commission.status === 'REVERSED' ? 'warning' : 'info'}>
        <p className="text-sm">
          {COMMISSION_EXPLANATIONS[commission.status] ?? 'No further information.'}
        </p>
      </Alert>

      <Card>
        <Card.Header title="How this was calculated" />
        <Card.Body className="flex flex-col gap-1 text-sm">
          <Row label="Goods value on the order" value={formatMoney(commission.basisAmount)} />
          <Row label="Your rate" value={formatRateBasisPoints(commission.rateBasisPoints)} />
          <div className="mt-1 flex items-baseline justify-between border-t border-border-subtle pt-2">
            <span className="text-muted">Commission</span>
            <span className="tabular-nums text-ink">{formatMoney(commission.amount)}</span>
          </div>
          {commission.reversedAmount > 0 && (
            <Row label="Reversed" value={`− ${formatMoney(commission.reversedAmount)}`} />
          )}
          <div className="mt-1 flex items-baseline justify-between border-t border-border-subtle pt-2">
            <span className="font-medium text-ink">You earn</span>
            <span className="font-display text-xl font-semibold tabular-nums text-ink">
              {formatMoney(commission.netAmount)}
            </span>
          </div>
          <p className="mt-2 text-xs text-muted">
            Commission is calculated on the goods value only — not tax, which the marketplace remits
            to the government, and not delivery, which pays the courier.
          </p>
        </Card.Body>
      </Card>

      {commission.reversals.length > 0 && (
        <Card>
          <Card.Header title="Reversals" description="Nothing is deleted; each one is recorded." />
          <Card.Body className="flex flex-col gap-2">
            {commission.reversals.map((reversal) => (
              <div
                key={reversal.id}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="min-w-0">
                  <p className="text-sm text-ink">{reversal.reason}</p>
                  <p className="text-xs text-muted">{new Date(reversal.at).toLocaleString()}</p>
                </div>
                <span className="tabular-nums text-sm text-danger">
                  − {formatMoney(reversal.amount)}
                </span>
              </div>
            ))}
          </Card.Body>
        </Card>
      )}

      <Card>
        <Card.Header title="History" />
        <Card.Body>
          <ol className="flex flex-col gap-2">
            {commission.timeline.map((event, index) => (
              <li
                // Append-only and never reordered, so the index is stable here.
                // eslint-disable-next-line react/no-array-index-key
                key={`${event.status}-${index}`}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border-subtle pb-2 last:border-0"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Badge tone={commissionTone(event.status)}>{commissionLabel(event.status)}</Badge>
                  {event.note && <span className="truncate text-sm text-muted">{event.note}</span>}
                </div>
                <time className="shrink-0 text-xs tabular-nums text-muted">
                  {new Date(event.at).toLocaleString()}
                </time>
              </li>
            ))}
          </ol>
        </Card.Body>
      </Card>
    </Container>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="tabular-nums text-ink">{value}</span>
    </div>
  );
}

export default AffiliateCommissions;
