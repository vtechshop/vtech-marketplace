import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { PAYMENT_VERIFYING_MESSAGE, isPaymentBeingVerified } from '@/features/payments/paymentRecovery';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { FulfillmentTimeline, ShipmentCard } from '@/features/b2b/FulfillmentTimeline';
import { DISPUTE_REASON_OPTIONS } from '@/features/b2b/disputeDisplay';
import { useOrderInvoices } from '@/features/orders/useInvoices';
import { InvoicesCard } from '@/features/orders/InvoicesCard';
import { ENDPOINTS } from '@/api/endpoints';
import {
  useB2BOrder,
  useCancelB2BOrder,
  useConfirmDelivery,
  useRequestRefund,
  useOpenDispute,
} from '@/features/b2b/useFulfillment';

/**
 * One wholesale order, buyer side.
 *
 * WHICH BUTTONS APPEAR IS THE SERVER'S DECISION
 * ---------------------------------------------
 * `canCancel`, `canConfirmDelivery`, `canRequestRefund` and `canDispute` come
 * from the API, computed from the same guard lists the actions themselves
 * check. The page never works out for itself whether an order is cancellable —
 * it would have to duplicate the state machine to do so, and the copy would
 * eventually disagree.
 *
 * Polled while the order is still moving, so a dispatch appears without a
 * refresh; polling stops once nothing further will change on its own.
 */
