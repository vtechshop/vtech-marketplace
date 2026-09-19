import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/feedback/EmptyState';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useQuotationComparison } from '@/features/b2b/useB2B';
import { quoteTone, quoteLabel } from '@/features/b2b/status';

/**
 * Compare every quotation received against one request.
 *
 * Deliberately a TABLE rather than a set of cards. Comparison is the whole
 * purpose of the page, and comparison means reading down a column: total beside
 * total, lead time beside lead time. Cards would put the same numbers at
 * different heights and make the eye do work the layout should be doing.
 *
 * The cheapest total is marked, and only the total — not "best offer". Lead
 * time and payment terms routinely matter more than price in procurement, and
 * a badge that declares a winner would be the page making a commercial judgment
 * it is not entitled to make.
 */
export function CompareQuotations() {
  const { rfqId } = useParams();
  const { data, isPending, isError, error } = useQuotationComparison(rfqId);

  useDocumentTitle('Compare quotations');

  if (isPending) return <PageLoader label="Loading quotations…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Request not found' : 'Could not load the comparison'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This request does not exist, or it is not yours.' : error.message}
        </p>
        <Link to="/b2b">
          <Button variant="secondary">Back to procurement</Button>
        </Link>
      </Container>
    );
  }

  const { rfq, entries } = data;
  const priced = entries.filter((entry) => entry.currentVersion);
  const cheapest = priced.length
    ? Math.min(...priced.map((entry) => entry.currentVersion.totals.grandTotal))
    : null;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b" className="hover:underline">
          Procurement
        </Link>{' '}
        /{' '}
        <Link to={`/b2b/rfqs/${rfq.id}`} className="hover:underline">
          {rfq.rfqNumber}
        </Link>{' '}
        / Compare
      </nav>

      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Compare quotations</h1>
        <p className="mt-1 text-sm text-muted">
          {entries.length} {entries.length === 1 ? 'quotation' : 'quotations'} for {rfq.rfqNumber}
        </p>
      </header>

      {entries.length === 0 ? (
        <EmptyState
          title="No quotations yet"
          description="Nothing to compare until a supplier responds to this request."
          action={
            <Link to={`/b2b/rfqs/${rfq.id}`}>
              <Button variant="secondary">Back to the request</Button>
            </Link>
          }
        />
      ) : (
        <Card>
          <Card.Body className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-border-subtle bg-surface-muted text-left text-xs font-semibold uppercase tracking-[0.08em] text-muted">
                  <th className="py-2 pr-4">Quotation</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4 text-right">Total</th>
                  <th className="py-2 pr-4 text-right">Lead time</th>
                  <th className="py-2 pr-4">Payment terms</th>
                  <th className="py-2 pr-4">Valid until</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {entries.map(({ quotation, currentVersion }) => {
                  const total = currentVersion?.totals.grandTotal ?? null;
                  return (
                    <tr key={quotation.id} className="border-b border-border-subtle last:border-0">
                      <td className="py-3 pr-4">
                        <Link
                          to={`/b2b/quotations/${quotation.id}`}
                          className="font-medium text-ink hover:underline"
                        >
                          {quotation.quotationNumber}
                        </Link>
                        <span className="block text-xs text-muted">
                          v{quotation.versionCount}
                          {quotation.isFinal ? ' · final' : ''}
                        </span>
                      </td>
                      <td className="py-3 pr-4">
                        <Badge tone={quoteTone(quotation.status)}>
                          {quoteLabel(quotation.status)}
                        </Badge>
                      </td>
                      <td className="py-3 pr-4 text-right">
                        <span
                          className={`tabular-nums ${
                            total === cheapest ? 'font-semibold text-ink' : 'text-ink'
                          }`}
                        >
                          {total != null ? formatMoney(total) : '—'}
                        </span>
                        {total === cheapest && total != null && (
                          <span className="ml-2 align-middle">
                            <Badge tone="success">Lowest total</Badge>
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums text-ink">
                        {currentVersion?.terms.deliveryDays != null
                          ? `${currentVersion.terms.deliveryDays} days`
                          : '—'}
                      </td>
                      <td className="py-3 pr-4 text-ink">
                        {currentVersion?.terms.paymentTerms ?? '—'}
                      </td>
                      <td className="py-3 pr-4 text-ink">
                        {quotation.validUntil
                          ? new Date(quotation.validUntil).toLocaleDateString()
                          : '—'}
                      </td>
                      <td className="py-3 text-right">
                        <Link to={`/b2b/quotations/${quotation.id}`}>
                          <Button variant="secondary" size="sm">
                            Open
                          </Button>
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card.Body>
        </Card>
      )}

      <p className="text-xs text-muted">
        Only the lowest total is marked. Lead time, payment terms and packaging often matter more
        than price — this page does not rank them for you.
      </p>
    </Container>
  );
}

export default CompareQuotations;
