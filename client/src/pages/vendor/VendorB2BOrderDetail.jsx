import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { FulfillmentTimeline, ShipmentCard } from '@/features/b2b/FulfillmentTimeline';
import { useSellerInvoice } from '@/features/orders/useInvoices';
import { InvoicesCard } from '@/features/orders/InvoicesCard';
import { ENDPOINTS } from '@/api/endpoints';
import {
  useB2BOrder,
  useStartProcessing,
  useMarkReadyToShip,
  useCreateShipment,
  useMarkShipped,
  useCancelB2BOrder,
  useConfirmDelivery,
  useCollectCash,
} from '@/features/b2b/useFulfillment';
import { useDeliveryPartner, useBookShipment } from '@/features/vendor/useDeliveryPartner';

/**
 * One wholesale order, supplier side — the fulfilment desk.
 *
 * THE NEXT ACTION IS THE PAGE
 * ---------------------------
 * A warehouse screen answers one question: what do I do with this now. So the
 * available action is a single prominent button derived from the SERVER's
 * `can*` flags, rather than a row of buttons most of which would be refused.
 *
 * DUPLICATE-SUBMIT PROTECTION, IN TWO PLACES
 * ------------------------------------------
 * Buttons disable while a request is in flight — the plain double-click guard.
 * That alone does nothing for a request that was sent and whose response was
 * lost, so shipment creation carries an idempotency key generated ONCE per
 * dialog: the server resolves a resend to the same consignment rather than
 * putting a second dispatch notice in front of the buyer.
 */
