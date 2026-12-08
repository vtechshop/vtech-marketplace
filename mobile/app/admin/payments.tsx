import React, { useState } from 'react';
import { View } from 'react-native';
import { AdminGate, AdminScroll, Field, FieldGrid, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { ADMIN_PERMISSIONS, useCan } from '../../src/features/admin/finance/access';
import {
  PAYMENT_STATUS_FILTERS,
  REFUNDABLE_STATUSES,
  paymentBadge,
} from '../../src/features/admin/finance/display';
import {
  dateTime,
  isObjectId,
  messageOf,
  newIdempotencyKey,
  rupeesToPaise,
} from '../../src/features/admin/finance/shared';
import {
  useAdminPayments,
  useRefundPayment,
  type AdminPayment,
} from '../../src/features/admin/finance/usePayments';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  Sheet,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  PAYMENTS, AND REFUNDING ONE — `pages/admin/AdminPayments.jsx`
 * ==========================================================================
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
 * `payment:read:any` opens this screen. `payment:refund` is what sends money
 * out, and an operator without it sees the same list with no refund control.
 *
 * ONE KEY PER SHEET
 * -----------------
 * The endpoint requires an idempotency key, and resolves a repeat of the same
 * key to the refund already made. The sheet makes one when it opens and uses it
 * for every send until it closes — a double tap, or a retry after a lost
 * response, cannot refund twice.
 */

/** The server's own answer to "can anything still be returned on this payment". */
function refundable(payment: AdminPayment): number {
  return REFUNDABLE_STATUSES.includes(payment.status) ? Math.max(0, payment.refundableAmount ?? 0) : 0;
}

function PaymentRow({
  payment,
  mayRefund,
  onRefund,
}: {
  payment: AdminPayment;
  mayRefund: boolean;
  onRefund: () => void;
}) {
  const badge = paymentBadge(payment);
  const remaining = refundable(payment);
  const refunds = payment.refunds ?? [];

  return (
    <Card testID={`payment-${payment.id}`} style={{ gap: spacing.sm }}>
      <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
        <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }} testID={`payment-amount-${payment.id}`}>
          {formatMoney(payment.amount)}
        </AppText>
        <Badge label={badge.label} tone={badge.tone} testID={`payment-status-${payment.id}`} />
        {payment.method ? <Badge label={payment.method} /> : null}
      </Row>

      <Mono>
        Order {payment.orderId} · Payment {payment.id}
      </Mono>

      <FieldGrid>
        <Field label="Provider" value={payment.provider} />
        <Field label="Refunded" value={formatMoney(payment.refundedAmount ?? 0)} />
        <Field label="Refundable" value={formatMoney(remaining)} testID={`payment-refundable-${payment.id}`} />
      </FieldGrid>

      {refunds.length > 0 ? (
        <View style={{ gap: spacing.xs }} accessibilityLabel="Refunds on this payment">
          {refunds.map((refund) => (
            <Row key={refund.id} gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <AppText variant="caption" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(refund.amount)}
              </AppText>
              <Badge label={refund.status} tone={refund.status === 'COMPLETED' ? 'success' : 'warning'} />
              <AppText variant="caption" color={colors.muted} style={{ flexShrink: 1 }}>
                {dateTime(refund.createdAt)}
                {refund.reason ? ` · ${refund.reason}` : ''}
              </AppText>
            </Row>
          ))}
        </View>
      ) : null}

      {/*
        Offered only where the server says something is left to return, and
        only to an operator who may send money out. Everything else gets the
        reason, not a dead button.
      */}
      {mayRefund && remaining > 0 ? (
        <Button title="Refund" variant="secondary" size="sm" onPress={onRefund} testID={`payment-refund-${payment.id}`} />
      ) : null}
      {mayRefund && remaining === 0 && REFUNDABLE_STATUSES.includes(payment.status) ? (
        <AppText variant="caption" color={colors.muted}>
          Fully refunded
        </AppText>
      ) : null}
      {mayRefund && !REFUNDABLE_STATUSES.includes(payment.status) ? (
        <AppText variant="caption" color={colors.muted}>
          Nothing to refund
        </AppText>
      ) : null}
    </Card>
  );
}

