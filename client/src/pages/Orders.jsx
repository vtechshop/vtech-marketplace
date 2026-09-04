import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useOrders } from '@/features/orders/useOrders';
import { statusTone, statusLabel } from '@/features/orders/orderStatus';

/**
 * Order history.
 *
 * Status tone and label come from features/orders/orderStatus so the list and
 * the detail page can never disagree about what a status looks like.
 */

export function Orders() {
  useDocumentTitle('Your orders');

  const [page, setPage] = useState(1);
  const { data, isPending, isError, error, refetch } = useOrders({ page, limit: 10 });

  const orders = data?.items ?? [];
  const pagination = data?.pagination;

  if (isPending) {
    return (
      <Container className="flex items-center gap-2 py-16 text-sm text-muted">
        <Spinner size="sm" /> Loading your orders…
      </Container>
    );
  }

  if (isError) {
    return (
      <Container className="py-8">
        <Alert tone="danger" title="Could not load your orders">
          <p>{error.message}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => refetch()}>
            Try again
          </Button>
        </Alert>
      </Container>
    );
  }

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Your orders</h1>
        {pagination && (
          <p className="mt-1 text-sm text-muted">
            {pagination.total} {pagination.total === 1 ? 'order' : 'orders'}
          </p>
        )}
      </header>

      {orders.length === 0 ? (
        <EmptyState
          title="No orders yet"
          description="Orders you place will appear here."
          action={
            <Link to="/products">
              <Button>Browse products</Button>
            </Link>
          }
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {orders.map((order) => (
            <li key={order.id}>
              <Card>
                <Card.Body className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/orders/${order.id}`}
                        className="font-mono text-sm font-medium text-ink no-underline hover:underline"
                      >
                        {order.orderNumber}
                      </Link>
                      <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                      {!order.stockReserved && order.status !== 'CANCELLED' && (
                        <Badge tone="warning">Stock not yet reserved</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-muted">
                      {new Date(order.placedAt).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}{' '}
                      · {order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}
                    </p>
                  </div>

                  <div className="flex items-center gap-4">
                    <span className="text-base font-semibold tabular-nums text-ink">
                      {formatMoney(order.totals.grandTotal)}
                    </span>
                    <Link to={`/orders/${order.id}`}>
                      <Button variant="secondary" size="sm">
                        View
                      </Button>
                    </Link>
                  </div>
                </Card.Body>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {pagination && pagination.totalPages > 1 && (
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onClick={() => setPage((current) => current - 1)}
          >
            Previous
          </Button>
          <span className="text-sm tabular-nums text-muted">
            Page {pagination.page} of {pagination.totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasNextPage}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </Container>
  );
}

export default Orders;
