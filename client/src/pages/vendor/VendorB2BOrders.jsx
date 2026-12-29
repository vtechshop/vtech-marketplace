import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { useB2BOrders } from '@/features/b2b/useFulfillment';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { cn } from '@/lib/cn';
import { DeliveryPartnerAction, DeliveryPartnerDialog } from '@/features/vendor/DeliveryPartner';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';

/**
 * The supplier's fulfilment queue.
 *
 * Ordered by what needs doing rather than by date alone: the status filter
 * defaults to everything, but the first thing a warehouse asks each morning is
 * "what is confirmed and not yet packed", so that filter is one click away and
 * the next action is named on every row.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'CONFIRMED', label: 'Confirmed — start work' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'READY_TO_SHIP', label: 'Ready to ship' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'DISPUTED', label: 'Disputed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/** What this order is waiting for the supplier to do, in their words. */
function nextAction(status) {
  switch (status) {
    case 'CONFIRMED':
      return 'Start processing';
    case 'PROCESSING':
      return 'Mark ready to ship';
    case 'PACKED':
    case 'READY_TO_SHIP':
      return 'Create a shipment';
    case 'SHIPPED':
    case 'IN_TRANSIT':
      return 'Awaiting delivery';
    default:
      return null;
  }
}

/**
 * PHASE O — why this screen has a channel switch.
 *
 * It used to show wholesale only, because the endpoint behind it returned
 * wholesale only. Nothing else in the vendor console listed orders, so a paid
 * RETAIL order was invisible to the person who had to ship it — never
 * processed, never delivered, and therefore never settled. The seller was never
 * paid for a B2C sale.
 *
 * The API now takes `?channel=`, still defaulting to B2B so nothing that
 * already called it changed. This is the control that reaches the other half.
 */
const CHANNEL_TABS = [
  { value: 'B2B', label: 'Wholesale' },
  { value: 'B2C', label: 'Retail' },
];

export function VendorB2BOrders() {
  /**
   * The channel lives in the URL, so the retail half is LINKABLE.
   *
   * It used to be component state, which made "Retail orders" a screen you
   * could only reach by noticing an unlabelled tab: nothing could link to it,
   * and a seller who only sells retail opened an empty wholesale queue. The
   * dashboard now points straight at `?channel=B2C`.
   *
   * An absent or unrecognised value falls back to B2B, so the bare path behaves
   * exactly as it always has.
   */
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('channel');
  const channel = CHANNEL_TABS.some((tab) => tab.value === requested) ? requested : 'B2B';

  useDocumentTitle(channel === 'B2C' ? 'Retail orders' : 'Wholesale orders');

  /**
   * The seller's delivery partner is configured HERE, at the Orders page, for
   * the whole account — never on an order. An order page that needs one links
   * back with `?deliveryPartner=open`, which opens this same dialog.
   */
  const [partnerOpen, setPartnerOpen] = useState(searchParams.get('deliveryPartner') === 'open');
  const closePartner = () => {
    setPartnerOpen(false);
    if (searchParams.has('deliveryPartner')) {
      const next = new URLSearchParams(searchParams);
      next.delete('deliveryPartner');
      setSearchParams(next, { replace: true });
    }
  };

  /**
   * "Bank Details" is a shortcut, not a second form: the payout destination is
   * one per seller, for retail and wholesale alike, and lives on Earnings
   * (/vendor/settlements) with its masking, verification and cooling-off. Shown
   * only to whoever that page admits (SETTLEMENT_READ_OWN, as its route).
   */
  const { hasPermission } = useAuth();
  const canSeeEarnings = hasPermission(PERMISSIONS.SETTLEMENT_READ_OWN);

  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const params = {
    page,
    limit: 20,
    channel,
    ...(status && { status }),
    ...(search.trim() && { search: search.trim() }),
  };
  const { data, isPending, isError, error, refetch } = useB2BOrders('vendor', params);

  return (
    <Container className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">
            {channel === 'B2C' ? 'Retail orders' : 'Wholesale orders'}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {channel === 'B2C'
              ? 'Orders placed from the storefront. Payment is verified before an order reaches you.'
              : 'Orders from accepted quotations. Payment is verified before an order reaches you.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSeeEarnings && (
            <Link
              to="/vendor/settlements#get-paid"
              className={buttonClassName({ variant: 'secondary' })}
              data-testid="bank-details-shortcut"
            >
              Bank Details
            </Link>
          )}
          <DeliveryPartnerAction onOpen={() => setPartnerOpen(true)} />
        </div>
      </header>

      <DeliveryPartnerDialog open={partnerOpen} onClose={closePartner} />

      <div
        role="tablist"
        aria-label="Order channel"
        className="flex w-fit gap-1 rounded-full border border-border-subtle bg-surface p-1 shadow-soft"
      >
        {CHANNEL_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={channel === tab.value}
            onClick={() => {
              // `replace`, so flicking between tabs does not fill the back
              // button with every channel the seller glanced at.
              setSearchParams(tab.value === 'B2B' ? {} : { channel: tab.value }, {
                replace: true,
              });
              setStatus('');
              setPage(1);
            }}
            className={cn(
              'cursor-pointer rounded-full px-4 py-1.5 text-sm font-semibold transition-colors',
              channel === tab.value
                ? 'bg-ink text-white'
                : 'text-ink-soft hover:bg-ink/5 hover:text-ink',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label="Filter by status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          options={STATUS_FILTERS}
        />
        <Input
          label="Search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
          hint="Order or quotation number."
          placeholder="ORD- or QTN-"
        />
      </div>

      {isPending && (
        <div className="flex items-center gap-2 py-8 text-sm text-muted">
          <Spinner size="sm" /> Loading orders…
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
          title={
            status || search
              ? 'Nothing matches'
              : channel === 'B2C'
                ? 'No retail orders yet'
                : 'No wholesale orders yet'
          }
          description={
            status || search
              ? 'Try a different filter or search term.'
              : 'An order appears here when a buyer accepts one of your quotations and pays for it.'
          }
        />
      )}

      {data?.items.map((order) => {
        const action = nextAction(order.status);
        return (
          <Card key={order.id}>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/vendor/b2b/orders/${order.id}`}
                    className="font-medium text-ink hover:underline"
                  >
                    {order.orderNumber}
                  </Link>
                  <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                  {order.disputeId && <Badge tone="danger">Disputed</Badge>}
                  {action && <Badge tone="brand">{action}</Badge>}
                </div>
                <p className="mt-1 truncate text-sm text-muted">
                  {order.items.map((item) => `${item.name} × ${item.quantity}`).join(', ')}
                </p>
                <p className="text-xs text-muted">
                  {order.b2b?.quotationNumber ? `Quotation ${order.b2b.quotationNumber} · ` : ''}
                  placed {new Date(order.placedAt).toLocaleDateString()}
                  {order.fulfillment.shipmentCount > 0 &&
                    ` · ${order.fulfillment.shipmentCount} consignment${
                      order.fulfillment.shipmentCount === 1 ? '' : 's'
                    }`}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <span className="tabular-nums font-semibold text-ink">
                  {formatMoney(order.totals.grandTotal)}
                </span>
                <Link to={`/vendor/b2b/orders/${order.id}`}>
                  <Button variant="secondary" size="sm">
                    Open
                  </Button>
                </Link>
              </div>
            </Card.Body>
          </Card>
        );
      })}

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

export default VendorB2BOrders;
