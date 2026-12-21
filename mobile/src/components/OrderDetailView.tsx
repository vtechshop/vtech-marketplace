import React from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { Alert, AppText, Badge, Button, Card, Divider, Row, SummaryRow, colors, spacing } from '../ui';
import { formatMoney } from '../lib/money';
import {
  formatDay,
  formatRate,
  orderStatusLabel,
  paymentMethodLabel,
  warrantyText,
  type OrderView,
} from '../features/orders/orderDisplay';
import { statusTone } from './OrderCard';
import { LineThumb } from './customer/LineBits';
import { OrderTracking } from './customer/OrderTracking';
import type { PaymentRecovery } from '../api/types';
import {
  UNRESOLVED_PAYMENT_MESSAGE,
  isPaymentBeingVerified,
} from '../features/payments/razorpayRetry';

/**
 * One order, in full — the body shared by a shopper's order and a wholesale one
 * (`client/src/pages/OrderDetail.jsx`).
 *
 * EVERYTHING SHOWN IS THE SNAPSHOT TAKEN AT PLACEMENT — the prices charged and
 * the address used, not whatever those are today. That is what makes this a
 * record rather than a re-render of the current catalogue.
 *
 * ---------------------------------------------------------------------------
 * IT READS WHAT THE SERVER SENDS, UNDER THE NAMES THE SERVER USES
 * ---------------------------------------------------------------------------
 * `Order.toCustomerJSON()` is the contract: the money is `totals.taxTotal`,
 * `deliveryTotal` and `discountTotal`; the history is `timeline`; a line is
 * identified by its own `id`. This screen once read `totals.tax` and
 * `statusHistory` — names that do not exist in the response — so the tax row
 * showed a dash and the tracking card was never drawn, for every order.
 *
 * ---------------------------------------------------------------------------
 * IT DECIDES NOTHING, AND IT DOES NOT KNOW WHICH ENDPOINTS IT IS ON
 * ---------------------------------------------------------------------------
 * Cancel and Confirm delivery are drawn because the caller was told by the
 * server that they are allowed, and pressing one calls back to the caller. A
 * retail order and a wholesale order are cancelled through different routes —
 * sending a wholesale order's cancellation to the retail route answers "not
 * found" — and keeping the routes out of here is what stops that recurring.
 *
 * "Pay now" hands off to the payment screen, which owns the whole payment
 * conversation. This view never opens a payment itself: a second place to start
 * one from is always the one that gets tapped twice.
 */

/** Waiting to be paid for. The server opens a payment attempt for these and no others. */
const AWAITING_PAYMENT = ['PENDING', 'PAYMENT_PENDING'];