export function B2BOrderDetail() {
  const { orderId } = useParams();
  const { data, isPending, isError, error } = useB2BOrder('customer', orderId, { poll: true });

  const cancelOrder = useCancelB2BOrder('customer');
  const confirmDelivery = useConfirmDelivery('customer');
  // The supplier's invoice, once the order has shipped; asked again as the status moves.
  const invoices = useOrderInvoices(orderId, { enabled: Boolean(data?.order), status: data?.order?.status });

  const [confirmCancel, setConfirmCancel] = useState(false);
  const [showRefund, setShowRefund] = useState(false);
  const [showDispute, setShowDispute] = useState(false);

  useDocumentTitle(data?.order ? `Order ${data.order.orderNumber}` : 'Order');

  if (isPending) return <PageLoader label="Loading your order…" />;

  if (isError) {
    return (
      <Container className="flex flex-col items-center gap-4 py-16 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404 ? 'Order not found' : 'Could not load this order'}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? 'This order does not exist, or it is not yours.' : error.message}
        </p>
        <Link to="/b2b/orders">
          <Button variant="secondary">Back to your orders</Button>
        </Link>
      </Container>
    );
  }

  const { order, shipments, canCancel, canConfirmDelivery, canRequestRefund, canDispute, paymentRecovery } = data;
  const paymentVerifying = isPaymentBeingVerified(paymentRecovery);
  const busy = cancelOrder.isPending || confirmDelivery.isPending;
  const failure = cancelOrder.error ?? confirmDelivery.error;

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/b2b/orders" className="hover:underline">
          Wholesale orders
        </Link>{' '}
        / {order.orderNumber}
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{order.orderNumber}</h1>
            <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted">
            Placed {new Date(order.placedAt).toLocaleString()}
            {order.b2b?.quotationNumber && ` · quotation ${order.b2b.quotationNumber}`}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {order.paymentStatus !== 'VERIFIED' && order.status === 'PAYMENT_PENDING' && (
            <Link to={`/orders/${order.id}/pay`}>
              <Button>{paymentVerifying ? 'Check payment status' : 'Pay now'}</Button>
            </Link>
          )}
          {canConfirmDelivery && (
            <Button
              onClick={() => confirmDelivery.mutate({ orderId: order.id })}
              isLoading={confirmDelivery.isPending}
              disabled={busy}
            >
              Confirm delivery
            </Button>
          )}
          {canRequestRefund && (
            <Button variant="secondary" onClick={() => setShowRefund(true)}>
              Request a refund
            </Button>
          )}
          {canDispute && (
            <Button variant="secondary" onClick={() => setShowDispute(true)}>
              Open a dispute
            </Button>
          )}
          {canCancel && (
            <Button variant="danger" onClick={() => setConfirmCancel(true)} disabled={busy}>
              Cancel order
            </Button>
          )}
        </div>
      </header>

      {failure && <Alert tone="danger">{failure.message}</Alert>}

      {paymentVerifying && (
        <Alert tone="warning" title="Your payment is being verified">
          <p>{PAYMENT_VERIFYING_MESSAGE}</p>
        </Alert>
      )}

      {order.disputeId && (
        <Alert tone="danger" title="This order is in dispute">
          <p>The supplier has been notified. Fulfilment is paused until it is settled.</p>
          <Link to={`/b2b/disputes/${order.disputeId}`}>
            <Button variant="secondary" size="sm" className="mt-2">
              Open the dispute
            </Button>
          </Link>
        </Alert>
      )}

      {order.refundedAmount > 0 && (
        <Alert tone="info">
          {formatMoney(order.refundedAmount)} has been refunded to your original payment method.
        </Alert>
      )}

      {order.status === 'REFUND_REQUESTED' && (
        <Alert tone="warning" title="Refund requested">
          <p>
            {order.refundReason ?? 'Your request has been recorded.'} The supplier and our team will
            review it — nothing has been refunded yet.
          </p>
        </Alert>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-6">
          <Card>
            <Card.Header title="What you ordered" />
            <Card.Body>
              <ul className="flex flex-col gap-3">
                {order.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{item.name}</p>
                      <p className="text-xs text-muted">{item.sku}</p>
                    </div>
                    <div className="text-right text-sm">
                      <p className="tabular-nums text-ink">
                        {item.quantity} × {formatMoney(item.unitPrice)}
                      </p>
                      <p className="tabular-nums text-muted">{formatMoney(item.lineTotal)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </Card.Body>
          </Card>

          {shipments.length > 0 && (
            <Card>
              <Card.Header
                title="Consignments"
                description="Tracking is entered by the supplier."
              />
              <Card.Body className="flex flex-col gap-3">
                {shipments.map((shipment) => (
                  <ShipmentCard key={shipment.id} shipment={shipment} />
                ))}
              </Card.Body>
            </Card>
          )}

          <Card>
            <Card.Header title="History" />
            <Card.Body>
              <FulfillmentTimeline timeline={order.timeline} />
            </Card.Body>
          </Card>
        </div>

        <aside className="flex flex-col gap-6">
          <Card>
            <Card.Header title="Payment" />
            <Card.Body className="flex flex-col gap-1 text-sm">
              <Row label="Subtotal" value={formatMoney(order.totals.subtotal)} />
              <Row label="Tax" value={formatMoney(order.totals.taxTotal)} />
              {order.totals.deliveryTotal > 0 && (
                <Row label="Delivery" value={formatMoney(order.totals.deliveryTotal)} />
              )}
              <div className="mt-1 flex items-baseline justify-between border-t border-border-subtle pt-2">
                <span className="font-medium text-ink">Total</span>
                <span className="font-display text-xl font-semibold tabular-nums text-ink">
                  {formatMoney(order.totals.grandTotal)}
                </span>
              </div>
              <p className="mt-2 text-xs text-muted">
                Payment status: {statusLabel(order.paymentStatus)}
              </p>
            </Card.Body>
          </Card>

          {order.b2b && (
            <Card>
              <Card.Header title="Agreed terms" description="Fixed when you accepted the quotation." />
              <Card.Body className="flex flex-col gap-2 text-sm">
                <Term label="Payment" value={order.b2b.paymentTerms} />
                <Term label="Delivery" value={order.b2b.deliveryTerms} />
                <Term
                  label="Lead time"
                  value={order.b2b.deliveryDays != null ? `${order.b2b.deliveryDays} days` : null}
                />
                <Term label="Packaging" value={order.b2b.packaging} />
                <Term label="Warranty" value={order.b2b.warranty} />
                <Link to={`/b2b/quotations/${order.b2b.quotationId}`} className="mt-1 text-xs underline">
                  View the quotation
                </Link>
              </Card.Body>
            </Card>
          )}

          <InvoicesCard
            query={invoices}
            linkPathFor={(invoice) => ENDPOINTS.customer.orders.invoiceLink(order.id, invoice.id)}
          />

          <Card>
            <Card.Header title="Delivering to" />
            <Card.Body className="text-sm text-ink">
              <p className="font-medium">{order.shippingAddress.recipientName}</p>
              <p className="text-muted">{order.shippingAddress.line1}</p>
              <p className="text-muted">
                {[order.shippingAddress.city, order.shippingAddress.state, order.shippingAddress.pincode]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            </Card.Body>
          </Card>
        </aside>
      </div>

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
        description={
          order.paymentStatus === 'VERIFIED'
            ? 'The stock goes back to the supplier and your payment is refunded in full. This cannot be undone.'
            : 'The reserved stock is released back to the supplier. This cannot be undone.'
        }
        confirmLabel="Cancel the order"
        isLoading={cancelOrder.isPending}
      />

      <RefundDialog open={showRefund} onClose={() => setShowRefund(false)} orderId={order.id} />
      <DisputeDialog open={showDispute} onClose={() => setShowDispute(false)} orderId={order.id} />
    </Container>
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

function Term({ label, value }) {
  if (!value) return null;
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-0.5 text-ink">{value}</dd>
    </div>
  );
}

/**
 * A refund REQUEST.
 *
 * The copy says plainly that nothing is refunded by submitting it, because a
 * dialog that reads like a refund button and only files a request is the kind
 * of thing people click twice and then complain about.
 */
function RefundDialog({ open, onClose, orderId }) {
  const requestRefund = useRequestRefund();
  const [reason, setReason] = useState('');

  return (
    <Modal open={open} onClose={onClose} title="Request a refund" size="md">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          await requestRefund.mutateAsync({ orderId, reason: reason.trim() });
          setReason('');
          onClose();
        }}
      >
        {requestRefund.isError && <Alert tone="danger">{requestRefund.error.message}</Alert>}

        <Alert tone="info">
          <p className="text-sm">
            This records a request against the order. No money moves until the supplier and our team
            have reviewed it.
          </p>
        </Alert>

        <Input
          label="What went wrong?"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          hint="Be specific — quantities, cartons, dates."
          required
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            isLoading={requestRefund.isPending}
            disabled={!reason.trim() || requestRefund.isPending}
          >
            Submit the request
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function DisputeDialog({ open, onClose, orderId }) {
  const openDispute = useOpenDispute();
  const [reason, setReason] = useState('DAMAGED');
  const [description, setDescription] = useState('');

  return (
    <Modal open={open} onClose={onClose} title="Open a dispute" size="md">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          await openDispute.mutateAsync({ orderId, reason, description: description.trim() });
          setDescription('');
          onClose();
        }}
      >
        {openDispute.isError && <Alert tone="danger">{openDispute.error.message}</Alert>}

        <Alert tone="warning">
          <p className="text-sm">
            Opening a dispute pauses fulfilment on this order and notifies the supplier. It does not
            refund anything on its own.
          </p>
        </Alert>

        <Select
          label="Reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          options={DISPUTE_REASON_OPTIONS}
        />

        <Input
          label="What happened?"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          hint="At least a sentence. The supplier sees exactly what you write here."
          required
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            isLoading={openDispute.isPending}
            disabled={description.trim().length < 10 || openDispute.isPending}
          >
            Open the dispute
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default B2BOrderDetail;
