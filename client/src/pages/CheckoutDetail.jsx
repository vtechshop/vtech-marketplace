import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { statusTone, statusLabel } from '@/features/orders/orderStatus';
import { useCheckout } from '@/features/checkouts/useCheckouts';

/**
 * A multi-seller checkout: what the customer bought in one go, and each
 * seller's order under it.
 *
 * Every order here is its own order — its seller ships it, and it is followed,
 * cancelled and refunded on its own page. This page only gathers them, and
 * offers the one payment while any of them is still waiting for it. Every
 * figure is the server's; "Seller 1, 2" are numbers, not names, as at checkout.
 */
export function CheckoutDetail() {
  const { checkoutId } = useParams();
  const { data, isPending, isError, error, refetch } = useCheckout(checkoutId);
  useDocumentTitle(data?.checkout ? `Checkout ${data.checkout.checkoutNumber}` : 'Checkout');

  if (isPending) return <PageLoader label="Loading your checkout…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-20 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Checkout not found' : 'Could not load this checkout'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This checkout does not exist, or it is not yours.' : error.message}
        </p>
        <div className="flex gap-2">
          {error.status !== 404 && (
            <Button variant="secondary" onClick={() => refetch()}>
              Try again
            </Button>
          )}
          <Link to="/orders" className={buttonClassName({ variant: 'secondary' })}>
            Back to your orders
          </Link>
        </div>
      </Container>
    );
  }

  const { checkout, orders } = data;
  const due = checkout.amountDue > 0;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted">
        <Link to="/orders" className="font-semibold">
          Your orders
        </Link>
        <span aria-hidden="true" className="text-border-strong">
          /
        </span>
        <span className="font-mono text-ink">{checkout.checkoutNumber}</span>
      </nav>

      <header data-testid="checkout-detail">
        <h1 className="font-mono text-2xl font-semibold tracking-tight text-ink">{checkout.checkoutNumber}</h1>
        <p className="mt-2 text-sm text-muted">
          Placed{' '}
          {new Date(checkout.placedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}{' '}
          · {checkout.sellerCount} orders, one for each seller · {formatMoney(checkout.totals.grandTotal)}
        </p>
      </header>

      {due && (
        <Alert tone="warning" title="Awaiting payment">
          <p>
            {formatMoney(checkout.amountDue)} is still to pay, for {checkout.awaitingOrderIds.length}{' '}
            {checkout.awaitingOrderIds.length === 1 ? 'order' : 'orders'}, in one payment.
          </p>
          <Link to={`/checkouts/${checkout.id}/pay`} className={buttonClassName({ size: 'sm', className: 'mt-2' })}>
            {data.paymentRecovery?.retryEligible === false ? 'Check payment status' : 'Pay now'}
          </Link>
        </Alert>
      )}

      <ul className="flex flex-col gap-4">
        {orders.map((order) => (
          <li key={order.id}>
            <Card data-testid={`checkout-order-${order.checkout?.sellerIndex ?? order.id}`}>
              <Card.Body className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                    Order {order.checkout?.sellerIndex} · Seller {order.checkout?.sellerIndex}
                  </p>
                  <h2 className="mt-1 font-mono text-sm font-semibold text-ink">{order.orderNumber}</h2>
                  <p className="mt-1 text-xs text-muted">
                    {order.items?.length ?? 0} {order.items?.length === 1 ? 'item' : 'items'} ·{' '}
                    {formatMoney(order.totals.grandTotal)}
                    {order.totals.deliveryTotal > 0 ? ` (delivery ${formatMoney(order.totals.deliveryTotal)})` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                  <Link
                    to={`/orders/${order.id}`}
                    aria-label={`View order ${order.orderNumber}`}
                    className={buttonClassName({ variant: 'secondary', size: 'sm' })}
                  >
                    View order <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </Card.Body>
            </Card>
          </li>
        ))}
      </ul>
    </Container>
  );
}

export default CheckoutDetail;