export function OrderDetailView({
  order,
  canCancel,
  canConfirmDelivery,
  paymentRecovery,
  onCancel,
  onConfirmDelivery,
  onPayNow,
  cancelling = false,
  confirming = false,
  errorMessage,
  onOpenProduct,
  refreshing,
  onRefresh,
  lineFooter,
  itemsNote,
  children,
}: {
  order: OrderView;
  canCancel: boolean;
  canConfirmDelivery: boolean;
  /** The server's decision on paying this order again. */
  paymentRecovery?: PaymentRecovery;
  onCancel: () => void;
  onConfirmDelivery: () => void;
  /** Opens the payment screen for this order. */
  onPayNow: () => void;
  cancelling?: boolean;
  confirming?: boolean;
  errorMessage?: string | null;
  /** Opens a purchased product's own page. Lines are plain text when absent. */
  onOpenProduct?: (productId: string) => void;
  /** Pull to read the order again. Both, or neither. */
  refreshing?: boolean;
  onRefresh?: () => void;
  /** More for this kind of order, drawn above the actions — a caller's own panels. */
  children?: React.ReactNode;
  /** Drawn under one line — a retail order's replacement button or request status. */
  lineFooter?: (line: OrderView['items'][number]) => React.ReactNode;
  /** Drawn at the foot of the Items card — e.g. why no replacement can be asked for. */
  itemsNote?: React.ReactNode;
}) {
  const busy = cancelling || confirming;

  const method = order.payment?.method ?? null;
  const isCod = method === 'COD';
  const paid = order.paymentStatus === 'VERIFIED';
  const cancelled = order.status === 'CANCELLED';
  // Still to be paid for, online. A cash-on-delivery order is paid at the door.
  const awaitingPayment = AWAITING_PAYMENT.includes(order.status) && !paid && !isCod;
  // The server's decision: a gateway payment on this order is still being established.
  const paymentVerifying = awaitingPayment && isPaymentBeingVerified(paymentRecovery);

  const address = order.shippingAddress;
  const methodName = paymentMethodLabel(method);

  return (
    <ScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      refreshControl={
        onRefresh ? <RefreshControl refreshing={Boolean(refreshing)} onRefresh={onRefresh} /> : undefined
      }
    >
      <Card>
        <Row justify="space-between" align="flex-start" style={{ flexWrap: 'wrap' }}>
          <AppText variant="heading" accessibilityRole="header" style={{ flexShrink: 1 }}>
            {order.orderNumber}
          </AppText>
          <Badge label={order.status} tone={statusTone(order.status)} testID="order-status" />
        </Row>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          Placed {formatDay(order.placedAt)}
        </AppText>
        <Row gap={spacing.xs} style={{ marginTop: spacing.sm, flexWrap: 'wrap' }}>
          <Badge label={`Payment: ${orderStatusLabel(order.paymentStatus)}`} />
          {method ? <Badge label={methodName ?? method} /> : null}
          {order.channel === 'B2B' ? <Badge label="Wholesale" tone="info" /> : null}
        </Row>
        {order.b2b?.quotationNumber ? (
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            From quotation {order.b2b.quotationNumber}
          </AppText>
        ) : null}
      </Card>

      {errorMessage ? (
        <Alert tone="danger" testID="order-action-error">
          {errorMessage}
        </Alert>
      ) : null}

      {paymentVerifying ? (
        <Alert tone="warning" title="Your payment is being verified" testID="order-payment-verifying">
          <AppText variant="small" color={colors.inkSoft}>
            {UNRESOLVED_PAYMENT_MESSAGE}
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Check payment status"
              onPress={onPayNow}
              disabled={busy}
              testID="check-payment-status"
            />
          </View>
        </Alert>
      ) : null}

      {awaitingPayment && !paymentVerifying ? (
        <Alert tone="warning" title="Awaiting payment" testID="order-awaiting-payment">
          <AppText variant="small" color={colors.inkSoft}>
            This order is held until payment is completed
            {order.stockReserved ? ', and the stock is reserved for you in the meantime' : ''}.{' '}
            {formatMoney(order.totals.grandTotal)} is still to be paid.
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button title="Pay now" onPress={onPayNow} disabled={busy} testID="pay-now" />
          </View>
        </Alert>
      ) : null}

      {/*
        Cash on delivery: confirmed, with money still to pay. Said plainly,
        because nothing else on the screen asks for payment — there is no
        gateway step, and the amount is paid to whoever delivers the order.
      */}
      {isCod && !paid && !cancelled ? (
        <Alert tone="info" title="Cash on delivery" testID="order-cod-due">
          {`${formatMoney(order.totals.grandTotal)} is due in cash when this order is delivered.`}
        </Alert>
      ) : null}

      {order.paymentStatus === 'FAILED' && order.status === 'PAYMENT_PENDING' && !paymentVerifying ? (
        <Alert tone="danger" title="The last payment did not go through" testID="order-payment-failed">
          {paymentRecovery?.requiresGatewayConfirmation
            ? 'You can try again from the payment page.'
            : 'You can try again from the payment page. If your bank shows a payment for this order, it is matched to the order automatically, or refunded in full.'}
        </Alert>
      ) : null}

      {/* Said only when the server says so: `false`, not merely absent. */}
      {order.stockReserved === false && !cancelled ? (
        <Alert tone="info" testID="order-stock-not-reserved">
          Stock for this order has not been reserved yet. Availability is confirmed when the seller
          accepts the order.
        </Alert>
      ) : null}

      {cancelled && order.cancellationReason ? (
        <Alert tone="warning" title="This order was cancelled" testID="order-cancelled">
          {`Reason: ${order.cancellationReason}`}
        </Alert>
      ) : null}

      {/* Where the order is, from its own status and history. */}
      <OrderTracking order={order} />

      <Card>
        <AppText variant="heading" accessibilityRole="header">
          Items
        </AppText>
        <AppText variant="small" color={colors.muted}>
          Prices as charged at the time you ordered.
        </AppText>
        <Divider />
        <View style={{ gap: spacing.md }}>
          {order.items.map((line) => {
            const warranty = warrantyText(line.warranty);
            const name = (
              <AppText variant="smallStrong" numberOfLines={3}>
                {line.name}
              </AppText>
            );

            return (
              <View
                key={line.id}
                style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}
                testID={`order-line-${line.id}`}
              >
                <LineThumb uri={line.image} size={56} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  {onOpenProduct ? (
                    <Pressable
                      onPress={() => onOpenProduct(line.productId)}
                      accessibilityRole="link"
                      accessibilityLabel={line.name}
                      accessibilityHint="Opens the product"
                      hitSlop={6}
                    >
                      {name}
                    </Pressable>
                  ) : (
                    name
                  )}
                  {line.sku ? (
                    <AppText variant="caption" color={colors.muted}>
                      SKU {line.sku}
                    </AppText>
                  ) : null}
                  {/* The warranty recorded when this was bought. */}
                  {warranty ? (
                    <AppText variant="caption" color={colors.inkSoft}>
                      {warranty}
                    </AppText>
                  ) : null}
                  <AppText variant="caption" color={colors.muted}>
                    {line.quantity} × {formatMoney(line.unitPrice)}
                    {(line.taxRateBasisPoints ?? 0) > 0
                      ? ` · ${formatRate(line.taxRateBasisPoints)} tax ${formatMoney(line.taxAmount)}`
                      : ''}
                  </AppText>
                  {lineFooter ? lineFooter(line) : null}
                </View>
                <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatMoney(line.lineTotal)}
                </AppText>
              </View>
            );
          })}
        </View>
        {itemsNote}
      </Card>

      <Card>
        <AppText variant="heading" accessibilityRole="header">
          Payment summary
        </AppText>
        <Divider />
        <SummaryRow label="Subtotal" value={formatMoney(order.totals.subtotal)} />
        <SummaryRow label="Tax" value={formatMoney(order.totals.taxTotal)} />
        <SummaryRow
          label="Delivery"
          value={order.totals.deliveryTotal === 0 ? 'Free' : formatMoney(order.totals.deliveryTotal)}
        />
        {order.totals.discountTotal > 0 ? (
          <SummaryRow label="Discount" value={`− ${formatMoney(order.totals.discountTotal)}`} />
        ) : null}
        <Divider />
        <SummaryRow label="Total" value={formatMoney(order.totals.grandTotal)} strong testID="order-total" />
        {/* What has come back, when anything has — the server's own figure. */}
        {(order.refundedAmount ?? 0) > 0 ? (
          <SummaryRow label="Refunded" value={formatMoney(order.refundedAmount)} testID="order-refunded" />
        ) : null}
        <View style={{ marginTop: spacing.sm }}>
          {isCod ? (
            <>
              <SummaryRow label="Payment method" value="Cash on Delivery" />
              <SummaryRow
                label="Payment status"
                value={paid ? 'Paid' : cancelled ? 'Not due — order cancelled' : 'Due on delivery'}
                testID="order-payment-status"
              />
            </>
          ) : (
            <SummaryRow
              label="Payment status"
              value={orderStatusLabel(order.paymentStatus)}
              testID="order-payment-status"
            />
          )}
        </View>
      </Card>

      {address ? (
        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Delivery address
          </AppText>
          <Divider />
          {address.recipientName ? <AppText variant="bodyStrong">{address.recipientName}</AppText> : null}
          <AppText variant="small" color={colors.muted}>
            {[address.line1, address.line2, address.landmark, address.city, address.state, address.pincode]
              .filter(Boolean)
              .join(', ')}
          </AppText>
          {address.country ? (
            <AppText variant="small" color={colors.muted}>
              {address.country}
            </AppText>
          ) : null}
          {address.recipientPhone ? (
            <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.xs }}>
              {address.recipientPhone}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      {order.customerNote ? (
        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Your note
          </AppText>
          <Divider />
          <AppText variant="small" color={colors.muted}>
            {order.customerNote}
          </AppText>
        </Card>
      ) : null}

      {children}

      {/*
        Rendered ONLY because the server said so. No status is inspected for these.
      */}
      {canConfirmDelivery ? (
        <Button
          title="Confirm delivery"
          onPress={onConfirmDelivery}
          loading={confirming}
          disabled={busy}
          testID="confirm-delivery"
          accessibilityHint="Confirms you received this order"
        />
      ) : null}

      {canCancel ? (
        <Button
          title="Cancel order"
          variant="secondary"
          onPress={onCancel}
          loading={cancelling}
          disabled={busy}
          testID="cancel-order"
        />
      ) : null}
    </ScrollView>
  );
}

export default OrderDetailView;
