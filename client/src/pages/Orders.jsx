import { useState } from 'react';
import { cn } from '@/lib/cn';
import { Link } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Button } from '@/components/ui/Button';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Skeleton } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useOrders } from '@/features/orders/useOrders';
import { statusTone, statusLabel } from '@/features/orders/orderStatus';
import { ProductImage } from '@/features/catalog/ProductImage';

/**
 * Order history, product first.
 *
 * Each order is shown by WHAT WAS BOUGHT: every line's picture, name, SKU and
 * quantity, so an order can be recognised without opening it. All of it is the
 * order's own snapshot, taken at checkout (`items[]` on the list response) —
 * the name and picture a buyer saw when they paid, not the product as it may
 * have been edited since. Nothing here is fetched per product.
 *
 * Status tone and label come from features/orders/orderStatus so the list and
 * the detail page can never disagree about what a status looks like.
 */

/** Lines shown on the card before the rest are summarised as "N more". */
const PREVIEW_LINES = 3;

/** The buyer-facing name of each payment method the server records. */
const PAYMENT_METHOD_LABELS = {
  COD: 'Cash on delivery',
  UPI: 'UPI',
  CARD: 'Card',
  NETBANKING: 'Net banking',
  WALLET: 'Wallet',
};

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

const placedOn = (date) =>
  new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function Orders() {
  useDocumentTitle('Your orders');

  const [page, setPage] = useState(1);
  const { data, isPending, isError, error, refetch } = useOrders({ page, limit: 10 });

  const orders = data?.items ?? [];
  const pagination = data?.pagination;

  if (isPending) {
    return (
      <Container className="flex flex-col gap-6">
        <PageHeader />
        <OrdersSkeleton />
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
      <PageHeader total={pagination?.total} />

      {orders.length === 0 ? (
        <EmptyState
          title="No orders yet"
          description="Your purchases will appear here, with what you bought and where each order has got to."
          action={
            <Link to="/products" className={buttonClassName()}>
              Browse products
            </Link>
          }
        />
      ) : (
        <ul className="flex flex-col gap-4">
          {orders.map((order) => (
            <li key={order.id}>
              <OrderCard order={order} />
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

function PageHeader({ total }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
          Your orders
        </h1>
        {total != null ? (
          <p className="mt-1.5 text-sm text-muted tabular-nums">{plural(total, 'order', 'orders')}</p>
        ) : (
          <Skeleton className="mt-2.5 h-4 w-20" />
        )}
      </div>
      {/* Retail 7-day replacement requests, made from a delivered order's page. */}
      <Link to="/account/replacements" className="text-sm font-semibold">
        Replacement requests
      </Link>
    </header>
  );
}

/**
 * One order: who-what-when in a header strip, then every line it holds, then
 * the total and the way in.
 *
 * The card holds ONE interactive element — "View order". Product names are
 * text, not links, so the card never nests one control inside another and a
 * keyboard user meets one stop per order.
 */
function OrderCard({ order }) {
  const items = order.items ?? [];
  // Four lines fit as easily as three plus a "1 more" note, so the cut only
  // happens when it actually saves space.
  const cut = items.length > PREVIEW_LINES + 1;
  const shown = cut ? items.slice(0, PREVIEW_LINES) : items;
  const hidden = items.length - shown.length;
  const multi = items.length > 1;
  // One line: from `sm` the total and the way in sit beside the product,
  // rather than in a strip of their own under a half-empty row.
  const single = !multi;
  const titleId = `order-${order.id}`;
  const method = PAYMENT_METHOD_LABELS[order.payment?.method];

  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        'overflow-hidden rounded-card border border-border-subtle bg-surface shadow-soft',
        single && 'sm:grid sm:grid-cols-[minmax(0,1fr)_auto]',
      )}
    >
      <header className="sm:col-span-2 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border-subtle bg-surface-muted/60 px-4 py-3 sm:items-center sm:px-5">
        <div className="min-w-0">
          <h2 id={titleId} className="font-sans text-sm font-semibold tracking-normal text-ink">
            <span className="sr-only">Order </span>
            <span className="font-mono">{order.orderNumber}</span>
          </h2>
          <p className="mt-0.5 text-xs text-muted tabular-nums">
            Placed {placedOn(order.placedAt)} · {plural(order.itemCount ?? items.length, 'item', 'items')}
          </p>
          {/* Text, not a link: the card keeps one control. The order's page links the checkout. */}
          {order.checkout && (
            <p className="mt-0.5 text-xs text-muted" data-testid="order-card-checkout">
              Order {order.checkout.sellerIndex} of {order.checkout.sellerCount} · checkout{' '}
              <span className="font-mono">{order.checkout.number}</span>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={statusTone(order.status)}>
            <span className="sr-only">Status: </span>
            {statusLabel(order.status)}
          </Badge>
          {!order.stockReserved && order.status !== 'CANCELLED' && (
            <Badge tone="warning">Stock not yet reserved</Badge>
          )}
        </div>
      </header>

      <ul className="divide-y divide-border-subtle">
        {shown.map((item) => (
          <OrderLine key={item.id} item={item} showLineTotal={multi} />
        ))}
      </ul>

      {hidden > 0 && (
        <p className="border-t border-border-subtle px-4 py-2.5 text-sm text-muted sm:px-5">
          + {plural(hidden, 'more item', 'more items')} — all {items.length} are listed in the order
        </p>
      )}

      <footer
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-border-subtle px-4 py-3.5 sm:px-5',
          single && 'sm:col-start-2 sm:row-start-2 sm:flex-col sm:flex-nowrap sm:items-end sm:justify-center sm:gap-2 sm:border-t-0 sm:py-4 sm:pl-0',
        )}
      >
        <p className={cn('text-sm text-muted', single && !method && 'sm:hidden')}>
          {multi && order.totalQuantity != null && <span>{plural(order.totalQuantity, 'unit', 'units')}</span>}
          {multi && order.totalQuantity != null && method && <span aria-hidden="true"> · </span>}
          {method && <span>{method}</span>}
        </p>
        <div
          className={cn(
            'flex w-full items-center justify-between gap-4 sm:ml-auto sm:w-auto sm:justify-end',
            single && 'sm:flex-col sm:items-end sm:gap-2.5',
          )}
        >
          <p className="flex flex-col sm:items-end">
            <span className="text-xs text-muted">Order total</span>
            <span className="font-display text-lg font-semibold leading-tight tabular-nums text-ink">
              {formatMoney(order.totals.grandTotal)}
            </span>
          </p>
          <Link
            to={`/orders/${order.id}`}
            aria-label={`View order ${order.orderNumber}`}
            className={buttonClassName({
              variant: 'secondary',
              size: 'sm',
              className: 'shrink-0 no-underline hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
            })}
          >
            View order <span aria-hidden="true">→</span>
          </Link>
        </div>
      </footer>
    </article>
  );
}

/** One purchased line: the picture, then what it is and how many. */
function OrderLine({ item, showLineTotal }) {
  return (
    <li className="flex gap-3.5 px-4 py-4 sm:gap-5 sm:px-5">
      <div className="size-20 shrink-0 overflow-hidden rounded-lg bg-white ring-1 ring-inset ring-ink/5 sm:size-24 lg:size-28">
        <ProductImage src={item.image} alt={item.name} fit="contain" className="p-1.5 sm:p-2" />
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0">
          {item.brand && (
            <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">{item.brand}</p>
          )}
          <p className="break-words text-[0.9375rem] font-medium leading-snug text-ink sm:text-base">{item.name}</p>
          <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            <div className="flex gap-1">
              <dt>Qty</dt>
              <dd className="font-semibold tabular-nums text-ink">{item.quantity}</dd>
            </div>
            <div className="flex gap-1">
              <dt>SKU</dt>
              <dd className="break-all font-mono text-ink-soft">{item.sku}</dd>
            </div>
            <div className="flex gap-1">
              <dt className="sr-only">Unit price</dt>
              <dd className="tabular-nums">
                {formatMoney(item.unitPrice)} {item.unit ? `/ ${item.unit}` : 'each'}
              </dd>
            </div>
          </dl>
        </div>

        {showLineTotal && (
          <p className="flex shrink-0 items-baseline gap-1.5 text-sm font-semibold tabular-nums text-ink sm:flex-col sm:items-end sm:gap-0 sm:pt-0.5">
            <span className="sr-only">Line total </span>
            {formatMoney(item.lineTotal)}
            {/* The line total is what the order charged for it, tax included — so
                it reads as more than quantity × unit price, and says why. */}
            {item.taxAmount > 0 && <span className="text-xs font-normal text-muted">incl. tax</span>}
          </p>
        )}
      </div>
    </li>
  );
}

/** Stand-ins with the card's own geometry: header strip, a line, the footer. */
function OrdersSkeleton() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-4">
      <span className="sr-only">Loading your orders…</span>
      {[0, 1, 2].map((key) => (
        <div
          key={key}
          aria-hidden="true"
          className="overflow-hidden rounded-card border border-border-subtle bg-surface shadow-soft"
        >
          <div className="flex items-center justify-between gap-4 border-b border-border-subtle bg-surface-muted/60 px-4 py-3 sm:px-5">
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
          <div className="flex gap-3.5 px-4 py-4 sm:gap-5 sm:px-5">
            <Skeleton className="size-20 shrink-0 rounded-lg sm:size-24 lg:size-28" />
            <div className="flex flex-1 flex-col gap-2 pt-1">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-4 w-3/4 max-w-sm" />
              <Skeleton className="h-3 w-1/2 max-w-xs" />
            </div>
          </div>
          <div className="flex items-center justify-end gap-4 border-t border-border-subtle px-4 py-3.5 sm:px-5">
            <div className="flex flex-col items-end gap-1.5">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-5 w-24" />
            </div>
            <Skeleton className="h-9 w-28 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default Orders;
