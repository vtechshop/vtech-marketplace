import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatMoney } from '@/lib/money';
import { useOpenInvoice } from './useInvoices';

/**
 * An order's invoices, each with View and Download.
 *
 * Shared by the customer's order pages, the seller's order page and the
 * admin's order list, so all of them say the same things the same way: still
 * loading, not issued yet (and why, in the server's words), the server's own
 * error, or the invoices themselves. Nothing here decides whether an invoice
 * exists — that is the server's answer.
 */

function formatDate(value) {
  return value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
}

export function InvoiceRow({ invoice, linkPath, testIdPrefix = 'invoice' }) {
  const open = useOpenInvoice(linkPath);
  const pending = open.isPending ? open.variables?.download ? 'download' : 'view' : null;

  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid={`${testIdPrefix}-${invoice.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-ink" data-testid={`${testIdPrefix}-number`}>
            {invoice.invoiceNumber}
          </p>
          <p className="text-sm text-muted">
            {invoice.seller.businessName}
            {invoice.seller.gstNumber ? ` · GSTIN ${invoice.seller.gstNumber}` : ''}
          </p>
          <p className="text-xs text-muted">Issued {formatDate(invoice.issuedAt)}</p>
        </div>
        <p className="font-semibold tabular-nums text-ink">{formatMoney(invoice.totals.grandTotal)}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          isLoading={pending === 'view'}
          disabled={open.isPending}
          onClick={() => open.mutate({ download: false })}
          aria-label={`View invoice ${invoice.invoiceNumber}`}
        >
          View invoice
        </Button>
        <Button
          size="sm"
          variant="secondary"
          isLoading={pending === 'download'}
          disabled={open.isPending}
          onClick={() => open.mutate({ download: true })}
          aria-label={`Download invoice ${invoice.invoiceNumber}`}
        >
          Download PDF
        </Button>
      </div>
      {open.isError && <Alert tone="danger">{open.error.message}</Alert>}
    </li>
  );
}

/** The body: loading, error, not yet, or the list. Used inside a card or on its own. */
export function InvoiceList({ query, linkPathFor, invoicesOf = (data) => data.invoices, testIdPrefix = 'invoice' }) {
  if (query.isPending) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading invoices">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-56" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <Alert tone="danger" title="Could not load the invoice">
        {query.error.message}
      </Alert>
    );
  }

  const { available, reason } = query.data;
  const invoices = available ? invoicesOf(query.data).filter(Boolean) : [];
  if (!available || invoices.length === 0) {
    return (
      <p className="text-sm text-muted" data-testid={`${testIdPrefix}-unavailable`}>
        {reason ?? 'No invoice has been issued for this order.'}
      </p>
    );
  }

  return (
    <ul className="divide-y divide-border">
      {invoices.map((invoice) => (
        <InvoiceRow key={invoice.id} invoice={invoice} linkPath={linkPathFor(invoice)} testIdPrefix={testIdPrefix} />
      ))}
    </ul>
  );
}

/** The card on an order page. */
export function InvoicesCard({ query, linkPathFor, invoicesOf, description, testId = 'order-invoices' }) {
  const many = query.data?.invoices?.length > 1;
  return (
    <Card data-testid={testId}>
      <Card.Header
        title={many ? 'Invoices' : 'Invoice'}
        description={
          description ??
          (many ? 'This order has items from more than one seller, so each seller issues its own invoice.' : undefined)
        }
      />
      <Card.Body>
        <InvoiceList query={query} linkPathFor={linkPathFor} invoicesOf={invoicesOf} testIdPrefix="invoice" />
      </Card.Body>
    </Card>
  );
}
