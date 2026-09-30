import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { RfqList } from '@/features/b2b/rfq/RfqList';

/**
 * The supplier's procurement desk.
 *
 * One list of every request sent to this supplier, each row saying where it
 * stands and whether it is waiting on them — quotations are part of their
 * request's row rather than a second queue to reconcile. "Action required"
 * is the filter a supplier opens this page for.
 */
export function VendorRfqs() {
  useDocumentTitle('Quotation requests');

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/vendor">Seller hub</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">Quotation requests</span>
      </nav>

      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Quotation requests
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Requests from business buyers, your quotations and every negotiation — each showing whether it is
          waiting on you or on the buyer.
        </p>
      </header>

      <RfqList audience="SELLER" />
    </Container>
  );
}

export default VendorRfqs;
