import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useB2BOrders } from '@/features/b2b/useFulfillment';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { paymentLabel, paymentTone } from '@/features/payments/paymentStatus';
import { ProductImage } from '@/features/catalog/ProductImage';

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
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b">Wholesale Home</Link>
        <span aria-hidden="true"> / </span>
        <span className="text-ink">Wholesale Orders</span>
      </nav>

      <PageHeader
        eyebrow="Wholesale"
        title="Wholesale orders"
        description="Orders created from accepted quotations, with their fulfilment and payment state."
        actions={
          <Link to="/b2b">
            <Button variant="secondary">Procurement</Button>
          </Link>
        }
      />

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
        <SkeletonRows rows={4} label="Loading your orders…" />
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

      {data?.items.length > 0 && (
        <ul className="flex flex-col gap-3">
          {data.items.map((order) => (
            <li key={order.id}>
              <B2BOrderRow order={order} />
            </li>
          ))}
        </ul>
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
 * One wholesale order: what was bought, at what AGREED price, and where it
 * stands — payment and fulfilment as two separate states, because a paid
 * order can still be waiting to ship. The unit price is the one on the
 * order's own line, which is the price the accepted quotation fixed; nothing
 * here is recalculated.
 */
function B2BOrderRow({ order }) {
  const shipped = order.fulfillment?.shipmentCount ?? 0;
  return (
    <Card>
      <Card.Body className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link to={`/b2b/orders/${order.id}`} className="font-mono text-sm font-semibold text-ink hover:underline">
                {order.orderNumber}
              </Link>
              {order.disputeId && <Badge tone="danger">Disputed</Badge>}
              {order.refundedAmount > 0 && (
                <Badge tone="warning">{formatMoney(order.refundedAmount)} refunded</Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-muted">
              {order.placedAt && `Placed ${new Date(order.placedAt).toLocaleDateString()}`}
              {order.b2b?.quotationNumber && ` · from quotation ${order.b2b.quotationNumber}`}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-0.5">
            <span className="text-xs text-muted">Order total</span>
            <span className="font-display text-lg font-semibold tabular-nums text-ink">
              {formatMoney(order.totals.grandTotal)}
            </span>
          </div>
        </div>

        <ul className="flex flex-col divide-y divide-border-subtle rounded-xl border border-border-subtle">
          {order.items.map((item) => (
            <li key={item.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="size-12 shrink-0 overflow-hidden rounded-lg bg-surface-sunken">
                <ProductImage src={item.image} alt="" compact />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink">{item.name}</span>
                <span className="block text-xs text-muted">
                  {item.sku && <span className="font-mono">{item.sku} · </span>}
                  {item.quantity} {item.unit ?? 'units'} × {formatMoney(item.unitPrice)} agreed
                </span>
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{formatMoney(item.lineTotal)}</span>
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
            <div className="flex items-center gap-1.5">
              <dt className="text-muted">Payment</dt>
              <dd>
                <Badge tone={paymentTone(order.paymentStatus)}>{paymentLabel(order.paymentStatus)}</Badge>
              </dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-muted">Fulfilment</dt>
              <dd>
                <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
              </dd>
            </div>
            {shipped > 0 && (
              <div className="flex items-center gap-1.5">
                <dt className="text-muted">Shipments</dt>
                <dd className="font-semibold text-ink">
                  {shipped}
                  {order.fulfillment.shippedAt && ` · dispatched ${new Date(order.fulfillment.shippedAt).toLocaleDateString()}`}
                </dd>
              </div>
            )}
          </dl>
          <Link to={`/b2b/orders/${order.id}`}>
            <Button variant="secondary" size="sm">
              {shipped > 0 ? 'Track order' : 'Open'}
            </Button>
          </Link>
        </div>
      </Card.Body>
    </Card>
  );
}

export default B2BOrders;
