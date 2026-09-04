import React, { useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useVendorOrders } from '../../src/features/vendor/useVendor';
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
  radius,
  touchTarget,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  SELLER ORDER BOOK  (Phase P C2)
 * ==========================================================================
 *
 * BOTH CHANNELS, switchable.
 *
 * This is the mobile counterpart of the fix Phase O made to the web console.
 * Before it, `listForSeller` hard-coded `channel: B2B` and there was no request
 * a vendor could make that returned a retail order — so a paid B2C order was
 * invisible to the only person who could ship it, never reached DELIVERED, and
 * never settled. The channel is explicit here for that reason.
 */

const CHANNELS = [
  { value: 'B2C' as const, label: 'Retail' },
  { value: 'B2B' as const, label: 'Wholesale' },
];

export default function VendorOrders() {
  const router = useRouter();
  const params = useLocalSearchParams<{ channel?: string }>();

  const [channel, setChannel] = useState<'B2C' | 'B2B'>(
    params.channel === 'B2B' ? 'B2B' : 'B2C',
  );

  const query = useVendorOrders(channel);
  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ padding: spacing.lg, paddingBottom: spacing.sm }}>
        <View
          accessibilityRole="tablist"
          style={{
            flexDirection: 'row',
            gap: spacing.xs,
            backgroundColor: colors.surfaceMuted,
            borderRadius: radius.md,
            padding: spacing.xs,
          }}
        >
          {CHANNELS.map((tab) => {
            const selected = channel === tab.value;
            return (
              <Pressable
                key={tab.value}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={`${tab.label} orders`}
                onPress={() => setChannel(tab.value)}
                style={{
                  flex: 1,
                  minHeight: touchTarget - spacing.sm,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: radius.sm,
                  backgroundColor: selected ? colors.surface : 'transparent',
                }}
              >
                <AppText variant={selected ? 'bodyStrong' : 'body'} color={selected ? colors.ink : colors.muted}>
                  {tab.label}
                </AppText>
              </Pressable>
            );
          })}
        </View>
      </View>

      {query.isPending ? (
        <Loading label="Loading orders…" />
      ) : query.isError ? (
        <ErrorState
          message={(query.error as ApiError).message}
          onRetry={
            (query.error as ApiError).isRetryable ? () => void query.refetch() : undefined
          }
        />
      ) : (
        <FlatList
          data={orders}
          keyExtractor={(order) => order.id}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
          initialNumToRender={8}
          windowSize={7}
          removeClippedSubviews
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
          }}
          ListEmptyComponent={
            <EmptyState
              title={channel === 'B2C' ? 'No retail orders yet' : 'No wholesale orders yet'}
              description={
                channel === 'B2C'
                  ? 'Orders placed from the storefront appear here.'
                  : 'Orders from accepted quotations appear here.'
              }
            />
          }
          ListFooterComponent={query.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
          renderItem={({ item: order }) => (
            <Card
              onPress={() => router.push(`/vendor/order/${order.id}`)}
              accessibilityLabel={`Order ${order.orderNumber}, ${order.status.toLowerCase()}`}
              testID={`vendor-order-${order.id}`}
            >
              <Row justify="space-between">
                <AppText variant="bodyStrong">{order.orderNumber}</AppText>
                <Badge label={order.status.replace(/_/g, ' ')} tone={statusTone(order.status)} />
              </Row>
              <Row justify="space-between" style={{ marginTop: spacing.sm }}>
                <AppText variant="caption" color={colors.muted}>
                  {order.items?.length ?? 0} line{(order.items?.length ?? 0) === 1 ? '' : 's'} ·{' '}
                  {new Date(order.createdAt).toLocaleDateString()}
                </AppText>
                <AppText variant="bodyStrong">{formatMoney(order.totals?.grandTotal)}</AppText>
              </Row>
            </Card>
          )}
        />
      )}
    </View>
  );
}
