import React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, Stack } from 'expo-router';
import {
  useCancelOrder,
  useConfirmDelivery,
  useOrder,
} from '../../src/features/commerce/useCommerce';
import { statusTone } from '../(tabs)/orders';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  ORDER DETAIL  (Phase P3, P7, P13)
 * ==========================================================================
 *
 * THE BUTTONS COME FROM THE SERVER.
 *
 * `canCancel` and `canConfirmDelivery` are fields on the response, not
 * conclusions this screen draws from `order.status`. That is the whole of
 * Phase P3 in one place: the app has no order state machine, so it cannot
 * disagree with the one that exists.
 *
 * Reimplementing it here would mean a Cancel button appearing on an order the
 * server will refuse to cancel, and — worse — the two drifting apart the next
 * time a transition is added.
 *
 * Also a deep-link target. Somebody else's order id answers 404, not 403: the
 * server refuses to confirm that an order exists at all (Phase N/O).
 */
export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const order = useOrder(id);
  const cancel = useCancelOrder();
  const confirmDelivery = useConfirmDelivery();

  if (order.isPending) return <Loading label="Loading order…" />;

  if (order.isError) {
    const error = order.error as ApiError;
    return (
      <ErrorState
        title={error.status === 404 ? 'Order not found' : 'Could not load this order'}
        message={
          error.status === 404
            ? 'This order does not exist, or it is not yours.'
            : error.message
        }
        onRetry={error.isRetryable ? () => void order.refetch() : undefined}
      />
    );
  }

  const detail = order.data;
  if (!detail) return <ErrorState title="Order not found" />;

  const { order: item, canCancel, canConfirmDelivery } = detail;
  const busy = cancel.isPending || confirmDelivery.isPending;
  const actionError = (cancel.error ?? confirmDelivery.error) as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: item.orderNumber }} />

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Row justify="space-between">
            <AppText variant="heading">{item.orderNumber}</AppText>
            <Badge label={item.status.replace(/_/g, ' ')} tone={statusTone(item.status)} />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Placed {new Date(item.createdAt).toLocaleString()}
          </AppText>
          <Row gap={spacing.xs} style={{ marginTop: spacing.sm }}>
            <Badge label={`Payment: ${item.paymentStatus.replace(/_/g, ' ')}`} />
            {item.channel === 'B2B' ? <Badge label="Wholesale" tone="info" /> : null}
          </Row>
        </Card>

        <Card>
          <AppText variant="heading">Items</AppText>
          <Divider />
          {item.items.map((line) => (
            <View key={`${line.product}-${line.sku ?? ''}`} style={{ marginBottom: spacing.md }}>
              <Row justify="space-between" align="flex-start">
                <View style={{ flex: 1, paddingRight: spacing.md }}>
                  <AppText variant="body" numberOfLines={2}>
                    {line.name}
                  </AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {line.quantity} × {formatMoney(line.unitPrice)}
                  </AppText>
                </View>
                <AppText variant="bodyStrong">{formatMoney(line.lineTotal)}</AppText>
              </Row>
            </View>
          ))}

          <Divider />

          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Subtotal
            </AppText>
            <AppText variant="caption">{formatMoney(item.totals.subtotal)}</AppText>
          </Row>
          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Tax
            </AppText>
            <AppText variant="caption">{formatMoney(item.totals.tax)}</AppText>
          </Row>
          <Row justify="space-between" style={{ marginTop: spacing.xs }}>
            <AppText variant="bodyStrong">Total</AppText>
            <AppText variant="bodyStrong">{formatMoney(item.totals.grandTotal)}</AppText>
          </Row>
        </Card>

        {item.statusHistory?.length ? (
          <Card>
            <AppText variant="heading">Tracking</AppText>
            <Divider />
            {item.statusHistory.map((step, index) => (
              <Row key={`${step.status}-${index}`} justify="space-between">
                <AppText variant="caption">{step.status.replace(/_/g, ' ')}</AppText>
                <AppText variant="caption" color={colors.muted}>
                  {new Date(step.at).toLocaleDateString()}
                </AppText>
              </Row>
            ))}
          </Card>
        ) : null}

        {actionError ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {actionError.message}
          </AppText>
        ) : null}

        {/*
          Rendered ONLY because the server said so. No status is inspected here.
        */}
        {canConfirmDelivery ? (
          <Button
            title="Confirm delivery"
            onPress={() => confirmDelivery.mutate(item.id)}
            loading={confirmDelivery.isPending}
            disabled={busy}
            testID="confirm-delivery"
            accessibilityHint="Confirms you received this order"
          />
        ) : null}

        {canCancel ? (
          <Button
            title="Cancel order"
            variant="secondary"
            onPress={() => cancel.mutate({ orderId: item.id })}
            loading={cancel.isPending}
            disabled={busy}
            testID="cancel-order"
          />
        ) : null}
      </ScrollView>
    </>
  );
}
