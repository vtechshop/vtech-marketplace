import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  useB2BOrder,
  useCancelB2BOrder,
  useConfirmB2BDelivery,
  useOpenDispute,
  useRequestRefund,
} from '../../../src/features/b2b/useB2B';
import {
  DISPUTE_REASON_OPTIONS,
  dateTime,
  orderTone,
  statusLabel,
} from '../../../src/features/b2b/display';
import { Field, FormScreen, fieldError } from '../../../src/components/b2b/bits';
import { FulfillmentTimeline, ShipmentCard } from '../../../src/components/b2b/Fulfillment';
import { formatMoney } from '../../../src/lib/money';
import { OrderInvoices } from '../../../src/components/OrderInvoices';
import { useOrderInvoices } from '../../../src/features/invoices/useInvoices';
import { ENDPOINTS } from '../../../src/api/endpoints';
import {
  UNRESOLVED_PAYMENT_MESSAGE,
  isPaymentBeingVerified,
} from '../../../src/features/payments/razorpayRetry';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  Select,
  SummaryRow,
  colors,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  A WHOLESALE ORDER
 * ==========================================================================
 *
 * One wholesale order, buyer side — the phone's `/b2b/orders/:id` — read from,
 * and acted on through, the WHOLESALE order routes:
 *
 *   GET  /customer/b2b/orders/:id                    the order, its consignments, its flags
 *   POST /customer/b2b/orders/:id/cancel             cancel
 *   POST /customer/b2b/orders/:id/confirm-delivery   confirm receipt
 *   POST /customer/b2b/orders/:id/refund-request     ask for a refund
 *   POST /customer/b2b/disputes                      open a dispute
 *
 * WHICH BUTTONS APPEAR IS THE SERVER'S DECISION. `canCancel`,
 * `canConfirmDelivery`, `canRequestRefund` and `canDispute` come with the order,
 * computed from the same guard lists the actions themselves check. The screen
 * never works out for itself whether an order is cancellable — it would have to
 * duplicate the state machine to do so, and the copy would eventually disagree.
 *
 * Paying opens the same payment screen a retail order uses — the payment is the
 * order's, whichever kind it is, exactly as the website sends both to
 * `/orders/:id/pay` — and that screen returns here.
 *
 * Read again every fifteen seconds while the order is still moving, so a
 * dispatch appears without pulling; that stops once nothing further will
 * change on its own.
 */
type Dialog = 'refund' | 'dispute' | null;

