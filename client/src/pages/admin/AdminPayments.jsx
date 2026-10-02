import { useState } from 'react';
import { Container } from '@/components/layout/Container';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Input, Select } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Spinner } from '@/components/ui/Spinner';
import { Modal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/feedback/EmptyState';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { useAuth } from '@/features/auth/useAuth';
import { PERMISSIONS } from '@/constants/roles';
import { formatMoney } from '@/lib/money';
import { paymentBadge } from '@/features/payments/paymentStatus';
import { newIdempotencyKey } from '@/features/payments/usePayments';
import { useAdminPayments, useRefundPayment } from '@/features/admin/useAdmin';

/**
 * Payments, and refunding one.
 *
 * The refund endpoint existed with no screen in front of it, so money could
 * only be returned by somebody calling the API by hand.
 *
 * WHAT THIS SCREEN DECIDES: NOTHING
 * ---------------------------------
 * Whether a payment can be refunded, and for how much, is the server's
 * `refundableAmount` — what was paid, less what has already gone back. The
 * button is offered only when that figure is above zero, to an operator who
 * holds the refund permission; the server checks both again and its refusal is
 * shown as it gives it. Nothing here marks a refund as done: the row is redrawn
 * from the payment the server returns.
 *
 * READING AND REFUNDING ARE TWO PERMISSIONS
 * -----------------------------------------
 * `payment:read:any` opens this page. `payment:refund` is what sends money out,
 * and an operator without it sees the same list with no refund control.
 *
 * ONE KEY PER DIALOG
 * ------------------
 * The endpoint requires an idempotency key, and resolves a repeat of the same
 * key to the refund already made. The dialog generates one when it opens and
 * uses it for every send until it closes — a double click, or a retry after a
 * lost response, cannot refund twice.
 */

const STATUS_FILTERS = [
  { value: '', label: 'All payments' },
  { value: 'PAID', label: 'Paid' },
  { value: 'REFUNDED', label: 'Refunded' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'INITIATED', label: 'Initiated' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/** The statuses the server will consider a refund for at all. */
const REFUNDABLE_STATUSES = ['PAID', 'REFUNDED'];

const isObjectId = (value) => /^[0-9a-f]{24}$/i.test(value);

/** The server's own answer to "can anything still be returned on this payment". */
function refundable(payment) {
  return REFUNDABLE_STATUSES.includes(payment.status) ? Math.max(0, payment.refundableAmount ?? 0) : 0;
}

export function AdminPayments() {
  useDocumentTitle('Payments');

  const { hasPermission } = useAuth();
  const mayRefund = hasPermission(PERMISSIONS.PAYMENT_REFUND);

  const [status, setStatus] = useState('');
  const [orderInput, setOrderInput] = useState('');
  const [orderId, setOrderId] = useState('');
  const [page, setPage] = useState(1);
  const [refunding, setRefunding] = useState(null);

  const params = { page, limit: 20, ...(status && { status }), ...(orderId && { orderId }) };
  const { data, isPending, isError, error, refetch, isFetching } = useAdminPayments(params);

  const orderInputBad = orderInput.trim() !== '' && !isObjectId(orderInput.trim());
  const items = data?.items ?? [];
  const pagination = data?.pagination;

  return (
    <Container className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold text-ink">Payments</h1>
        <p className="mt-1 text-sm text-muted">
          Every payment attempt, and what has been returned on it. A refund is issued through the
          payment provider and recorded against the payment.
        </p>
      </header>

      <Card>
        <Card.Body>
          <form
            className="flex flex-wrap items-end gap-3"
            aria-label="Filter payments"
            onSubmit={(event) => {
              event.preventDefault();
              if (orderInputBad) return;
              setOrderId(orderInput.trim());
              setPage(1);
            }}
          >
            <Select
              label="Status"
              value={status}
              onChange={(event) => {
                setStatus(event.target.value);
                setPage(1);
              }}
              options={STATUS_FILTERS}
              containerClassName="w-full sm:w-52"
            />
            <Input
              label="Order ID"
              value={orderInput}
              onChange={(event) => setOrderInput(event.target.value)}
              error={orderInputBad ? 'An order ID is 24 letters and numbers' : undefined}
              hint="Optional. The payments made against one order."
              containerClassName="w-full sm:w-80"
            />
            <Button type="submit" variant="secondary" disabled={orderInputBad}>
              Apply
            </Button>
            {(orderId || status) && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setStatus('');
                  setOrderInput('');
                  setOrderId('');
                  setPage(1);
                }}
              >
                Clear
              </Button>
            )}
          </form>
        </Card.Body>
      </Card>

      <Card>
        <Card.Body>
          {isPending && (
            <div className="flex items-center gap-2 py-6 text-sm text-muted">
              <Spinner size="sm" /> Loading…
            </div>
          )}

          {/* Guarded before anything reads `data`: a failed read is not "no payments". */}
          {!isPending && isError && (
            <Alert tone="danger" title="Could not load the payments">
              <p className="text-sm">{error?.message}</p>
              <Button variant="secondary" className="mt-3" isLoading={isFetching} onClick={() => refetch()}>
                Try again
              </Button>
            </Alert>
          )}

          {!isPending && !isError && items.length === 0 && (
            <EmptyState
              title={status || orderId ? 'No payments match' : 'No payments yet'}
              description={
                status || orderId
                  ? 'Nothing matches this filter.'
                  : 'Payment attempts appear here as customers pay for their orders.'
              }
            />
          )}

          {!isPending && !isError && items.length > 0 && (
            <ul className="divide-y divide-border" aria-label="Payments">
              {items.map((payment) => (
                <PaymentRow
                  key={payment.id}
                  payment={payment}
                  mayRefund={mayRefund}
                  onRefund={() => setRefunding(payment)}
                />
              ))}
            </ul>
          )}

          {!isPending && !isError && pagination && pagination.totalPages > 1 && (
            <nav aria-label="Pagination" className="mt-4 flex items-center justify-between gap-3">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <span className="text-sm text-muted">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <Button
                variant="secondary"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </Card.Body>
      </Card>

      {/* Keyed by payment: a new dialog is a new idempotency key. */}
      {refunding && (
        <RefundDialog key={refunding.id} payment={refunding} onClose={() => setRefunding(null)} />
      )}
    </Container>
  );
}

function PaymentRow({ payment, mayRefund, onRefund }) {
  const badge = paymentBadge(payment);
  const remaining = refundable(payment);
  const refunds = payment.refunds ?? [];

  return (
    <li className="py-3" data-payment-id={payment.id}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium tabular-nums text-ink">{formatMoney(payment.amount)}</span>
            <Badge tone={badge.tone}>{badge.label}</Badge>
            {payment.method && <Badge tone="neutral">{payment.method}</Badge>}
          </div>
          <p className="mt-0.5 font-mono text-xs text-muted wrap-anywhere">
            Order {payment.orderId} · Payment {payment.id}
          </p>
          <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
            <div className="flex gap-1.5">
              <dt>Provider</dt>
              <dd className="text-ink">{payment.provider ?? '—'}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Refunded</dt>
              <dd className="tabular-nums text-ink">{formatMoney(payment.refundedAmount ?? 0)}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Refundable</dt>
              <dd className="tabular-nums text-ink">{formatMoney(remaining)}</dd>
            </div>
          </dl>

          {refunds.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 text-xs text-muted" aria-label="Refunds on this payment">
              {refunds.map((refund) => (
                <li key={refund.id} className="flex flex-wrap items-center gap-2">
                  <span className="tabular-nums text-ink">{formatMoney(refund.amount)}</span>
                  <Badge tone={refund.status === 'COMPLETED' ? 'success' : 'warning'}>{refund.status}</Badge>
                  <span>{new Date(refund.createdAt).toLocaleString()}</span>
                  {refund.reason && <span className="wrap-anywhere">· {refund.reason}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/*
          Offered only where the server says something is left to return, and
          only to an operator who may send money out. Everything else gets the
          reason, not a dead button.
        */}
        {mayRefund && remaining > 0 && (
          <Button variant="secondary" size="sm" onClick={onRefund}>
            Refund
          </Button>
        )}
        {mayRefund && remaining === 0 && REFUNDABLE_STATUSES.includes(payment.status) && (
          <span className="text-xs text-muted">Fully refunded</span>
        )}
        {mayRefund && !REFUNDABLE_STATUSES.includes(payment.status) && (
          <span className="text-xs text-muted">Nothing to refund</span>
        )}
      </div>
    </li>
  );
}

function RefundDialog({ payment, onClose }) {
  const refund = useRefundPayment();
  const remaining = refundable(payment);

  // One key for the life of this dialog. `useState` with an initialiser, so it
  // is made once and never again by a re-render.
  const [idempotencyKey] = useState(() => `refund-${newIdempotencyKey()}`);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [amountError, setAmountError] = useState(null);

  const result = refund.data ?? null;
  const done = refund.isSuccess;

  const submit = (event) => {
    event.preventDefault();
    if (refund.isPending || done) return;

    // Blank means "everything that is left" — the server works that out itself.
    let paise;
    if (amount.trim() !== '') {
      paise = Math.round(Number(amount) * 100);
      if (!Number.isFinite(paise) || paise <= 0) {
        setAmountError('Enter an amount above zero, or leave it blank to refund everything left.');
        return;
      }
      if (paise > remaining) {
        setAmountError(`At most ${formatMoney(remaining)} can be refunded on this payment.`);
        return;
      }
    }
    setAmountError(null);

    refund.mutate({
      paymentId: payment.id,
      idempotencyKey,
      ...(paise !== undefined && { amount: paise }),
      ...(reason.trim() && { reason: reason.trim() }),
    });
  };

  return (
    <Modal
      open
      onClose={refund.isPending ? undefined : onClose}
      title={done ? 'Refund recorded' : 'Refund this payment'}
      description={`Order ${payment.orderId}`}
    >
      {done ? (
        <div className="flex flex-col gap-4">
          {/* What the SERVER says happened, including "this key was already used". */}
          <Alert tone={result.refund.duplicate ? 'info' : 'success'} title={result.refund.duplicate ? 'Already refunded' : 'Refund issued'}>
            <p className="text-sm">
              {result.refund.duplicate
                ? 'This refund had already been issued. Nothing further was sent.'
                : `${formatMoney(result.refund.amount)} was returned on this payment.`}
            </p>
            <p className="mt-1 text-xs text-muted">
              Refunded so far: {formatMoney(result.payment.refundedAmount ?? 0)} · Still refundable:{' '}
              {formatMoney(refundable(result.payment))}
            </p>
          </Alert>
          <div className="flex justify-end">
            <Button onClick={onClose}>Close</Button>
          </div>
        </div>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          {refund.isError && (
            <Alert tone="danger" title="The refund was not issued">
              {refund.error.message}
            </Alert>
          )}

          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-surface-muted p-4 text-sm">
            <div>
              <dt className="text-xs text-muted">Paid</dt>
              <dd className="font-semibold tabular-nums text-ink">{formatMoney(payment.amount)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted">Can still be refunded</dt>
              <dd className="font-semibold tabular-nums text-ink">{formatMoney(remaining)}</dd>
            </div>
          </dl>

          <Input
            label="Amount to refund (₹)"
            name="amount"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            error={amountError}
            hint={`Leave blank to refund everything left (${formatMoney(remaining)}).`}
          />
          <Input
            label="Reason"
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            hint="Optional. Recorded with the refund."
            maxLength={500}
          />

          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose} disabled={refund.isPending}>
              Cancel
            </Button>
            <Button type="submit" isLoading={refund.isPending} disabled={refund.isPending}>
              Issue refund
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export default AdminPayments;