function RefundSheet({ payment, onClose }: { payment: AdminPayment; onClose: () => void }) {
  const refund = useRefundPayment();
  const remaining = refundable(payment);

  // One key for the life of this sheet. `useState` with an initialiser, so it
  // is made once and never again by a re-render.
  const [idempotencyKey] = useState(() => newIdempotencyKey('refund-pay'));
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);

  const result = refund.data ?? null;
  const done = refund.isSuccess && result !== null;

  const submit = () => {
    if (refund.isPending || done) return;

    // Blank means "everything that is left" — the server works that out itself.
    let paise: number | undefined;
    if (amount.trim() !== '') {
      const parsed = rupeesToPaise(amount.trim());
      if (parsed === null || parsed <= 0) {
        setAmountError('Enter an amount above zero, or leave it blank to refund everything left.');
        return;
      }
      if (parsed > remaining) {
        setAmountError(`At most ${formatMoney(remaining)} can be refunded on this payment.`);
        return;
      }
      paise = parsed;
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
    <Sheet
      open
      // A send in flight is not abandoned by a stray tap outside the sheet.
      onClose={refund.isPending ? () => undefined : onClose}
      title={done ? 'Refund recorded' : 'Refund this payment'}
      testID="refund-sheet"
      footer={
        done ? (
          <Button title="Close" onPress={onClose} testID="refund-close" />
        ) : (
          <>
            <Button
              title="Issue refund"
              onPress={submit}
              loading={refund.isPending}
              disabled={refund.isPending}
              testID="refund-submit"
            />
            <Button title="Cancel" variant="secondary" onPress={onClose} disabled={refund.isPending} testID="refund-cancel" />
          </>
        )
      }
    >
      <View style={{ gap: spacing.md }}>
        <Mono>Order {payment.orderId}</Mono>

        {done && result ? (
          // What the SERVER says happened, including "this key was already used" and
          // "sent, but the provider has not confirmed yet" — which is not "returned".
          <Alert
            tone={result.refund.duplicate || result.refund.pending ? 'info' : 'success'}
            title={
              result.refund.duplicate
                ? 'Already refunded'
                : result.refund.pending
                  ? 'Refund sent to the payment provider'
                  : 'Refund issued'
            }
            testID="refund-result"
          >
            <AppText variant="small">
              {result.refund.duplicate
                ? 'This refund had already been issued. Nothing further was sent.'
                : result.refund.pending
                  ? `${formatMoney(result.refund.amount)} is awaiting the provider's confirmation.`
                  : `${formatMoney(result.refund.amount)} was returned on this payment.`}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Refunded so far: {formatMoney(result.payment.refundedAmount ?? 0)} · Still refundable:{' '}
              {formatMoney(refundable(result.payment))}
            </AppText>
          </Alert>
        ) : (
          <>
            {refund.isError ? (
              <Alert tone="danger" title="The refund was not issued" testID="refund-error">
                {messageOf(refund.error)}
              </Alert>
            ) : null}

            <FieldGrid>
              <Field label="Paid" value={formatMoney(payment.amount)} />
              <Field label="Can still be refunded" value={formatMoney(remaining)} />
            </FieldGrid>

            <View>
              <Input
                label="Amount to refund (₹)"
                keyboardType="decimal-pad"
                value={amount}
                onChangeText={setAmount}
                error={amountError ?? undefined}
                hint={`Leave blank to refund everything left (${formatMoney(remaining)}).`}
                editable={!refund.isPending}
                testID="refund-amount"
              />
              <Input
                label="Reason"
                value={reason}
                onChangeText={setReason}
                hint="Optional. Recorded with the refund."
                maxLength={500}
                editable={!refund.isPending}
                testID="refund-reason"
              />
            </View>
          </>
        )}
      </View>
    </Sheet>
  );
}

