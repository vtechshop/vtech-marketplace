import { useCallback, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney, formatRate } from '@/lib/money';
import { useOrder, useCancelOrder, useConfirmDelivery } from '@/features/orders/useOrders';
import { PAYMENT_VERIFYING_MESSAGE, isPaymentBeingVerified } from '@/features/payments/paymentRecovery';
import { statusTone, statusLabel } from '@/features/orders/orderStatus';
import { ProductImage } from '@/features/catalog/ProductImage';
import { OrderTracking } from '@/features/orders/OrderTracking';
import { warrantyLabel, warrantyProvider } from '@/features/catalog/warranty';
import { useOrderInvoices } from '@/features/orders/useInvoices';
import { InvoicesCard } from '@/features/orders/InvoicesCard';
import { ENDPOINTS } from '@/api/endpoints';
import { RequestReplacementModal } from '@/features/replacements/RequestReplacementModal';
import {
  SUCCESS_MESSAGE as REPLACEMENT_SENT,
  formatIndianDate,
  notAllowedMessage,
  replacementStatusLabel,
  replacementStatusTone,
} from '@/features/replacements/replacementDisplay';

/**
 * Order detail and tracking.
 *
 * Everything shown is the SNAPSHOT taken at placement — the prices charged and
 * the address used, not whatever those are today. That is what makes this page
 * a record rather than a re-render of the current catalogue.
 *
 * "Pay now" hands off to /orders/:orderId/pay, which owns the whole payment
 * conversation. This page deliberately does not initiate anything itself: an
 * order screen that could open a gateway session would give a customer two
 * places to start a payment from, and the second one is always the one that
 * gets clicked twice.
 */
