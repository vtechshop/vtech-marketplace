import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  orderStatusTone,
  useCancelSellerOrder,
  useCollectCash,
  useDispatchConsignment,
  useMarkReadyToShip,
  useRecordDelivery,
  useSellerOrder,
  useStartProcessing,
} from '../../../src/features/vendor/sellerFulfilment';
import {
  FulfilDispatchForm,
  FulfilShipmentCard,
  FulfilShipmentForm,
  FulfilTimeline,
} from '../../../src/components/vendor/FulfilShipment';
import { formatMoney } from '../../../src/lib/money';
import { OrderInvoices } from '../../../src/components/OrderInvoices';
import { useSellerInvoice } from '../../../src/features/invoices/useInvoices';
import { ENDPOINTS } from '../../../src/api/endpoints';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  humanise,
  radius,
  spacing,
  KeyboardScreen,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  THE FULFILMENT DESK — `pages/vendor/VendorB2BOrderDetail.jsx`
 * ==========================================================================
 *
 * One order, supplier side — retail or wholesale.
 *
 * THE ONLY STATE MACHINE IS THE SERVER'S. `canProcess`, `canReadyToShip`,
 * `canShip`, `canCancel` and `canCollectCash` arrive on the response; a button
 * is drawn when the server says the step is open, and the server checks again
 * when it is pressed. "Record delivery" is offered once the order has shipped,
 * exactly where the website offers it, and is refused by the server otherwise.
 *
 * DUPLICATE-SUBMIT PROTECTION, IN TWO PLACES. Every button disables while any
 * request for this order is in flight — the plain double-tap guard. That does
 * nothing for a request that was sent and whose answer was lost, so creating a
 * consignment also carries an idempotency key made once per form
 * (`FulfilShipmentForm`).
 *
 * Cancelling, recording cash and recording delivery cannot be taken back from
 * here, so each is asked twice.
 */

