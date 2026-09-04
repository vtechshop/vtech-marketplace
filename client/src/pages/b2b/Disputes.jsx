import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useDisputes } from '@/features/b2b/useFulfillment';
import { DisputeThread } from '@/features/b2b/DisputeThread';
import { REASON_LABELS, STATUS_TONES, disputeStatusLabel } from '@/features/b2b/disputeDisplay';

/**
 * Dispute list and detail, for whichever side is looking.
 *
 * `scope` is passed in by the route rather than inferred from the session,
 * because an account can hold both roles — the audience of a page is decided by
 * the URL it was reached through, exactly as it is on the API.
 */

export function DisputeList({ scope = 'customer' }) {
  useDocumentTitle('Disputes');

  const { data, isPending, isError, error, refetch } = useDisputes(scope, { page: 1, limit: 20 });
  const base = scope === 'vendor' ? '/vendor/b2b/disputes' : '/b2b/disputes';

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Disputes</h1>
        <p className="mt-1 text-sm text-muted">
          {scope === 'vendor'
            ? 'Complaints raised by buyers against your orders.'
            : 'Complaints you have raised about a wholesale order.'}
        </p>
      </header>

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading disputes…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load disputes">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState
          title="No disputes"
          description={
            scope === 'vendor'
              ? 'Nothing has been raised against your orders.'
              : 'You can raise one from a wholesale order once it has shipped.'
          }
        />
      )}

      {data?.items.map((dispute) => (
        <Card key={dispute.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link to={`${base}/${dispute.id}`} className="font-medium text-ink hover:underline">
                  {dispute.disputeNumber}
                </Link>
                <Badge tone={STATUS_TONES[dispute.status] ?? 'neutral'}>
                  {disputeStatusLabel(dispute.status)}
                </Badge>
                <Badge>{REASON_LABELS[dispute.reason] ?? dispute.reason}</Badge>
              </div>
              <p className="mt-1 line-clamp-2 text-sm text-muted">{dispute.description}</p>
              <p className="text-xs text-muted">
                Raised {new Date(dispute.openedAt).toLocaleDateString()} ·{' '}
                {dispute.responses.length}{' '}
                {dispute.responses.length === 1 ? 'response' : 'responses'}
              </p>
            </div>
            <Link to={`${base}/${dispute.id}`}>
              <Button variant="secondary" size="sm">
                Open
              </Button>
            </Link>
          </Card.Body>
        </Card>
      ))}
    </Container>
  );
}

export function DisputeDetail({ scope = 'customer' }) {
  const { disputeId } = useParams();
  useDocumentTitle('Dispute');

  const base = scope === 'vendor' ? '/vendor/b2b/disputes' : '/b2b/disputes';

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to={base} className="hover:underline">
          Disputes
        </Link>{' '}
        / {disputeId.slice(-6)}
      </nav>

      <DisputeThread scope={scope} disputeId={disputeId} />
    </Container>
  );
}

export function BuyerDisputeList() {
  return <DisputeList scope="customer" />;
}

export function BuyerDisputeDetail() {
  return <DisputeDetail scope="customer" />;
}

export function VendorDisputeList() {
  return <DisputeList scope="vendor" />;
}

export function VendorDisputeDetail() {
  return <DisputeDetail scope="vendor" />;
}

export default BuyerDisputeList;