export function OrderDetail() {
  const { orderId } = useParams();
  const { data, isPending, isError, error } = useOrder(orderId);
  const cancelOrder = useCancelOrder();
  const confirmDelivery = useConfirmDelivery();
  const [confirmCancel, setConfirmCancel] = useState(false);
  // Retail replacement: the line whose request form is open, and the last one sent.
  const [replacingItemId, setReplacingItemId] = useState(null);
  const [replacementSent, setReplacementSent] = useState(false);
  const closeReplacement = useCallback(() => setReplacingItemId(null), []);
  // The invoices are asked for once the order is known to be this page's (retail) kind.
  const invoices = useOrderInvoices(orderId, {
    enabled: Boolean(data?.order) && data.order.channel !== 'B2B',
    status: data?.order?.status,
  });

  useDocumentTitle(data?.order ? `Order ${data.order.orderNumber}` : 'Order');

  if (isPending) return <PageLoader label="Loading your order…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Order not found' : 'Could not load this order'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404
            ? 'This order does not exist, or it is not yours.'
            : error.message}
        </p>
        <Link to="/orders">
          <Button variant="secondary">Back to your orders</Button>
        </Link>
      </Container>
    );
  }

  const { order, canCancel, canConfirmDelivery, paymentRecovery, replacement } = data;
  /**
   * The 7-day replacement block — the server's decision, per line. `null` for a
   * wholesale order. The page offers a request only where `canRequest` is true
   * and draws the deadline from the server's `windowEndsAt`.
   */
  const replacementFor = (itemId) => replacement?.items?.find((entry) => entry.itemId === itemId) ?? null;
  // Why no line can be requested, said once for the order (not for a cancelled one).
  const replacementBlocked =
    replacement && !replacement.eligibleNow && order.status !== 'CANCELLED'
      ? notAllowedMessage(replacement.notAllowedReason)
      : null;
  const replacingItem = order.items.find((item) => item.id === replacingItemId) ?? null;
  // The server's decision. While true there is nothing to pay again and nothing to cancel.
  const paymentVerifying = isPaymentBeingVerified(paymentRecovery);

  /**
   * A wholesale order has its own page. This one is the retail order page, and
   * its actions are retail actions the server refuses for a wholesale order —
   * so once the order is KNOWN to be wholesale, the buyer is sent to the page
   * that is actually about it. `replace`, so Back does not return here and
   * bounce again. Nothing is decided before the order has loaded, and the
   * wholesale page never sends anyone back, so this cannot loop.
   */
  if (order.channel === 'B2B') return <Navigate to={`/b2b/orders/${order.id}`} replace />;

  /**
   * One order of a multi-seller checkout is paid with the CHECKOUT's one
   * payment, together with the others still waiting — so "Pay now" opens that.
   */
  const payPath = order.checkout ? `/checkouts/${order.checkout.id}/pay` : `/orders/${order.id}/pay`;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted">
        <Link to="/orders" className="font-semibold">
          Your orders
        </Link>
        <span aria-hidden="true" className="text-border-strong">
          /
        </span>
        <span className="font-mono text-ink">{order.orderNumber}</span>
      </nav>

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-mono text-2xl font-semibold tracking-tight text-ink">{order.orderNumber}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            Placed{' '}
            {new Date(order.placedAt).toLocaleString('en-IN', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}
            <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
          </p>
          {order.checkout && (
            <p className="mt-1.5 text-sm text-muted" data-testid="order-checkout-link">
              Order {order.checkout.sellerIndex} of {order.checkout.sellerCount} from checkout{' '}
              <Link to={`/checkouts/${order.checkout.id}`} className="font-mono font-semibold">
                {order.checkout.number}
              </Link>
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/*
            Phase O. Confirming receipt is what moves the order to DELIVERED,
            and DELIVERED is what releases the seller's earnings. Until this
            existed a retail order could be shipped and then stop for ever.

            `canConfirmDelivery` comes from the server rather than being
            inferred here — duplicating the state machine in the client is how
            a button appears on an order that cannot accept it.
          */}
          {canConfirmDelivery && (
            <Button
              size="sm"
              isLoading={confirmDelivery.isPending}
              onClick={() => confirmDelivery.mutate({ orderId: order.id })}
            >
              Confirm delivery
            </Button>
          )}

          {canCancel && (
            <Button variant="secondary" size="sm" onClick={() => setConfirmCancel(true)}>
              Cancel order
            </Button>
          )}
        </div>
      </header>

      {cancelOrder.isError && <Alert tone="danger">{cancelOrder.error.message}</Alert>}
      {confirmDelivery.isError && (
        <Alert tone="danger">{confirmDelivery.error.message}</Alert>
      )}
      {replacementSent && (
        <Alert tone="success">
          <p data-testid="replacement-sent">{REPLACEMENT_SENT}</p>
        </Alert>
      )}

      {order.status === 'PAYMENT_PENDING' && paymentVerifying && (
        <Alert tone="warning" title="Your payment is being verified">
          <p>{PAYMENT_VERIFYING_MESSAGE}</p>
          <Link to={payPath}>
            <Button variant="secondary" size="sm" className="mt-2">
              Check payment status
            </Button>
          </Link>
        </Alert>
      )}

      {order.status === 'PAYMENT_PENDING' && !paymentVerifying && (
        <Alert tone="warning" title="Awaiting payment">
          <p>
            This order is held until payment is completed
            {order.stockReserved ? ', and the stock is reserved for you in the meantime' : ''}.
          </p>
          <Link to={payPath}>
            <Button variant="secondary" size="sm" className="mt-2">
              Pay now
            </Button>
          </Link>
        </Alert>
      )}

      {/*
        Cash on delivery: confirmed, with money still to pay. Said plainly,
        because nothing else on the page asks for payment — there is no gateway
        step, and the amount is paid to whoever delivers the order.
      */}
      {order.payment?.method === 'COD' &&
        order.paymentStatus !== 'VERIFIED' &&
        order.status !== 'CANCELLED' && (
          <Alert tone="info" title="Cash on delivery">
            <p>
              {formatMoney(order.totals.grandTotal)} is due in cash when this order is delivered.
            </p>
          </Alert>
        )}

      {order.paymentStatus === 'FAILED' && order.status === 'PAYMENT_PENDING' && !paymentVerifying && (
        <Alert tone="danger" title="The last payment did not go through">
          {paymentRecovery?.requiresGatewayConfirmation ? (
            <p>You can try again from the payment page.</p>
          ) : (
            <p>
              You can try again from the payment page. If your bank shows a payment for this order,
              it is matched to the order automatically, or refunded in full.
            </p>
          )}
        </Alert>
      )}

      {!order.stockReserved && !['CANCELLED'].includes(order.status) && (
        <Alert tone="info">
          Stock for this order has not been reserved yet. Availability is confirmed when the
          seller accepts the order.
        </Alert>
      )}

      {/* Where the order is, from its own status and history. */}
      <OrderTracking order={order} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-8">
        <div className="flex flex-col gap-5">
          <Card>
            <Card.Header title="Items" description="Prices as charged at the time you ordered." />
            <Card.Body>
              {replacementBlocked && (
                <p className="mb-4 text-xs text-muted" data-testid="replacement-not-allowed">
                  {replacementBlocked}
                </p>
              )}
              <ul className="flex flex-col divide-y divide-border-subtle">
                {order.items.map((item) => (
                  <li key={item.id} className="flex gap-4 py-4 first:pt-0 last:pb-0">
                    <div className="size-16 shrink-0 overflow-hidden rounded-xl bg-surface-sunken ring-1 ring-ink/5">
                      <ProductImage src={item.image} alt={item.name} compact />
                    </div>
                    <div className="min-w-0 flex-1">
                      <Link
                        to={`/products/${item.productId}`}
                        className="text-sm font-semibold text-ink no-underline hover:underline"
                      >
                        {item.name}
                      </Link>
                      <p className="text-xs text-muted">SKU {item.sku}</p>
                      {/* The warranty recorded when this was bought. */}
                      {warrantyLabel(item.warranty) && (
                        <p className="text-xs text-ink-soft">
                          {[warrantyLabel(item.warranty), warrantyProvider(item.warranty)].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      <p className="mt-1 text-xs text-muted">
                        {item.quantity} × {formatMoney(item.unitPrice)}
                        {item.taxRateBasisPoints > 0 &&
                          ` · ${formatRate(item.taxRateBasisPoints)} tax ${formatMoney(item.taxAmount)}`}
                      </p>
                      <LineReplacement
                        entry={replacementFor(item.id)}
                        windowEndsAt={replacement?.windowEndsAt}
                        onRequest={() => {
                          setReplacementSent(false);
                          setReplacingItemId(item.id);
                        }}
                      />
                    </div>
                    <p className="text-sm font-bold tabular-nums text-ink">
                      {formatMoney(item.lineTotal)}
                    </p>
                  </li>
                ))}
              </ul>
            </Card.Body>
          </Card>
        </div>

        <div className="flex flex-col gap-4">
          <Card>
            <Card.Header title="Payment summary" />
            <Card.Body className="flex flex-col gap-2.5 text-sm">
              <Row label="Subtotal" value={formatMoney(order.totals.subtotal)} />
              <Row label="Tax" value={formatMoney(order.totals.taxTotal)} />
              <Row
                label="Delivery"
                value={
                  order.totals.deliveryTotal === 0
                    ? 'Free'
                    : formatMoney(order.totals.deliveryTotal)
                }
              />
              <div className="mt-2 flex items-baseline justify-between border-t border-border-subtle pt-4">
                <span className="font-semibold text-ink">Total</span>
                <span className="font-display text-xl font-semibold tabular-nums text-ink">
                  {formatMoney(order.totals.grandTotal)}
                </span>
              </div>
              {order.payment?.method === 'COD' ? (
                <dl className="mt-1 flex flex-col gap-0.5 text-xs text-muted">
                  <div>
                    <dt className="inline">Payment method: </dt>
                    <dd className="inline text-ink">Cash on Delivery</dd>
                  </div>
                  <div>
                    <dt className="inline">Payment status: </dt>
                    <dd className="inline text-ink">
                      {order.paymentStatus === 'VERIFIED'
                        ? 'Paid'
                        : order.status === 'CANCELLED'
                          ? 'Not due — order cancelled'
                          : 'Due on delivery'}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p className="mt-1 text-xs text-muted">
                  Payment status: {statusLabel(order.paymentStatus)}
                </p>
              )}
            </Card.Body>
          </Card>

          <Card>
            <Card.Header title="Delivery address" />
            <Card.Body>
              <address className="not-italic text-sm leading-relaxed text-muted">
                <span className="block font-semibold text-ink">{order.shippingAddress.recipientName}</span>
                <span className="block">
                  {[
                    order.shippingAddress.line1,
                    order.shippingAddress.line2,
                    order.shippingAddress.landmark,
                    order.shippingAddress.city,
                    order.shippingAddress.state,
                    order.shippingAddress.pincode,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </span>
                <span className="block">{order.shippingAddress.country}</span>
                <span className="mt-1 block">{order.shippingAddress.recipientPhone}</span>
              </address>
            </Card.Body>
          </Card>

          <InvoicesCard
            query={invoices}
            linkPathFor={(invoice) => ENDPOINTS.customer.orders.invoiceLink(order.id, invoice.id)}
          />

          {order.customerNote && (
            <Card>
              <Card.Header title="Your note" />
              <Card.Body>
                <p className="text-sm text-muted">{order.customerNote}</p>
              </Card.Body>
            </Card>
          )}
        </div>
      </div>

      {replacingItem && (
        <RequestReplacementModal
          key={replacingItem.id}
          orderId={order.id}
          item={replacingItem}
          replacement={replacement}
          onClose={closeReplacement}
          onSent={() => {
            setReplacingItemId(null);
            setReplacementSent(true);
          }}
        />
      )}

      <ConfirmDialog
        open={confirmCancel}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={async () => {
          try {
            await cancelOrder.mutateAsync({ orderId: order.id });
          } catch {
            // Refused (a payment is still being verified): said in the alert above.
          }
          setConfirmCancel(false);
        }}
        title="Cancel this order?"
        description="The order will be cancelled and nothing will be charged. This cannot be undone."
        confirmLabel="Cancel order"
        cancelLabel="Keep order"
        isLoading={cancelOrder.isPending}
      />
    </Container>
  );
}

/**
 * One line's replacement state: the button while the server allows a request,
 * or the existing request's status, linked to it.
 */
function LineReplacement({ entry, windowEndsAt, onRequest }) {
  if (!entry) return null;

  if (entry.requestId) {
    return (
      <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="replacement-line-status">
        <span>Replacement</span>
        <Badge tone={replacementStatusTone(entry.status)}>{replacementStatusLabel(entry.status)}</Badge>
        <Link to={`/account/replacements/${entry.requestId}`} className="font-semibold">
          View request
        </Link>
      </p>
    );
  }

  if (!entry.canRequest) return null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button variant="secondary" size="sm" onClick={onRequest}>
        Request replacement
      </Button>
      {windowEndsAt && (
        <span className="text-xs text-muted" data-testid="replacement-window">
          Replacement available until {formatIndianDate(windowEndsAt)}
        </span>
      )}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="tabular-nums text-ink">{value}</span>
    </div>
  );
}

export default OrderDetail;
