import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useB2BOrders } from '../../src/features/b2b/useB2B';
import { statusTone } from '../(tabs)/orders';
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
 * Wholesale orders.
 *
 * These came from an accepted quotation, so the price on each is the one the
 * buyer negotiated — not a catalogue price. The detail screen carries the
 * server's `canCancel`, `canRequestRefund` and `canDispute`, which is where
 * every action decision is made.
 */
export default function B2BOrders() {
  const router = useRouter();
  const query = useB2BOrders();

  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (query.isPending) return <Loading label="Loading your orders…" />;

  if (query.isError) {
    const error = query.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void query.refetch() : undefined}
      />
    );
  }

  return (
    <FlatList
      data={orders}
      keyExtractor={(order) => order.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
      initialNumToRender={10}
      windowSize={7}
      removeClippedSubviews
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
      }}
      ListEmptyComponent={
        <EmptyState
          title="No wholesale orders yet"
          description="Accepting a quotation creates an order, and it appears here."
        />
      }
      ListFooterComponent={query.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item: order }) => (
        <Card
          onPress={() => router.push(`/order/${order.id}`)}
          accessibilityLabel={`Order ${order.orderNumber}, ${order.status.toLowerCase()}`}
          testID={`b2b-order-${order.id}`}
        >
          <Row justify="space-between">
            <AppText variant="bodyStrong">{order.orderNumber}</AppText>
            <Badge label={order.status.replace(/_/g, ' ')} tone={statusTone(order.status)} />
          </Row>

          <Row justify="space-between" style={{ marginTop: spacing.sm }}>
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              <AppText variant="caption" color={colors.muted}>
                {order.items?.length ?? 0} line{(order.items?.length ?? 0) === 1 ? '' : 's'} ·{' '}
                {new Date(order.createdAt).toLocaleDateString()}
              </AppText>
            </View>
            <AppText variant="bodyStrong">{formatMoney(order.totals?.grandTotal)}</AppText>
          </Row>
        </Card>
      )}
    />
  );
}
