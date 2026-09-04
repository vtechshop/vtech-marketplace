import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useOrders } from '../../src/features/commerce/useCommerce';
import { useAuth } from '../../src/auth/AuthProvider';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * The customer's orders.
 *
 * Status is rendered from the server's value, mapped only to a colour. The app
 * has no order state machine and does not decide what any status permits —
 * that arrives per order on the detail screen as `canCancel` and
 * `canConfirmDelivery` (Phase P3).
 */

export function statusTone(status: string): 'success' | 'warning' | 'danger' | 'info' | 'neutral' {
  if (['DELIVERED', 'COMPLETED', 'BUYER_CONFIRMED'].includes(status)) return 'success';
  if (['CANCELLED', 'REFUNDED', 'RETURNED'].includes(status)) return 'danger';
  if (['DISPUTED', 'REFUND_REQUESTED'].includes(status)) return 'warning';
  if (['SHIPPED', 'IN_TRANSIT', 'READY_TO_SHIP'].includes(status)) return 'info';
  return 'neutral';
}

export default function OrdersScreen() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const orders = useOrders();

  if (!isAuthenticated) {
    return (
      <EmptyState
        title="Sign in to see your orders"
        actionLabel="Sign in"
        onAction={() => router.push('/(auth)/login')}
      />
    );
  }

  if (orders.isPending) return <Loading label="Loading your orders…" />;

  if (orders.isError) {
    const error = orders.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void orders.refetch() : undefined}
      />
    );
  }

  const list = orders.data?.data ?? [];

  return (
    <FlatList
      data={list}
      keyExtractor={(order) => order.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      ListEmptyComponent={
        <EmptyState
          title="No orders yet"
          description="Anything you buy will appear here."
          actionLabel="Start shopping"
          onAction={() => router.push('/(tabs)')}
        />
      }
      renderItem={({ item: order }) => (
        <Card
          onPress={() => router.push(`/order/${order.id}`)}
          accessibilityLabel={`Order ${order.orderNumber}, ${order.status.toLowerCase()}`}
          testID={`order-${order.id}`}
        >
          <Row justify="space-between">
            <AppText variant="bodyStrong">{order.orderNumber}</AppText>
            <Badge label={order.status.replace(/_/g, ' ')} tone={statusTone(order.status)} />
          </Row>

          <Row justify="space-between" style={{ marginTop: spacing.sm }}>
            <AppText variant="caption" color={colors.muted}>
              {order.items?.length ?? 0} item{(order.items?.length ?? 0) === 1 ? '' : 's'}
              {order.channel === 'B2B' ? ' · Wholesale' : ''}
            </AppText>
            <AppText variant="bodyStrong">{formatMoney(order.totals?.grandTotal)}</AppText>
          </Row>

          <View style={{ marginTop: spacing.xs }}>
            <AppText variant="caption" color={colors.muted}>
              {new Date(order.createdAt).toLocaleDateString()}
            </AppText>
          </View>
        </Card>
      )}
    />
  );
}