function Payments() {
  const mayRefund = useCan(ADMIN_PERMISSIONS.PAYMENT_REFUND);

  const [status, setStatus] = useState('');
  const [orderInput, setOrderInput] = useState('');
  const [orderId, setOrderId] = useState('');
  const [page, setPage] = useState(1);
  const [refunding, setRefunding] = useState<AdminPayment | null>(null);

  const payments = useAdminPayments({
    page,
    limit: 20,
    ...(status && { status }),
    ...(orderId && { orderId }),
  });

  const orderInputBad = orderInput.trim() !== '' && !isObjectId(orderInput.trim());
  const items = payments.data?.items ?? [];
  const filtered = Boolean(status || orderId);

  return (
    <>
      <AdminScroll
        refreshing={payments.isRefetching}
        onRefresh={() => void payments.refetch()}
        testID="admin-payments"
      >
        <PageHeader
          title="Payments"
          description="Every payment attempt, and what has been returned on it. A refund is issued through the payment provider and recorded against the payment."
        />

        <Card>
          <Select
            label="Status"
            value={status}
            options={PAYMENT_STATUS_FILTERS}
            onChange={(next) => {
              setStatus(next);
              setPage(1);
            }}
            testID="payments-status"
          />
          <Input
            label="Order ID"
            value={orderInput}
            onChangeText={setOrderInput}
            autoCapitalize="none"
            autoCorrect={false}
            error={orderInputBad ? 'An order ID is 24 letters and numbers' : undefined}
            hint="Optional. The payments made against one order."
            testID="payments-order-id"
          />
          <Row gap={spacing.sm}>
            <View style={{ flex: 1 }}>
              <Button
                title="Apply"
                variant="secondary"
                disabled={orderInputBad}
                onPress={() => {
                  setOrderId(orderInput.trim());
                  setPage(1);
                }}
                testID="payments-apply"
              />
            </View>
            {filtered ? (
              <View style={{ flex: 1 }}>
                <Button
                  title="Clear"
                  variant="ghost"
                  onPress={() => {
                    setStatus('');
                    setOrderInput('');
                    setOrderId('');
                    setPage(1);
                  }}
                  testID="payments-clear"
                />
              </View>
            ) : null}
          </Row>
        </Card>

        {payments.isPending ? <Loading /> : null}

        {/* Guarded before anything reads `data`: a failed read is not "no payments". */}
        {!payments.isPending && payments.isError ? (
          <QueryError
            title="Could not load the payments"
            error={payments.error}
            onRetry={() => void payments.refetch()}
            testID="payments-error"
          />
        ) : null}

        {!payments.isPending && !payments.isError && items.length === 0 ? (
          <EmptyState
            title={filtered ? 'No payments match' : 'No payments yet'}
            description={
              filtered
                ? 'Nothing matches this filter.'
                : 'Payment attempts appear here as customers pay for their orders.'
            }
          />
        ) : null}

        {!payments.isPending && !payments.isError
          ? items.map((payment) => (
              <PaymentRow
                key={payment.id}
                payment={payment}
                mayRefund={mayRefund}
                onRefund={() => setRefunding(payment)}
              />
            ))
          : null}

        {!payments.isPending && !payments.isError ? (
          <>
            {payments.data?.pagination && payments.data.pagination.totalPages > 1 ? <Divider /> : null}
            <Pager pagination={payments.data?.pagination} onPage={setPage} testID="payments-pager" />
          </>
        ) : null}
      </AdminScroll>

      {/* Keyed by payment: a new sheet is a new idempotency key. */}
      {refunding ? (
        <RefundSheet key={refunding.id} payment={refunding} onClose={() => setRefunding(null)} />
      ) : null}
    </>
  );
}

export default function AdminPaymentsScreen() {
  return (
    <AdminGate title="Payments" permission={ADMIN_PERMISSIONS.PAYMENT_READ_ANY}>
      <Payments />
    </AdminGate>
  );
}
