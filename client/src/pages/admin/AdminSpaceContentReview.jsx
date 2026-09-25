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
import { useContentQueue, useApproveContent, useRejectContent } from '@/features/spaces/useSpaces';

/**
 * Moderating the creative a paid winner wants to run.
 *
 * WHAT APPROVING ACTUALLY DOES
 * ----------------------------
 * It takes a SNAPSHOT. `approvedContent` is what will serve, and it is written
 * only here, from the working copy at this instant — so a vendor cannot get
 * bland creative approved and then swap it. A revision goes back into this
 * queue while the approved version keeps running.
 *
 * Declining requires a reason, because the vendor has to know what to change.
 * The server requires one too; this form is not the enforcement.
 */

const STATUS_FILTERS = [
  { value: 'SUBMITTED', label: 'Awaiting review' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Changes requested' },
  { value: 'DRAFT', label: 'Draft' },
];

export function AdminSpaceContentReview() {
  useDocumentTitle('Ad creative');

  const [params, setParams] = useState({ page: 1, limit: 20, approvalStatus: 'SUBMITTED' });
  const { data, isPending, isError, error, refetch } = useContentQueue(params);

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Ad creative</h1>
        <p className="mt-1 text-sm text-muted">
          What paid winners want to show in the placement they bought. Approving takes a snapshot —
          that snapshot is what runs, and a later edit does not change it until you approve again.
        </p>
      </header>

      <Card>
        <Card.Header>
          <Select
            label="Filter by status"
            value={params.approvalStatus}
            onChange={(event) =>
              setParams((current) => ({ ...current, page: 1, approvalStatus: event.target.value }))
            }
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
            <Alert tone="danger" title="Could not load the queue">
              <p className="text-sm">{error?.message}</p>
              <Button variant="secondary" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && data.items.length === 0 && (
            <EmptyState
              title="Nothing to review"
              description="Creative appears here once a winner has paid and submitted it."
            />
          )}

          {!isPending && !isError && data.items.length > 0 && (
            <ul className="divide-y divide-border">
              {data.items.map((booking) => (
                <ReviewRow key={booking.id} booking={booking} />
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

function ReviewRow({ booking }) {
  const approve = useApproveContent();
  const reject = useRejectContent();

  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState(null);

  const busy = approve.isPending || reject.isPending;
  const content = booking.content ?? {};
  const pending = booking.approvalStatus === 'SUBMITTED';

  const run = async (action) => {
    setFailure(null);
    try {
      await action();
    } catch (err) {
      setFailure(err.message);
    }
  };

  return (
    <li className="flex flex-col gap-3 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">{booking.space?.name ?? 'Placement'}</span>
        <Badge tone="neutral">{booking.period}</Badge>
        <Badge tone={booking.approvalStatus === 'APPROVED' ? 'success' : 'info'}>
          {booking.approvalStatus}
        </Badge>
        <span className="ml-auto text-sm text-ink">{formatMoney(booking.winningAmount)}</span>
      </div>

      <dl className="grid gap-3 rounded-lg bg-surface-muted p-3 text-sm sm:grid-cols-2">
        <Field label="Seller" value={booking.sellerId} />
        <Field label="Space" value={booking.space?.key} />
        <Field label="Product" value={content.product ?? '—'} />
        <Field label="Headline" value={content.headline ?? '—'} />
        <Field label="Supporting line" value={content.subtext ?? '—'} />
        <Field label="Link" value={content.ctaUrl ?? '—'} />
      </dl>

      {booking.approvedContent && (
        <p className="text-xs text-muted">
          Currently running: {booking.approvedContent.headline ?? 'no headline'} — it keeps running
          until this revision is approved.
        </p>
      )}

      {failure && <Alert tone="danger">{failure}</Alert>}

      {pending && (
        <div className="flex flex-wrap items-end justify-end gap-2">
          <Input
            label="Reason (required to decline)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            hint="The seller sees this."
          />
          <Button
            variant="danger"
            disabled={busy || !reason.trim()}
            isLoading={reject.isPending}
            onClick={() =>
              run(() => reject.mutateAsync({ bookingId: booking.id, reason: reason.trim() }))
            }
          >
            Decline
          </Button>
          <Button
            disabled={busy}
            isLoading={approve.isPending}
            onClick={() => run(() => approve.mutateAsync({ bookingId: booking.id }))}
          >
            Approve
          </Button>
        </div>
      )}
    </li>
  );
}

function Field({ label, value }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-ink">{value ?? '—'}</dd>
    </div>
  );
}

export default AdminSpaceContentReview;