function Term({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null;
  return (
    <View>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      <AppText variant="small">{value}</AppText>
    </View>
  );
}

type Confirm = 'cancel' | 'collect' | 'delivered' | null;

export default function VendorOrderDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();

  const query = useSellerOrder(id);
  const startProcessing = useStartProcessing();
  const markReady = useMarkReadyToShip();
  const dispatch = useDispatchConsignment();
  const recordDelivery = useRecordDelivery();
  const collectCash = useCollectCash();
  const cancelOrder = useCancelSellerOrder();

  const [showShipment, setShowShipment] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);

  // Only a pull shows the spinner: a background re-read must not flash it.
  const [refreshing, setRefreshing] = useState(false);
  // This seller's own invoice on the order, once it has shipped — never another seller's.
  const invoice = useSellerInvoice(ENDPOINTS.vendor.orderInvoice(id ?? ''), id ?? '', {
    enabled: Boolean(query.data?.order),
    status: query.data?.order?.status,
  });
  const refresh = () => {
    setRefreshing(true);
    void Promise.all([query.refetch(), invoice.refetch()]).finally(() => setRefreshing(false));
  };

  if (query.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Order' }} />
        <Loading label="Loading the order…" />
      </>
    );
  }

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Order' }} />
        <ErrorState
          title={error.status === 404 ? 'Order not found' : 'Could not load this order'}
          message={error.status === 404 ? 'This order does not exist, or it is not yours.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="vendor-order-error"
        />
      </>
    );
  }

  const { order, shipments, sellerNote, canProcess, canReadyToShip, canShip, canCancel, canCollectCash } = query.data;

  const undispatched = shipments.filter((shipment) => !shipment.dispatchedAt);

  if (showShipment) {
    return (
      <FulfilShipmentForm
        orderId={order.id}
        pendingCount={undispatched.length}
        onDone={() => setShowShipment(false)}
      />
    );
  }

  const cashOnDelivery = order.payment?.method === 'COD';
  const cashCollected = cashOnDelivery && order.paymentStatus === 'VERIFIED';

  const busy =
    startProcessing.isPending ||
    markReady.isPending ||
    dispatch.isPending ||
    recordDelivery.isPending ||
    collectCash.isPending ||
    cancelOrder.isPending;

  const failure = (startProcessing.error ??
    markReady.error ??
    dispatch.error ??
    cancelOrder.error ??
    recordDelivery.error ??
    collectCash.error) as ApiError | null;

  const shipped = ['SHIPPED', 'IN_TRANSIT'].includes(order.status);
  const address = order.shippingAddress;
  const hasActions = canProcess || canReadyToShip || canShip || shipped || canCollectCash || canCancel;

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: order.orderNumber }} />

      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        <View style={{ gap: spacing.sm }}>
          <AppText variant="title" accessibilityRole="header" testID="vendor-order-number">
            {order.orderNumber}
          </AppText>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            <Badge label={order.status} tone={orderStatusTone(order.status)} testID="vendor-order-status" />
            {order.disputeId ? <Badge label="Disputed" tone="danger" /> : null}
            <Badge label={order.channel === 'B2B' ? 'Wholesale' : 'Retail'} />
          </Row>
          <AppText variant="small" color={colors.muted}>
            {formatMoney(order.totals.grandTotal)} ·{' '}
            {cashOnDelivery ? (
              <>
                Cash on delivery ·{' '}
                <AppText variant="small" color={cashCollected ? colors.success : colors.ink}>
                  {cashCollected ? 'cash collected' : 'cash due on delivery'}
                </AppText>
              </>
            ) : (
              `paid ${humanise(order.paymentStatus).toLowerCase()}`
            )}
            {order.b2b?.quotationNumber ? ` · quotation ${order.b2b.quotationNumber}` : ''}
          </AppText>
          {order.sharedWithOtherSellers ? (
            <AppText variant="caption" color={colors.muted}>
              This order includes other sellers’ items. Your lines come to {formatMoney(order.sellerTotals.lineTotal)}.
            </AppText>
          ) : null}
        </View>

        {failure ? (
          <Alert tone="danger" testID="vendor-order-action-error">
            {failure.message}
          </Alert>
        ) : null}

        {order.disputeId ? (
          <Alert tone="danger" title="This order is in dispute">
            <AppText variant="small" color={colors.inkSoft}>
              Fulfilment is paused until it is settled.
            </AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button
                title="Open the dispute"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => router.push(`/vendor/dispute/${order.disputeId}` as never)}
                testID="vendor-order-open-dispute"
              />
            </View>
          </Alert>
        ) : null}

        {order.status === 'REFUND_REQUESTED' ? (
          <Alert tone="warning" title="The buyer has requested a refund">
            {order.refundReason ?? 'No reason was given.'}
          </Alert>
        ) : null}

        {/*
          Every button below is drawn because the SERVER said the step is open
          on this order right now, and each is refused there if it is not.
        */}
        {hasActions ? (
          <View style={{ gap: spacing.sm }}>
            {canProcess ? (
              <Button
                title="Start processing"
                onPress={() => startProcessing.mutate({ orderId: order.id })}
                loading={startProcessing.isPending}
                disabled={busy}
                accessibilityHint="Marks this order as being prepared"
                testID="process-order"
              />
            ) : null}
            {canReadyToShip ? (
              <Button
                title="Mark ready to ship"
                onPress={() => markReady.mutate({ orderId: order.id })}
                loading={markReady.isPending}
                disabled={busy}
                testID="ready-to-ship"
              />
            ) : null}
            {canShip ? (
              <Button
                title="Create a shipment"
                variant="secondary"
                onPress={() => setShowShipment(true)}
                disabled={busy}
                testID="open-shipment-form"
              />
            ) : null}
            {shipped ? (
              <Button
                title="Record delivery"
                variant="secondary"
                onPress={() => setConfirm('delivered')}
                loading={recordDelivery.isPending}
                disabled={busy}
                testID="record-delivery"
              />
            ) : null}
            {canCollectCash ? (
              <Button
                title="Cash collected"
                onPress={() => setConfirm('collect')}
                disabled={busy}
                testID="collect-cash"
              />
            ) : null}
            {canCancel ? (
              <Button
                title="Cancel"
                variant="danger"
                onPress={() => setConfirm('cancel')}
                disabled={busy}
                testID="cancel-order"
              />
            ) : null}
          </View>
        ) : null}

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            To fulfil
          </AppText>
          <Divider />
          <View style={{ gap: spacing.md }}>
            {order.items.map((item) => (
              <Row key={item.id} justify="space-between" align="flex-start" gap={spacing.md}>
                <View style={{ flex: 1 }}>
                  <AppText variant="bodyStrong">{item.name}</AppText>
                  {item.sku ? (
                    <AppText variant="caption" color={colors.muted}>
                      {item.sku}
                    </AppText>
                  ) : null}
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                    {item.quantity} units
                  </AppText>
                  <AppText variant="small" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
                    {formatMoney(item.unitPrice)} each
                  </AppText>
                </View>
              </Row>
            ))}
          </View>
          {sellerNote ? (
            <View
              style={{
                marginTop: spacing.md,
                padding: spacing.md,
                borderRadius: radius.md,
                backgroundColor: colors.surfaceMuted,
              }}
            >
              <AppText variant="small">Your note: {sellerNote}</AppText>
            </View>
          ) : null}
        </Card>

        {shipments.length > 0 ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Consignments
            </AppText>
            <Divider />
            <View style={{ gap: spacing.md }}>
              {shipments.map((shipment) => (
                <FulfilShipmentCard key={shipment.id} shipment={shipment}>
                  {shipment.dispatchedAt ? null : (
                    <FulfilDispatchForm
                      shipment={shipment}
                      pending={dispatch.isPending && dispatch.variables?.shipmentId === shipment.id}
                      disabled={busy}
                      onDispatch={(input) => dispatch.mutate({ orderId: order.id, ...input })}
                    />
                  )}
                </FulfilShipmentCard>
              ))}
            </View>
          </Card>
        ) : null}

        <Card>
          <AppText variant="heading" accessibilityRole="header">
            History
          </AppText>
          <Divider />
          <FulfilTimeline timeline={order.timeline ?? []} />
        </Card>

        <OrderInvoices
          query={invoice}
          invoicesOf={(data) => [data.invoice]}
          linkPathFor={() => ENDPOINTS.vendor.orderInvoiceLink(order.id)}
          note="Your invoice for your items on this order."
        />

        {address ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Deliver to
            </AppText>
            <Divider />
            <AppText variant="bodyStrong">{address.recipientName}</AppText>
            {address.recipientPhone ? (
              <AppText variant="small" color={colors.muted}>
                {address.recipientPhone}
              </AppText>
            ) : null}
            <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.xs }}>
              {address.line1}
            </AppText>
            {address.line2 ? (
              <AppText variant="small" color={colors.muted}>
                {address.line2}
              </AppText>
            ) : null}
            <AppText variant="small" color={colors.muted}>
              {[address.city, address.state, address.pincode].filter(Boolean).join(', ')}
            </AppText>
          </Card>
        ) : null}

        {order.b2b ? (
          <Card>
            <AppText variant="heading" accessibilityRole="header">
              Agreed terms
            </AppText>
            <Divider />
            <View style={{ gap: spacing.sm }}>
              <Term label="Payment" value={order.b2b.paymentTerms} />
              <Term label="Delivery" value={order.b2b.deliveryTerms} />
              <Term
                label="Lead time"
                value={order.b2b.deliveryDays != null ? `${order.b2b.deliveryDays} days` : null}
              />
              <Term label="Packaging" value={order.b2b.packaging} />
            </View>
          </Card>
        ) : null}
      </ScrollView>

      <ConfirmDialog
        open={confirm === 'cancel'}
        title="Cancel this order?"
        message={
          cashOnDelivery && !cashCollected
            ? 'The stock returns to your inventory. This is cash on delivery and nothing has been paid, so there is nothing to refund. This cannot be undone.'
            : 'The stock returns to your inventory and the buyer is refunded in full. This cannot be undone.'
        }
        confirmLabel="Cancel the order"
        cancelLabel="Keep the order"
        destructive
        loading={cancelOrder.isPending}
        onCancel={() => setConfirm(null)}
        // Closed either way; a refusal is shown at the top of the order.
        onConfirm={() => cancelOrder.mutate({ orderId: order.id }, { onSettled: () => setConfirm(null) })}
        testID="cancel-order-dialog"
      />

      {/*
        Recording money received. Asked twice, like cancelling: it cannot be
        undone from here, and it releases the seller's settlement.
      */}
      <ConfirmDialog
        open={confirm === 'collect'}
        title="Record the cash as collected?"
        message={`Confirm you have received ${formatMoney(order.totals.grandTotal)} in cash for order ${order.orderNumber}. You keep the cash, so nothing is paid out to you for this sale; the platform's commission on it is charged to your settlement balance instead. This cannot be undone here.`}
        confirmLabel="Cash collected"
        loading={collectCash.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => collectCash.mutate({ orderId: order.id }, { onSettled: () => setConfirm(null) })}
        testID="collect-cash-dialog"
      />

      {/* One tap on the website. Asked here, where a tap lands a few millimetres off. */}
      <ConfirmDialog
        open={confirm === 'delivered'}
        title="Record delivery?"
        message={`Confirm order ${order.orderNumber} has reached the buyer. This cannot be undone here.`}
        confirmLabel="Record delivery"
        loading={recordDelivery.isPending}
        onCancel={() => setConfirm(null)}
        onConfirm={() => recordDelivery.mutate({ orderId: order.id }, { onSettled: () => setConfirm(null) })}
        testID="record-delivery-dialog"
      />
    </KeyboardScreen>
  );
}
