import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { SkeletonRows } from '@/components/ui/Skeleton';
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
      <Container className="flex flex-col gap-4">
        <SkeletonRows rows={4} label="Loading your orders…" />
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
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Your orders</h1>
        {pagination && (
          <p className="mt-1.5 text-sm text-muted tabular-nums">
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
              <Card className="transition-shadow hover:shadow-lift">
                <Card.Body className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-4">
                    <span
                      aria-hidden="true"
                      className="hidden size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 sm:grid"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="size-5"
                      >
                        <path d="M3.5 8.5 12 4l8.5 4.5v7L12 20l-8.5-4.5z" />
                        <path d="M3.5 8.5 12 13l8.5-4.5M12 13v7" />
                      </svg>
                    </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        to={`/orders/${order.id}`}
                        className="font-mono text-sm font-semibold text-ink no-underline hover:underline"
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
                  </div>

                  <div className="flex items-center justify-between gap-4 sm:justify-end">
                    <span className="font-display text-lg font-semibold tabular-nums text-ink">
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
        <nav aria-label="Pagination" className="flex items-center justify-between gap-3 pt-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!pagination.hasPrevPage}
            onClick={() => setPage((current) => current - 1)}
          >
            Previous
          </Button>
          <span className="rounded-full bg-surface px-4 py-1.5 text-sm font-semibold tabular-nums text-ink-soft shadow-soft">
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