export default function WholesaleOrderScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const order = useB2BOrder(id);
  const cancel = useCancelB2BOrder();
  const confirmDelivery = useConfirmB2BDelivery();

  const [dialog, setDialog] = useState<Dialog>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmReceipt, setConfirmReceipt] = useState(false);
  // The supplier's invoice, once the order has shipped; asked again as its status moves.
  const invoices = useOrderInvoices(ENDPOINTS.customer.orders.invoices(id ?? ''), id ?? '', {
    enabled: Boolean(order.data?.order),
    status: order.data?.order?.status,
  });

  if (order.isPending) return <Loading label="Loading your order…" />;

  if (order.isError) {
    const error = order.error;
    return (
      <ErrorState
        error={error}
        title={error.status === 404 ? 'Order not found' : 'Could not load this order'}
        message={error.status === 404 ? 'This order does not exist, or it is not yours.' : error.message}
        onRetry={error.isRetryable ? () => void order.refetch() : undefined}
      />
    );
  }

  const { order: item, shipments, canCancel, canConfirmDelivery, canRequestRefund, canDispute, paymentRecovery } = order.data;
  const paymentVerifying = isPaymentBeingVerified(paymentRecovery);

  if (dialog === 'refund') return <RefundForm orderId={item.id} onDone={() => setDialog(null)} />;
  if (dialog === 'dispute') return <DisputeForm orderId={item.id} onDone={() => setDialog(null)} />;

  const busy = cancel.isPending || confirmDelivery.isPending;
  const failure = cancel.error ?? confirmDelivery.error;
  const paid = item.paymentStatus === 'VERIFIED';
  const address = item.shippingAddress;

  return (
    <>
      <Stack.Screen options={{ title: item.orderNumber }} />

      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        refreshControl={
          <RefreshControl
            refreshing={order.isRefetching}
            onRefresh={() => void Promise.all([order.refetch(), invoices.refetch()])}
            tintColor={colors.primary}
          />
        }
        testID="b2b-order-detail"
      >
        <Card>
          <Row justify="space-between" align="flex-start">
            <AppText variant="title" accessibilityRole="header" style={{ flex: 1 }}>
              {item.orderNumber}
            </AppText>
            <Badge label={statusLabel(item.status)} tone={orderTone(item.status)} testID="b2b-order-status" />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Placed {dateTime(item.placedAt)}
            {item.b2b?.quotationNumber ? ` · quotation ${item.b2b.quotationNumber}` : ''}
          </AppText>

          {/*
            Every one of these is drawn because the server said it may be done
            (or, for payment, because the order is waiting for one — the
            website's rule). The server checks again on the action itself.
          */}
          <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
            {!paid && item.status === 'PAYMENT_PENDING' ? (
              <Button
                title={paymentVerifying ? 'Check payment status' : 'Pay now'}
                onPress={() => router.push({ pathname: '/checkout/payment', params: { orderId: item.id } })}
                disabled={busy}
                testID={paymentVerifying ? 'check-payment-status' : 'pay-now'}
              />
            ) : null}
            {canConfirmDelivery ? (
              <Button
                title="Confirm delivery"
                onPress={() => setConfirmReceipt(true)}
                loading={confirmDelivery.isPending}
                disabled={busy}
                testID="confirm-delivery"
                accessibilityHint="Confirms you received this order"
              />
            ) : null}
            {canRequestRefund ? (
              <Button
                title="Request a refund"
                variant="secondary"
                onPress={() => setDialog('refund')}
                disabled={busy}
                testID="request-refund"
              />
            ) : null}
            {canDispute ? (
              <Button
                title="Open a dispute"
                variant="secondary"
                onPress={() => setDialog('dispute')}
                disabled={busy}
                testID="open-dispute"
              />
            ) : null}
            {canCancel ? (
              <Button
                title="Cancel order"
                variant="danger"
                onPress={() => setConfirmCancel(true)}
                loading={cancel.isPending}
                disabled={busy}
                testID="cancel-order"
              />
            ) : null}
          </View>
        </Card>

        {failure ? <Alert tone="danger">{failure.message}</Alert> : null}

        {paymentVerifying ? (
          <Alert tone="warning" title="Your payment is being verified" testID="order-payment-verifying">
            {UNRESOLVED_PAYMENT_MESSAGE}
          </Alert>
        ) : null}

        {item.disputeId ? (
          <Alert tone="danger" title="This order is in dispute" testID="b2b-order-disputed">
            <AppText variant="small" color={colors.inkSoft}>
              The supplier has been notified. Fulfilment is paused until it is settled.
            </AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button
                title="Open the dispute"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => router.push(`/b2b/dispute/${item.disputeId}` as never)}
                testID="b2b-order-open-dispute"
              />
            </View>
          </Alert>
        ) : null}

        {item.refundedAmount > 0 ? (
          <Alert tone="info">
            {`${formatMoney(item.refundedAmount)} has been refunded to your original payment method.`}
          </Alert>
        ) : null}

        {item.status === 'REFUND_REQUESTED' ? (
          <Alert tone="warning" title="Refund requested">
            {`${item.refundReason ?? 'Your request has been recorded.'} The supplier and our team will review it — nothing has been refunded yet.`}
          </Alert>
        ) : null}

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            What you ordered
          </AppText>
          <Divider />
          <View style={{ gap: spacing.md }}>
            {item.items.map((line) => (
              <Row key={line.id} justify="space-between" align="flex-start">
                <View style={{ flex: 1, paddingRight: spacing.md }}>
                  <AppText variant="smallStrong">{line.name}</AppText>
                  {line.sku ? (
                    <AppText variant="caption" color={colors.muted}>
                      {line.sku}
                    </AppText>
                  ) : null}
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <AppText variant="small" style={{ fontVariant: ['tabular-nums'] }}>
                    {line.quantity} × {formatMoney(line.unitPrice)}
                  </AppText>
                  <AppText variant="small" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
                    {formatMoney(line.lineTotal)}
                  </AppText>
                </View>
              </Row>
            ))}
          </View>
        </Card>

        {shipments.length > 0 ? (
          <Card testID="b2b-order-shipments">
            <AppText variant="heading" accessibilityRole="header">
              Consignments
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Tracking is entered by the supplier.
            </AppText>
            <View style={{ gap: spacing.md, marginTop: spacing.md }}>
              {shipments.map((shipment) => (
                <ShipmentCard key={shipment.id} shipment={shipment} />
              ))}
            </View>
          </Card>
        ) : null}

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Payment
          </AppText>
          <Divider />
          {/* The server's totals. Nothing is added up here. */}
          <SummaryRow label="Subtotal" value={formatMoney(item.totals.subtotal)} />
          <SummaryRow label="Tax" value={formatMoney(item.totals.taxTotal)} />
          {item.totals.deliveryTotal > 0 ? (
            <SummaryRow label="Delivery" value={formatMoney(item.totals.deliveryTotal)} />
          ) : null}
          <SummaryRow label="Total" value={formatMoney(item.totals.grandTotal)} strong testID="b2b-order-total" />
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            Payment status: {statusLabel(item.paymentStatus)}
          </AppText>
        </Card>

        {item.b2b ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Agreed terms
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Fixed when you accepted the quotation.
            </AppText>
            <Divider />
            <View style={{ gap: spacing.md }}>
              {item.b2b.paymentTerms ? <Field label="Payment" value={item.b2b.paymentTerms} /> : null}
              {item.b2b.deliveryTerms ? <Field label="Delivery" value={item.b2b.deliveryTerms} /> : null}
              {item.b2b.deliveryDays != null ? (
                <Field label="Lead time" value={`${item.b2b.deliveryDays} days`} />
              ) : null}
              {item.b2b.packaging ? <Field label="Packaging" value={item.b2b.packaging} /> : null}
              {item.b2b.warranty ? <Field label="Warranty" value={item.b2b.warranty} /> : null}
              <Button
                title="View the quotation"
                variant="ghost"
                size="sm"
                fullWidth={false}
                onPress={() => router.push(`/b2b/quotation/${item.b2b?.quotationId}`)}
                testID="b2b-order-quotation"
              />
            </View>
          </Card>
        ) : null}

        <OrderInvoices
          query={invoices}
          invoicesOf={(data) => data.invoices}
          linkPathFor={(invoice) => ENDPOINTS.customer.orders.invoiceLink(item.id, invoice.id)}
        />

        {address ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Delivering to
            </AppText>
            <Divider />
            {address.recipientName ? <AppText variant="smallStrong">{address.recipientName}</AppText> : null}
            <AppText variant="small" color={colors.muted}>
              {address.line1}
            </AppText>
            <AppText variant="small" color={colors.muted}>
              {[address.city, address.state, address.pincode].filter(Boolean).join(', ')}
            </AppText>
          </Card>
        ) : null}

        {item.timeline?.length > 0 ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              History
            </AppText>
            <Divider />
            <FulfillmentTimeline timeline={item.timeline} />
          </Card>
        ) : null}
      </ScrollView>

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this order?"
        message={
          paid
            ? 'The stock goes back to the supplier and your payment is refunded in full. This cannot be undone.'
            : 'The reserved stock is released back to the supplier. This cannot be undone.'
        }
        confirmLabel="Cancel the order"
        cancelLabel="Keep the order"
        destructive
        loading={cancel.isPending}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() => cancel.mutate({ orderId: item.id }, { onSettled: () => setConfirmCancel(false) })}
        testID="cancel-order-dialog"
      />

      {/*
        The website confirms delivery on one click. A phone, where a tap lands a
        few millimetres off, asks first: confirming cannot be taken back.
      */}
      <ConfirmDialog
        open={confirmReceipt}
        title="Confirm delivery?"
        message="Confirm that you have received this order. This cannot be undone."
        confirmLabel="Confirm delivery"
        loading={confirmDelivery.isPending}
        onCancel={() => setConfirmReceipt(false)}
        onConfirm={() => confirmDelivery.mutate(item.id, { onSettled: () => setConfirmReceipt(false) })}
        testID="confirm-delivery-dialog"
      />
    </>
  );
}

