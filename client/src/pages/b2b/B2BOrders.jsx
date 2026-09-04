import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useB2BOrders } from '@/features/b2b/useFulfillment';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';

/**
 * The buyer's wholesale orders.
 *
 * Separate from the retail order list because the jobs differ: a shopper checks
 * whether a parcel has arrived, a procurement buyer tracks a consignment
 * against agreed terms and needs the quotation it came from within reach.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'PAYMENT_PENDING', label: 'Awaiting payment' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'READY_TO_SHIP', label: 'Ready to ship' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'REFUND_REQUESTED', label: 'Refund requested' },
  { value: 'DISPUTED', label: 'Disputed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

export function B2BOrders() {
  useDocumentTitle('Wholesale orders');

  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);

  const params = { page, limit: 20, ...(status && { status }) };
  const { data, isPending, isError, error, refetch } = useB2BOrders('customer', params);

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-ink">Wholesale orders</h1>
          <p className="mt-1 text-sm text-muted">
            Orders created from accepted quotations, with their fulfilment and payment state.
          </p>
        </div>
        <Link to="/b2b">
          <Button variant="secondary">Procurement</Button>
        </Link>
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
          <Spinner size="sm" /> Loading your orders…
        </div>
      )}

      {isError && (
        <Alert tone="danger" title="Could not load your orders">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      )}

      {!isPending && !isError && data.items.length === 0 && (
        <EmptyState
          title={status ? 'Nothing with that status' : 'No wholesale orders yet'}
          description={
            status
              ? 'Try a different filter.'
              : 'An order appears here when you accept a supplier’s quotation.'
          }
          action={
            !status && (
              <Link to="/b2b">
                <Button>Go to procurement</Button>
              </Link>
            )
          }
        />
      )}

      {data?.items.map((order) => (
        <Card key={order.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={`/b2b/orders/${order.id}`}
                  className="font-medium text-ink hover:underline"
                >
                  {order.orderNumber}
                </Link>
                <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                {order.disputeId && <Badge tone="danger">Disputed</Badge>}
                {order.refundedAmount > 0 && (
                  <Badge tone="warning">{formatMoney(order.refundedAmount)} refunded</Badge>
                )}
              </div>
              <p className="mt-1 truncate text-sm text-muted">
                {order.items.map((item) => `${item.name} × ${item.quantity}`).join(', ')}
              </p>
              {order.b2b?.quotationNumber && (
                <p className="text-xs text-muted">From quotation {order.b2b.quotationNumber}</p>
              )}
              {order.fulfillment.shipmentCount > 0 && (
                <p className="text-xs text-muted">
                  {order.fulfillment.shipmentCount}{' '}
                  {order.fulfillment.shipmentCount === 1 ? 'consignment' : 'consignments'}
                  {order.fulfillment.shippedAt &&
                    ` · dispatched ${new Date(order.fulfillment.shippedAt).toLocaleDateString()}`}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-3">
              <span className="tabular-nums font-semibold text-ink">
                {formatMoney(order.totals.grandTotal)}
              </span>
              <Link to={`/b2b/orders/${order.id}`}>
                <Button variant="secondary" size="sm">
                  Open
                </Button>
              </Link>
            </div>
          </Card.Body>
        </Card>
      ))}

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

export default B2BOrders;
