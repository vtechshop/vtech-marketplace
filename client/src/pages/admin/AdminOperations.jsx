import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { statusLabel, statusTone } from '@/features/orders/orderStatus';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { useAdminInvoices } from '@/features/orders/useInvoices';
import { InvoiceList } from '@/features/orders/InvoicesCard';
import { ENDPOINTS } from '@/api/endpoints';
import {
  useAdminOrders,
  useAdminCollectCash,
  useAdminInventory,
  useAdminAdjustStock,
  useAdminRfqs,
  useAdminQuotations,
  useAuditLog,
} from '@/features/admin/useAdmin';

/**
 * ==========================================================================
 *  OPERATIONS — orders, stock, procurement oversight, audit.
 * ==========================================================================
 *
 * Four screens in one file because they share the same shape: a filter row, a
 * server-paginated list, and in one case a single write. Splitting them into
 * four near-identical files would multiply the pagination code by four.
 *
 * READS DOMINATE, AND THAT IS THE DESIGN
 * --------------------------------------
 * Orders are read-only here. There is no "set status" control, because an
 * order's status is the OUTPUT of payment, fulfilment and dispute events — a
 * console that wrote DELIVERED onto an order nothing shipped would make every
 * downstream figure wrong in a way no reconciliation could find. Operators move
 * an order by causing the event.
 *
 * The audit log is read-only for a different reason: a trail an administrator
 * can edit is not a trail.
 */

/* ========================================================================== *
 * Shared pagination
 * ========================================================================== */

function Pager({ pagination, page, setPage, noun }) {
  if (!pagination || pagination.totalPages <= 1) return null;

  return (
    <div className="flex items-center justify-between text-sm text-muted">
      <Button
        variant="secondary"
        size="sm"
        disabled={!pagination.hasPrevPage}
        onClick={() => setPage(page - 1)}
      >
        Previous
      </Button>
      <span>
        Page {pagination.page} of {pagination.totalPages} · {pagination.total} {noun}
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={!pagination.hasNextPage}
        onClick={() => setPage(page + 1)}
      >
        Next
      </Button>
    </div>
  );
}

/** The load / error / empty triple every list below needs. */
function ListState({ query, emptyTitle, emptyDescription, label }) {
  if (query.isPending) {
    return (
      <SkeletonRows rows={5} label={`Loading …`} />
    );
  }

  if (query.isError) {
    return (
      <Alert tone="danger" title={`Could not load ${label}`}>
        <p>{query.error.message}</p>
        <Button variant="secondary" size="sm" className="mt-2" onClick={() => query.refetch()}>
          Try again
        </Button>
      </Alert>
    );
  }

  if (query.data.items.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} />;
  }

  return null;
}

/* ========================================================================== *
 * Orders — read only
 * ========================================================================== */

const ORDER_STATUS_FILTERS = [
  { value: '', label: 'Any status' },
  { value: 'PAYMENT_PENDING', label: 'Awaiting payment' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'IN_TRANSIT', label: 'In transit' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'REFUND_REQUESTED', label: 'Refund requested' },
  { value: 'REFUNDED', label: 'Refunded' },
  { value: 'DISPUTED', label: 'Disputed' },
];

/**
 * Where a COD order's cash can be recorded — the server's own list
 * (`COD_COLLECTIBLE`), repeated here only to decide whether to OFFER the
 * button. The server re-checks every one of these on the request.
 */
