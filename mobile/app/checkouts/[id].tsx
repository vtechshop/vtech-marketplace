import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCheckout } from '../../src/features/commerce/useCommerce';
import { formatMoney } from '../../src/lib/money';
import { formatDay, plural } from '../../src/features/orders/orderDisplay';
import { statusTone } from '../../src/components/OrderCard';
import { Alert, AppText, Badge, Button, Card, ErrorState, Loading, Row, colors, spacing } from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  A MULTI-SELLER CHECKOUT — `client/src/pages/CheckoutDetail.jsx`
 * ==========================================================================
 *
 * What the shopper bought in one go, and each seller's order under it. Every
 * order is its own: its seller sends it, and it is followed, cancelled and
 * refunded on its own screen. This one gathers them, and offers the ONE
 * payment while any of them still waits for it. Every figure is the server's;
 * "Seller 1, 2" are numbers, never names, as at checkout.
 */
export default function CheckoutScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useCheckout(id);
  const [pulling, setPulling] = useState(false);

  if (query.isPending) return <Loading label="Loading your checkout…" />;

  if (query.isError || !query.data) {
    const error = query.error as ApiError | null;
    const missing = error?.status === 404;
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ErrorState
          error={error ?? undefined}
          title={missing ? 'Checkout not found' : 'Could not load this checkout'}
          message={missing ? 'This checkout does not exist, or it is not yours.' : error?.message}
          onRetry={error?.isRetryable ? () => void query.refetch() : undefined}
          testID="checkout-detail-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to your orders"
            variant="secondary"
            onPress={() => router.replace('/(tabs)/orders')}
            testID="checkout-back-to-orders"
          />
        </View>
      </View>
    );
  }

  const { checkout, orders, paymentRecovery } = query.data;
  const due = checkout.amountDue > 0;
  const waiting = checkout.awaitingOrderIds.length;

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      refreshControl={
        <RefreshControl
          refreshing={pulling}
          onRefresh={() => {
            setPulling(true);
            void query.refetch().finally(() => setPulling(false));
          }}
        />
      }
    >
      <Stack.Screen options={{ title: `Checkout ${checkout.checkoutNumber}` }} />
      <Card testID="checkout-detail">
        <AppText variant="heading" accessibilityRole="header">
          {checkout.checkoutNumber}
        </AppText>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          {`Placed ${formatDay(checkout.placedAt)} · ${checkout.sellerCount} orders, one for each seller · ${formatMoney(checkout.totals.grandTotal)}`}
        </AppText>
      </Card>

      {due ? (
        <Alert tone="warning" title="Awaiting payment" testID="checkout-awaiting-payment">
          <AppText variant="small" color={colors.inkSoft}>
            {`${formatMoney(checkout.amountDue)} is still to pay, for ${plural(waiting, 'order', 'orders')}, in one payment.`}
          </AppText>
          <Button
            title={paymentRecovery?.retryEligible === false ? 'Check payment status' : 'Pay now'}
            size="sm"
            fullWidth={false}
            onPress={() => router.push({ pathname: '/checkout/payment', params: { checkoutId: checkout.id } })}
            testID="checkout-pay-now"
          />
        </Alert>
      ) : null}

      {orders.map((order) => (
        <Card
          key={order.id}
          onPress={() => router.push(`/order/${order.id}`)}
          accessibilityLabel={`View order ${order.orderNumber}`}
          testID={`checkout-order-${order.checkout?.sellerIndex ?? order.id}`}
        >
          <AppText variant="caption" color={colors.muted}>
            {`Order ${order.checkout?.sellerIndex ?? ''} · Seller ${order.checkout?.sellerIndex ?? ''}`}
          </AppText>
          <Row justify="space-between" align="center" style={{ marginTop: spacing.xs }}>
            <AppText variant="smallStrong" style={{ flex: 1 }} numberOfLines={1}>
              {order.orderNumber}
            </AppText>
            <Badge label={order.status} tone={statusTone(order.status)} />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            {`${plural(order.items?.length ?? 0, 'item', 'items')} · ${formatMoney(order.totals.grandTotal)}${
              order.totals.deliveryTotal > 0 ? ` (delivery ${formatMoney(order.totals.deliveryTotal)})` : ''
            }`}
          </AppText>
        </Card>
      ))}
    </ScrollView>
  );
}
