import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useVendorRfqs, useVendorQuotations } from '@/features/b2b/useB2B';
import { rfqTone, rfqLabel, quoteTone, quoteLabel } from '@/features/b2b/status';

/**
 * The supplier's procurement desk.
 *
 * Two queues on one page: requests waiting for a response, and quotations
 * already out. A supplier's question on arrival is "what needs answering", so
 * unanswered requests come first and are visually distinct from ones already
 * quoted.
 */
export function VendorRfqs() {
  useDocumentTitle('Quotation requests');

  const rfqs = useVendorRfqs({ page: 1, limit: 20 });
  const quotations = useVendorQuotations({ page: 1, limit: 20 });

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Quotation requests</h1>
        <p className="mt-1 text-sm text-muted">
          Requests from business buyers, and the quotations you have sent back.
        </p>
      </header>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Inbox</h2>

        {rfqs.isPending && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted">
            <Spinner size="sm" /> Loading requests…
          </div>
        )}

        {rfqs.isError && (
          <Alert tone="danger" title="Could not load your inbox">
            <p>{rfqs.error.message}</p>
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => rfqs.refetch()}>
              Try again
            </Button>
          </Alert>
        )}

        {!rfqs.isPending && !rfqs.isError && rfqs.data.items.length === 0 && (
          <EmptyState
            title="No requests yet"
            description="When a business buyer asks you for a quotation, it appears here."
          />
        )}

        {rfqs.data?.items.map((rfq) => (
          <Card key={rfq.id}>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/vendor/b2b/rfqs/${rfq.id}`}
                    className="font-medium text-ink hover:underline"
                  >
                    {rfq.rfqNumber}
                  </Link>
                  <Badge tone={rfqTone(rfq.status)}>{rfqLabel(rfq.status)}</Badge>
                  {!rfq.viewedAt && <Badge tone="brand">New</Badge>}
                </div>
                <p className="mt-1 truncate text-sm text-muted">
                  {rfq.lines.map((line) => `${line.name} × ${line.quantity}`).join(', ')}
                </p>
                {rfq.delivery.city && (
                  <p className="text-xs text-muted">Deliver to {rfq.delivery.city}</p>
                )}
              </div>
              <Link to={`/vendor/b2b/rfqs/${rfq.id}`}>
                <Button variant="secondary" size="sm">
                  {rfq.quotationCount > 0 ? 'Open' : 'Respond'}
                </Button>
              </Link>
            </Card.Body>
          </Card>
        ))}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">
          Quotations you have sent
        </h2>

        {quotations.isPending && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted">
            <Spinner size="sm" /> Loading quotations…
          </div>
        )}

        {!quotations.isPending && quotations.data?.items.length === 0 && (
          <p className="py-2 text-sm text-muted">Nothing sent yet.</p>
        )}

        {quotations.data?.items.map((quotation) => (
          <Card key={quotation.id}>
            <Card.Body className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/vendor/b2b/rfqs/${quotation.rfqId}`}
                    className="font-medium text-ink hover:underline"
                  >
                    {quotation.quotationNumber}
                  </Link>
                  <Badge tone={quoteTone(quotation.status)}>{quoteLabel(quotation.status)}</Badge>
                  {quotation.isFinal && <Badge tone="warning">Final</Badge>}
                </div>
                <p className="mt-1 text-sm text-muted">
                  v{quotation.versionCount}
                  {quotation.orderId ? ' · converted to an order' : ''}
                </p>
              </div>
              {quotation.grandTotal != null && (
                <span className="tabular-nums font-semibold text-ink">
                  {formatMoney(quotation.grandTotal)}
                </span>
              )}
            </Card.Body>
          </Card>
        ))}
      </section>
    </Container>
  );
}

export default VendorRfqs;
