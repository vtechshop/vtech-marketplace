import { Link, Navigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useQuotation } from '@/features/b2b/useB2B';

/**
 * `/b2b/quotations/:id` — kept as an address, no longer a page of its own.
 *
 * A quotation is one part of a request's negotiation, and the request page now
 * shows all of it: every offer, the current terms and the actions on them. So
 * this reads the quotation (scoped to the buyer by the server, exactly as
 * before) and replaces itself with its request. Links already sent — in an
 * email, in an older notification, on an order — keep working.
 */
export function QuotationDetail() {
  const { quotationId } = useParams();
  const { data, isPending, isError, error } = useQuotation(quotationId);

  useDocumentTitle('Quotation');

  if (isPending) return <PageLoader label="Opening the quotation…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Quotation not found' : 'Could not load this quotation'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This quotation does not exist, or it is not yours.' : error.message}
        </p>
        <Link to="/b2b?tab=rfqs">
          <Button variant="secondary">Back to your requests</Button>
        </Link>
      </Container>
    );
  }

  return <Navigate to={`/b2b/rfqs/${data.quotation.rfqId}`} replace />;
}

export default QuotationDetail;