const COD_COLLECTIBLE = ['SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'BUYER_CONFIRMED', 'COMPLETED'];

/**
 * An order's invoices, asked for only when an administrator opens them, so
 * listing orders issues nothing. Under the permission that already reads the
 * order (ORDER_READ_ANY); no new one is needed.
 */
function AdminOrderInvoices({ orderId, orderNumber }) {
  const [open, setOpen] = useState(false);
  const query = useAdminInvoices(orderId, { enabled: open });

  return (
    <div className="w-full">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => setOpen((was) => !was)}
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} invoices for ${orderNumber}`}
      >
        {open ? 'Hide invoices' : 'Invoices'}
      </Button>
      {open && (
        <div className="mt-2 rounded-lg border border-border p-3">
          <InvoiceList
            query={query}
            linkPathFor={(invoice) => ENDPOINTS.admin.orderInvoiceLink(orderId, invoice.id)}
            testIdPrefix="admin-invoice"
          />
        </div>
      )}
    </div>
  );
}

export function AdminOrders() {
  useDocumentTitle('Orders');
  const { hasPermission } = useAuth();
  const canCollect = hasPermission(PERMISSIONS.PAYMENT_COD_COLLECT);
  const collectCash = useAdminCollectCash();
  const [collecting, setCollecting] = useState(null);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(1);
  // One multi-seller checkout's orders, side by side: `{ id, number }` or null.
  const [checkout, setCheckout] = useState(null);

  const query = useAdminOrders({
    page,
    limit: 20,
    ...(search.trim() && { search: search.trim() }),
    ...(status && { status }),
    ...(channel && { channel }),
    ...(checkout && { checkoutId: checkout.id }),
  });

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Orders</h1>
        <p className="mt-1 text-sm text-muted">
          Every order across the platform. An order moves when something happens to it, not because
          a status was typed in here — the one action, recording cash on delivery as collected, is
          itself such an event.
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          label="Order number"
          value={search}
          placeholder="ORD-…"
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
        <Select
          label="Status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          options={ORDER_STATUS_FILTERS}
        />
        <Select
          label="Channel"
          value={channel}
          onChange={(event) => {
            setChannel(event.target.value);
            setPage(1);
          }}
          options={[
            { value: '', label: 'Both' },
            { value: 'B2C', label: 'Retail' },
            { value: 'B2B', label: 'Wholesale' },
          ]}
        />
      </div>

      {checkout && (
        <Alert tone="info">
          <span data-testid="admin-orders-checkout-filter">
            Showing the orders of checkout <span className="font-mono">{checkout.number}</span>.
          </span>{' '}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCheckout(null);
              setPage(1);
            }}
          >
            Show all orders
          </Button>
        </Alert>
      )}

      <ListState
        query={query}
        label="orders"
        emptyTitle="No orders match"
        emptyDescription="Try a different filter."
      />

      {collectCash.error && <Alert tone="danger">{collectCash.error.message}</Alert>}

      {query.data?.items.map((order) => {
        const cod = order.payment?.method === 'COD';
        const collected = cod && order.paymentStatus === 'VERIFIED';
        const offerCollect =
          canCollect && cod && !collected && COD_COLLECTIBLE.includes(order.status);

        return (
          <Card key={order.id}>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{order.orderNumber}</span>
                  <Badge tone={statusTone(order.status)}>{statusLabel(order.status)}</Badge>
                  <Badge tone="neutral">{order.channel === 'B2B' ? 'Wholesale' : 'Retail'}</Badge>
                  {cod && (
                    <Badge tone={collected ? 'success' : 'warning'}>
                      {collected ? 'COD · collected' : 'COD · cash due'}
                    </Badge>
                  )}
                  {/* Part of a multi-seller checkout: one payment, an order per seller. */}
                  {order.checkout && (
                    <button
                      type="button"
                      className="text-xs font-semibold text-brand-700 underline underline-offset-2"
                      onClick={() => {
                        setCheckout({ id: order.checkout.id, number: order.checkout.number });
                        setPage(1);
                      }}
                    >
                      Order {order.checkout.sellerIndex} of {order.checkout.sellerCount} · {order.checkout.number}
                    </button>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted">
                  {order.itemCount} item{order.itemCount === 1 ? '' : 's'} ·{' '}
                  {new Date(order.placedAt).toLocaleDateString()} · payment{' '}
                  {order.paymentStatus.toLowerCase()}
                  {order.refundedAmount > 0 && ` · ${formatMoney(order.refundedAmount)} refunded`}
                </p>
              </div>
              <div className="flex flex-col items-start gap-2 sm:items-end">
                <span className="font-medium text-ink">{formatMoney(order.totals.grandTotal)}</span>
                {offerCollect && (
                  <Button size="sm" onClick={() => setCollecting(order)} disabled={collectCash.isPending}>
                    Cash collected
                  </Button>
                )}
              </div>
              <AdminOrderInvoices orderId={order.id} orderNumber={order.orderNumber} />
            </Card.Body>
          </Card>
        );
      })}

      <ConfirmDialog
        open={Boolean(collecting)}
        onCancel={() => setCollecting(null)}
        onConfirm={() =>
          collectCash.mutate(
            { orderId: collecting.id },
            { onSettled: () => setCollecting(null) },
          )
        }
        title="Record the cash as collected?"
        description={
          collecting
            ? `Confirm the platform has received ${formatMoney(collecting.totals.grandTotal)} in cash for order ${collecting.orderNumber}. The payment is marked paid and the seller is settled their share, as for an online payment.`
            : ''
        }
        confirmLabel="Cash collected"
        isLoading={collectCash.isPending}
      />

      <Pager pagination={query.data?.pagination} page={page} setPage={setPage} noun="orders" />
    </Container>
  );
}

/* ========================================================================== *
 * Inventory — the one operational write
 * ========================================================================== */

export function AdminInventory() {
  useDocumentTitle('Inventory');

  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [adjusting, setAdjusting] = useState(null);
  const [mode, setMode] = useState('delta');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');

  const query = useAdminInventory({ page, limit: 20, ...(lowStockOnly && { lowStockOnly: true }) });
  const adjust = useAdminAdjustStock();

  const submit = async () => {
    const quantity = Number.parseInt(value, 10);

    await adjust.mutateAsync({
      productId: adjusting.productId,
      ...(mode === 'delta' ? { delta: quantity } : { setTo: quantity }),
      reason,
    });

    setAdjusting(null);
    setValue('');
    setReason('');
  };

  const quantity = Number.parseInt(value, 10);
  const ready = Number.isInteger(quantity) && reason.trim().length > 0;

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Inventory</h1>
        <p className="mt-1 text-sm text-muted">
          Stock across every seller. A correction here runs the same checks a seller&apos;s own
          adjustment does — it cannot push on-hand below what live orders have reserved.
        </p>
      </header>

      <Checkbox
        label="Low stock only"
        checked={lowStockOnly}
        onChange={(event) => {
          setLowStockOnly(event.target.checked);
          setPage(1);
        }}
      />

      <ListState
        query={query}
        label="inventory"
        emptyTitle="Nothing to show"
        emptyDescription={lowStockOnly ? 'No products are below their threshold.' : 'No inventory records yet.'}
      />

      {query.data?.items.map((entry) => (
        <Card key={entry.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium text-ink">{entry.product?.name ?? 'Product'}</p>
              <p className="mt-1 text-xs text-muted">
                {entry.product?.sku} · {entry.totals.available} available ·{' '}
                {entry.totals.reserved} reserved · {entry.totals.onHand} on hand
                {entry.lowStockThreshold > 0 &&
                  entry.totals.available <= entry.lowStockThreshold && (
                    <Badge tone="warning" className="ml-2">
                      low
                    </Badge>
                  )}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                setAdjusting({ productId: entry.product?.id ?? entry.productId, entry })
              }
            >
              Correct
            </Button>
          </Card.Body>
        </Card>
      ))}

      <Pager pagination={query.data?.pagination} page={page} setPage={setPage} noun="products" />

      <Modal
        open={Boolean(adjusting)}
        onClose={() => setAdjusting(null)}
        title="Correct stock"
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAdjusting(null)}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={!ready} isLoading={adjust.isPending}>
              Apply correction
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            This is recorded against the seller who owns the product, with your name on it.
          </p>

          <Select
            label="Change"
            value={mode}
            onChange={(event) => setMode(event.target.value)}
            options={[
              { value: 'delta', label: 'Add or remove units' },
              { value: 'setTo', label: 'Set on-hand to an exact figure' },
            ]}
          />

          <Input
            label={mode === 'delta' ? 'Units (negative to remove)' : 'New on-hand quantity'}
            type="number"
            step="1"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />

          <Input
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Stock count, damage write-off, delivery received…"
            hint="Required. A platform correction to somebody else's books needs an explanation."
          />

          {adjust.isError && <Alert tone="danger">{adjust.error.message}</Alert>}
        </div>
      </Modal>
    </Container>
  );
}

/* ========================================================================== *
 * B2B oversight — read only
 * ========================================================================== */

export function AdminB2B() {
  useDocumentTitle('B2B oversight');

  const [tab, setTab] = useState('rfqs');
  const [page, setPage] = useState(1);

  const rfqs = useAdminRfqs({ page, limit: 20 });
  const quotations = useAdminQuotations({ page, limit: 20 });
  const query = tab === 'rfqs' ? rfqs : quotations;

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">B2B oversight</h1>
        <p className="mt-1 text-sm text-muted">
          Read-only. The platform watches procurement; it does not take part in a negotiation
          between two of its customers.
        </p>
      </header>

      <div className="flex gap-2">
        {[
          ['rfqs', 'Requests'],
          ['quotations', 'Quotations'],
        ].map(([key, label]) => (
          <Button
            key={key}
            size="sm"
            variant={tab === key ? 'primary' : 'secondary'}
            onClick={() => {
              setTab(key);
              setPage(1);
            }}
          >
            {label}
          </Button>
        ))}
      </div>

      <ListState
        query={query}
        label={tab}
        emptyTitle="Nothing here yet"
        emptyDescription="Requests and quotations appear as buyers and suppliers create them."
      />

      {query.data?.items.map((row) => (
        <Card key={row.id}>
          <Card.Body className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">
                  {row.rfqNumber ?? row.quotationNumber ?? row.id}
                </span>
                <Badge tone="neutral">{row.status.replace(/_/g, ' ').toLowerCase()}</Badge>
              </div>
              <p className="mt-1 text-xs text-muted">
                {row.lines?.length ?? 0} line{(row.lines?.length ?? 0) === 1 ? '' : 's'} ·{' '}
                {new Date(row.createdAt).toLocaleDateString()}
                {row.totals?.grandTotal != null &&
                  ` · ${formatMoney(row.totals.grandTotal)}`}
              </p>
            </div>
          </Card.Body>
        </Card>
      ))}

      <Pager pagination={query.data?.pagination} page={page} setPage={setPage} noun={tab} />
    </Container>
  );
}

/* ========================================================================== *
 * Audit — read only, and there is no other mode
 * ========================================================================== */

export function AdminAudit() {
  useDocumentTitle('Audit log');

  const [resourceType, setResourceType] = useState('');
  const [page, setPage] = useState(1);

  const query = useAuditLog({
    page,
    limit: 25,
    ...(resourceType && { resourceType }),
  });

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]">Audit log</h1>
        <p className="mt-1 text-sm text-muted">
          Who did what, and when. Entries cannot be edited or removed by anybody, including an
          administrator — a trail you can rewrite is not a trail.
        </p>
      </header>

      <Select
        label="Filter by record type"
        value={resourceType}
        onChange={(event) => {
          setResourceType(event.target.value);
          setPage(1);
        }}
        options={[
          { value: '', label: 'Everything' },
          { value: 'User', label: 'Users' },
          { value: 'SellerProfile', label: 'Sellers' },
          { value: 'Product', label: 'Products' },
          { value: 'Order', label: 'Orders' },
          { value: 'Payment', label: 'Payments' },
          { value: 'Inventory', label: 'Inventory' },
          { value: 'Dispute', label: 'Disputes' },
          { value: 'PlatformSetting', label: 'Settings' },
        ]}
        containerClassName="max-w-xs"
      />

      <ListState
        query={query}
        label="the audit log"
        emptyTitle="Nothing recorded"
        emptyDescription="Entries appear as actions are taken across the platform."
      />

      <div className="flex flex-col gap-2">
        {query.data?.items.map((entry) => (
          <Card key={entry.id}>
            <Card.Body className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="neutral">{entry.action.replace(/_/g, ' ').toLowerCase()}</Badge>
                  <span className="text-sm text-ink">{entry.resourceType}</span>
                </div>
                <p className="mt-1 text-xs text-muted">
                  {entry.actor ? `${entry.actor.name} (${entry.actor.email})` : 'System'} ·{' '}
                  {new Date(entry.at).toLocaleString()}
                </p>
                {entry.message && <p className="mt-1 text-sm text-muted">{entry.message}</p>}
              </div>
            </Card.Body>
          </Card>
        ))}
      </div>

      <Pager pagination={query.data?.pagination} page={page} setPage={setPage} noun="entries" />
    </Container>
  );
}