export function VendorB2BOrderDetail() {
  const { orderId } = useParams();
  const { data, isPending, isError, error } = useB2BOrder('vendor', orderId, { poll: true });

  // This seller's own invoice on the order, once it has shipped — never another seller's.
  const invoice = useSellerInvoice(orderId, { enabled: Boolean(data?.order), status: data?.order?.status });
  const startProcessing = useStartProcessing();
  const markReady = useMarkReadyToShip();
  const markShipped = useMarkShipped();
  const cancelOrder = useCancelB2BOrder('vendor');
  const confirmDelivery = useConfirmDelivery('vendor');
  const collectCash = useCollectCash();
  const [confirmCollect, setConfirmCollect] = useState(false);

  /**
   * "Ship Order" books through the seller's delivery partner. The partner is
   * configured on the main Orders page, for every order — never here; this page
   * only reads which one is set, and links back to the Orders page if none is.
   * One idempotency key per attempt, kept until it succeeds, so a resend after
   * a lost response resolves to the same booking.
   */
  const deliveryPartner = useDeliveryPartner();
  const bookShipment = useBookShipment();
  const bookingKey = useRef(null);
  const [shipDialog, setShipDialog] = useState(false);

  const [showShipment, setShowShipment] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  useDocumentTitle(data?.order ? `Order ${data.order.orderNumber}` : 'Order');

  if (isPending) return <PageLoader label="Loading the order…" />;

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
        <Link to="/vendor/b2b/orders">
          <Button variant="secondary">Back to your orders</Button>
        </Link>
      </Container>
    );
  }

  const { order, shipments, sellerNote, canProcess, canReadyToShip, canShip, canCancel, canCollectCash } =
    data;
  const cashOnDelivery = order.payment?.method === 'COD';
  const cashCollected = cashOnDelivery && order.paymentStatus === 'VERIFIED';
  const busy =
    startProcessing.isPending ||
    markReady.isPending ||
    markShipped.isPending ||
    cancelOrder.isPending ||
    confirmDelivery.isPending ||
    collectCash.isPending ||
    bookShipment.isPending;

  const failure =
    startProcessing.error ??
    markReady.error ??
    markShipped.error ??
    cancelOrder.error ??
    confirmDelivery.error ??
    collectCash.error ??
    bookShipment.error;

  const undispatched = shipments.filter((shipment) => !shipment.dispatchedAt);

  const partner = deliveryPartner.data?.config ?? null;
  const readyToShip = order.status === 'READY_TO_SHIP';
  const partnerSettingsLink = `/vendor/b2b/orders?${order.channel === 'B2C' ? 'channel=B2C&' : ''}deliveryPartner=open`;
  /**
   * The key is kept until a booking SUCCEEDS, so "try again" after a refused or
   * lost request is recognised as the same booking, not a second one.
   */
  const shipOrder = (parcel) => {
    bookingKey.current ??= `book-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${performance.now()}`}`;
    bookShipment.mutate(
      { orderId: order.id, idempotencyKey: bookingKey.current, ...(parcel && { package: parcel }) },
      {
        onSuccess: () => {
          bookingKey.current = null;
          setShipDialog(false);
        },
      },
    );
  };

  return (
    <Container className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/vendor/b2b/orders" className="hover:underline">
          Wholesale orders
        </Link>{' '}
        / {order.orderNumber}
      </nav>

      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">{order.orderNumber}</h1>
            <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
            {order.disputeId && <Badge tone="danger">Disputed</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">
            {formatMoney(order.totals.grandTotal)} ·{' '}
            {cashOnDelivery ? (
              <>
                Cash on delivery ·{' '}
                <span className={cashCollected ? 'text-success' : 'text-ink'}>
                  {cashCollected ? 'cash collected' : 'cash due on delivery'}
                </span>
              </>
            ) : (
              <>paid {statusLabel(order.paymentStatus).toLowerCase()}</>
            )}
            {order.b2b?.quotationNumber && ` · quotation ${order.b2b.quotationNumber}`}
          </p>
          {/* As on the app: on an order shared with other sellers, every figure
              here is this seller's own lines (the server sends no more). */}
          {order.sharedWithOtherSellers && (
            <p className="mt-1 text-xs text-muted" data-testid="shared-order-note">
              This order includes other sellers’ items. Your lines come to{' '}
              {formatMoney(order.sellerTotals?.lineTotal)}.
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {canProcess && (
            <Button
              onClick={() => startProcessing.mutate({ orderId: order.id })}
              isLoading={startProcessing.isPending}
              disabled={busy}
            >
              Start processing
            </Button>
          )}
          {canReadyToShip && (
            <Button
              onClick={() => markReady.mutate({ orderId: order.id })}
              isLoading={markReady.isPending}
              disabled={busy}
            >
              Mark ready to ship
            </Button>
          )}
          {readyToShip && partner && (
            <Button
              onClick={() => {
                bookShipment.reset();
                setShipDialog(true);
              }}
              isLoading={bookShipment.isPending}
              disabled={busy}
              data-testid="ship-order"
            >
              Ship Order via {partner.providerLabel}
            </Button>
          )}
          {canShip && (
            <Button variant="secondary" onClick={() => setShowShipment(true)} disabled={busy}>
              Create a shipment
            </Button>
          )}
          {['SHIPPED', 'IN_TRANSIT'].includes(order.status) && (
            <Button
              variant="secondary"
              onClick={() => confirmDelivery.mutate({ orderId: order.id })}
              isLoading={confirmDelivery.isPending}
              disabled={busy}
            >
              Record delivery
            </Button>
          )}
          {canCollectCash && (
            <Button onClick={() => setConfirmCollect(true)} disabled={busy}>
              Cash collected
            </Button>
          )}
          {canCancel && (
            <Button variant="danger" onClick={() => setConfirmCancel(true)} disabled={busy}>
              Cancel
            </Button>
          )}
        </div>
      </header>

      {failure && <Alert tone="danger">{failure.message}</Alert>}

      {readyToShip && deliveryPartner.isSuccess && !partner && (
        <div data-testid="delivery-partner-required">
          <Alert tone="warning" title="No delivery partner yet">
            <p>Please add a delivery partner before creating a shipment.</p>
            <Link to={partnerSettingsLink}>
              <Button variant="secondary" size="sm" className="mt-2">
                Add Delivery Partner
              </Button>
            </Link>
          </Alert>
        </div>
      )}

      {order.disputeId && (
        <Alert tone="danger" title="This order is in dispute">
          <p>Fulfilment is paused until it is settled.</p>
          <Link to={`/vendor/b2b/disputes/${order.disputeId}`}>
            <Button variant="secondary" size="sm" className="mt-2">
              Open the dispute
            </Button>
          </Link>
        </Alert>
      )}

      {order.status === 'REFUND_REQUESTED' && (
        <Alert tone="warning" title="The buyer has requested a refund">
          <p>{order.refundReason ?? 'No reason was given.'}</p>
        </Alert>
      )}

      {/*
        `minmax(0,1fr)`, not the implicit `auto` column. A one-column grid sizes
        its column to the widest child's MINIMUM width, and a truncated history
        note still reports its full text there — so one long note ("Confirmed
        for cash on delivery") pushed the page past a 320px screen. The desktop
        tracks are unchanged; each gets the same zero minimum.
      */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-6">
          <Card>
            <Card.Header title="To fulfil" />
            <Card.Body>
              <ul className="flex flex-col gap-3">
                {order.items.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{item.name}</p>
                      <p className="text-xs text-muted">{item.sku}</p>
                    </div>
                    <div className="text-right text-sm">
                      <p className="tabular-nums font-medium text-ink">{item.quantity} units</p>
                      <p className="tabular-nums text-muted">
                        {formatMoney(item.unitPrice)} each
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
              {sellerNote && (
                <p className="mt-3 rounded-lg bg-surface-muted p-3 text-sm text-ink">
                  Your note: {sellerNote}
                </p>
              )}
            </Card.Body>
          </Card>

          {shipments.length > 0 && (
            <Card>
              <Card.Header title="Consignments" />
              <Card.Body className="flex flex-col gap-3">
                {shipments.map((shipment) => (
                  <div key={shipment.id} className="flex flex-col gap-2">
                    <ShipmentCard shipment={shipment} />
                    {!shipment.dispatchedAt && (
                      <DispatchForm
                        orderId={order.id}
                        shipment={shipment}
                        onDispatch={(payload) => markShipped.mutateAsync(payload)}
                        isLoading={markShipped.isPending}
                      />
                    )}
                  </div>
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
          <InvoicesCard
            query={invoice}
            invoicesOf={(result) => [result.invoice]}
            linkPathFor={() => ENDPOINTS.vendor.b2b.orderInvoiceLink(order.id)}
            description="Your invoice for your items on this order."
          />

          <Card>
            <Card.Header title="Deliver to" />
            <Card.Body className="text-sm text-ink">
              <p className="font-medium">{order.shippingAddress.recipientName}</p>
              <p className="text-muted">{order.shippingAddress.recipientPhone}</p>
              <p className="mt-1 text-muted">{order.shippingAddress.line1}</p>
              {order.shippingAddress.line2 && (
                <p className="text-muted">{order.shippingAddress.line2}</p>
              )}
              <p className="text-muted">
                {[order.shippingAddress.city, order.shippingAddress.state, order.shippingAddress.pincode]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            </Card.Body>
          </Card>

          {order.b2b && (
            <Card>
              <Card.Header title="Agreed terms" />
              <Card.Body className="flex flex-col gap-2 text-sm">
                <Term label="Payment" value={order.b2b.paymentTerms} />
                <Term label="Delivery" value={order.b2b.deliveryTerms} />
                <Term
                  label="Lead time"
                  value={order.b2b.deliveryDays != null ? `${order.b2b.deliveryDays} days` : null}
                />
                <Term label="Packaging" value={order.b2b.packaging} />
              </Card.Body>
            </Card>
          )}
        </aside>
      </div>

      {partner && (
        <ShipOrderDialog
          open={shipDialog}
          onClose={() => setShipDialog(false)}
          partner={partner}
          onConfirm={shipOrder}
          isLoading={bookShipment.isPending}
          error={bookShipment.error}
        />
      )}

      <ShipmentDialog
        open={showShipment}
        onClose={() => setShowShipment(false)}
        orderId={order.id}
        pendingCount={undispatched.length}
      />

      <ConfirmDialog
        open={confirmCancel}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={async () => {
          await cancelOrder.mutateAsync({ orderId: order.id });
          setConfirmCancel(false);
        }}
        title="Cancel this order?"
        description={
          cashOnDelivery && !cashCollected
            ? 'The stock returns to your inventory. This is cash on delivery and nothing has been paid, so there is nothing to refund. This cannot be undone.'
            : 'The stock returns to your inventory and the buyer is refunded in full. This cannot be undone.'
        }
        confirmLabel="Cancel the order"
        isLoading={cancelOrder.isPending}
      />

      {/*
        Recording money received. Asked twice, like cancelling: it cannot be
        undone from here, and it releases the seller's settlement.
      */}
      <ConfirmDialog
        open={confirmCollect}
        onCancel={() => setConfirmCollect(false)}
        onConfirm={() =>
          collectCash.mutate({ orderId: order.id }, { onSettled: () => setConfirmCollect(false) })
        }
        title="Record the cash as collected?"
        description={`Confirm you have received ${formatMoney(order.totals.grandTotal)} in cash for order ${order.orderNumber}. You keep the cash, so nothing is paid out to you for this sale; the platform's commission on it is charged to your settlement balance instead. This cannot be undone here.`}
        confirmLabel="Cash collected"
        isLoading={collectCash.isPending}
      />
    </Container>
  );
}