/**
 * A refund REQUEST.
 *
 * The copy says plainly that nothing is refunded by submitting it, because a
 * form that reads like a refund button and only files a request is the kind of
 * thing people tap twice and then complain about.
 */
function RefundForm({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  const requestRefund = useRequestRefund();
  const [reason, setReason] = useState('');

  return (
    <FormScreen title="Request a refund" testID="refund-form">
      {requestRefund.isError && !fieldError(requestRefund.error, 'reason') ? (
        <Alert tone="danger">{requestRefund.error.message}</Alert>
      ) : null}

      <Alert tone="info">
        This records a request against the order. No money moves until the supplier and our team have
        reviewed it.
      </Alert>

      <Card>
        <Input
          label="What went wrong?"
          value={reason}
          onChangeText={setReason}
          hint="Be specific — quantities, cartons, dates."
          multiline
          maxLength={500}
          error={fieldError(requestRefund.error, 'reason')}
          testID="refund-reason"
        />
        <View style={{ gap: spacing.sm }}>
          <Button
            title="Submit the request"
            onPress={() => requestRefund.mutate({ orderId, reason: reason.trim() }, { onSuccess: onDone })}
            loading={requestRefund.isPending}
            disabled={!reason.trim() || requestRefund.isPending}
            testID="refund-submit"
          />
          <Button
            title="Cancel"
            variant="ghost"
            onPress={onDone}
            disabled={requestRefund.isPending}
            testID="refund-cancel"
          />
        </View>
      </Card>
    </FormScreen>
  );
}

/**
 * Open a dispute.
 *
 * A reason from the server's closed set, and what happened in words — at least
 * ten characters, the server's own minimum. No evidence files: the server
 * accepts none (`openDisputeSchema`), on the website or here.
 */
function DisputeForm({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  const openDispute = useOpenDispute();
  const [reason, setReason] = useState('DAMAGED');
  const [description, setDescription] = useState('');

  return (
    <FormScreen title="Open a dispute" testID="dispute-form">
      {openDispute.isError && !fieldError(openDispute.error, 'description') ? (
        <Alert tone="danger">{openDispute.error.message}</Alert>
      ) : null}

      <Alert tone="warning">
        Opening a dispute pauses fulfilment on this order and notifies the supplier. It does not refund
        anything on its own.
      </Alert>

      <Card>
        <Select
          label="Reason"
          value={reason}
          options={DISPUTE_REASON_OPTIONS}
          onChange={setReason}
          testID="dispute-reason"
        />
        <Input
          label="What happened?"
          value={description}
          onChangeText={setDescription}
          hint="At least a sentence. The supplier sees exactly what you write here."
          multiline
          maxLength={4000}
          error={fieldError(openDispute.error, 'description')}
          testID="dispute-description"
        />
        <View style={{ gap: spacing.sm }}>
          <Button
            title="Open the dispute"
            onPress={() =>
              openDispute.mutate({ orderId, reason, description: description.trim() }, { onSuccess: onDone })
            }
            loading={openDispute.isPending}
            disabled={description.trim().length < 10 || openDispute.isPending}
            testID="dispute-submit"
          />
          <Button
            title="Cancel"
            variant="ghost"
            onPress={onDone}
            disabled={openDispute.isPending}
            testID="dispute-cancel"
          />
        </View>
      </Card>
    </FormScreen>
  );
}