/**
 * "Ship Order" through the seller's delivery partner. Asks only for the parcel —
 * prefilled with the defaults saved for the partner — never for credentials or
 * partner settings, which live on the Orders page.
 */
const PARCEL_FIELDS = [
  { key: 'lengthCm', label: 'Length (cm)' },
  { key: 'breadthCm', label: 'Breadth (cm)' },
  { key: 'heightCm', label: 'Height (cm)' },
  { key: 'weightKg', label: 'Weight (kg)' },
];

function ShipOrderDialog({ open, onClose, partner, onConfirm, isLoading, error }) {
  const asksParcel = PARCEL_FIELDS.some((field) => partner.settings?.[field.key] !== undefined);
  const [parcel, setParcel] = useState(() =>
    Object.fromEntries(PARCEL_FIELDS.map((field) => [field.key, partner.settings?.[field.key] ?? ''])),
  );

  const submit = (event) => {
    event.preventDefault();
    onConfirm(
      asksParcel
        ? Object.fromEntries(PARCEL_FIELDS.map((field) => [field.key, Number(parcel[field.key])]))
        : undefined,
    );
  };

  return (
    <Modal open={open} onClose={onClose} title={`Ship via ${partner.providerLabel}`} size="md">
      <form onSubmit={submit} className="flex flex-col gap-4" data-testid="ship-order-form">
        {error && <Alert tone="danger">{error.message}</Alert>}
        <p className="text-sm text-muted">
          This books the shipment with {partner.providerLabel}. When it returns a tracking number (AWB)
          the order is marked Shipped. If {partner.providerLabel} refuses, nothing changes and you can try
          again.
        </p>
        {asksParcel && (
          <div className="grid grid-cols-2 gap-3">
            {PARCEL_FIELDS.map((field) => (
              <Input
                key={field.key}
                label={field.label}
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                required
                value={parcel[field.key]}
                onChange={(event) => setParcel({ ...parcel, [field.key]: event.target.value })}
              />
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={isLoading}>
            Not now
          </Button>
          <Button type="submit" isLoading={isLoading} data-testid="confirm-ship-order">
            Ship Order
          </Button>
        </div>
      </form>
    </Modal>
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
 * Create a consignment for everything not yet shipped.
 *
 * The idempotency key is generated ONCE per dialog, in a ref, and reused for
 * every submission from it. Generating it inside the mutation would give each
 * retry a new key and defeat the guard entirely.
 */
function ShipmentDialog({ open, onClose, orderId, pendingCount }) {
  const createShipment = useCreateShipment();

  /**
   * One key per dialog, generated LAZILY on first use rather than during
   * render. `useRef(expression)` evaluates that expression on every render even
   * though only the first result is kept — which is both wasteful and, with a
   * clock or a random source, an impure call in a render path.
   */
  const idempotencyKey = useRef(null);
  const nextKey = () => `ship-${globalThis.crypto?.randomUUID?.() ?? `${performance.now()}`}`;
  const currentKey = () => {
    idempotencyKey.current ??= nextKey();
    return idempotencyKey.current;
  };

  const [form, setForm] = useState({ carrier: '', trackingReference: '', packageCount: '' });

  const submit = async (event) => {
    event.preventDefault();

    await createShipment.mutateAsync({
      orderId,
      idempotencyKey: currentKey(),
      ...(form.carrier.trim() && { carrier: form.carrier.trim() }),
      ...(form.trackingReference.trim() && { trackingReference: form.trackingReference.trim() }),
      ...(form.packageCount && { packageCount: Number(form.packageCount) }),
    });

    // A NEW key for the next consignment — this one is now spent.
    idempotencyKey.current = nextKey();
    setForm({ carrier: '', trackingReference: '', packageCount: '' });
    onClose();
  };

  return (
    <Modal open={open} onClose={onClose} title="Create a shipment" size="md">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {createShipment.isError && <Alert tone="danger">{createShipment.error.message}</Alert>}

        <p className="text-sm text-muted">
          This covers everything on the order that has not been shipped yet. Creating it does not
          dispatch it — you mark it dispatched once it leaves.
        </p>

        {pendingCount > 0 && (
          <Alert tone="warning">
            <p className="text-sm">
              {pendingCount} consignment{pendingCount === 1 ? '' : 's'} on this order{' '}
              {pendingCount === 1 ? 'has' : 'have'} not been dispatched yet.
            </p>
          </Alert>
        )}

        <Input
          label="Carrier"
          value={form.carrier}
          onChange={(event) => setForm({ ...form, carrier: event.target.value })}
          hint="Required before you can dispatch. You can add it later."
        />
        <Input
          label="Tracking reference"
          value={form.trackingReference}
          onChange={(event) => setForm({ ...form, trackingReference: event.target.value })}
        />
        <Input
          label="Number of packages"
          inputMode="numeric"
          value={form.packageCount}
          onChange={(event) => setForm({ ...form, packageCount: event.target.value })}
        />

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={createShipment.isPending} disabled={createShipment.isPending}>
            Create the shipment
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Dispatch. The server refuses without both a carrier and a tracking reference. */
function DispatchForm({ orderId, shipment, onDispatch, isLoading }) {
  const [carrier, setCarrier] = useState(shipment.carrier ?? '');
  const [trackingReference, setTrackingReference] = useState(shipment.trackingReference ?? '');

  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-xl bg-surface-muted p-4"
      onSubmit={(event) => {
        event.preventDefault();
        onDispatch({
          orderId,
          shipmentId: shipment.id,
          carrier: carrier.trim(),
          trackingReference: trackingReference.trim(),
        });
      }}
    >
      <Input
        label="Carrier"
        value={carrier}
        onChange={(event) => setCarrier(event.target.value)}
        containerClassName="flex-1 min-w-40"
        required
      />
      <Input
        label="Tracking reference"
        value={trackingReference}
        onChange={(event) => setTrackingReference(event.target.value)}
        containerClassName="flex-1 min-w-40"
        required
      />
      <Button
        type="submit"
        isLoading={isLoading}
        disabled={isLoading || !carrier.trim() || !trackingReference.trim()}
      >
        Mark dispatched
      </Button>
    </form>
  );
}

export default VendorB2BOrderDetail;
