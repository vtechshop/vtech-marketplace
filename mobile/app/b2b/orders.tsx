import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useB2BOrders } from '../../src/features/b2b/useB2B';
import {
  ORDER_STATUS_FILTERS,
  orderTone,
  paymentTone,
  shortDate,
  statusLabel,
} from '../../src/features/b2b/display';
import type { B2BOrder } from '../../src/features/b2b/types';
import { Thumb } from '../../src/components/b2b/bits';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';
import type { ApiError } from '../../src/api/client';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  WHOLESALE ORDERS
 * ==========================================================================
 *
 * The buyer's wholesale orders — the phone's `/b2b/orders`.
 *
 * Separate from the retail order list because the jobs differ: a shopper checks
 * whether a parcel has arrived, a procurement buyer tracks a consignment
 * against agreed terms and needs the quotation it came from within reach.
 *
 * The status filter is the server's (`?status=`), over all of the buyer's
 * orders, a page at a time.
 */
export default function B2BOrders() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const query = useB2BOrders(status);

  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <Stack.Screen options={{ title: 'Wholesale orders' }} />
      <FlatList
        testID="b2b-orders-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={orders}
        keyExtractor={(order) => order.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        refreshing={query.isRefetching && !query.isFetchingNextPage}
        onRefresh={() => void query.refetch()}
        initialNumToRender={6}
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(query);
        }}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={query} testID="b2b-orders" />
            {<View>
            <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
              Orders created from accepted quotations, with their fulfilment and payment state.
            </AppText>
            <Select
              label="Filter by status"
              value={status}
              options={ORDER_STATUS_FILTERS}
              onChange={setStatus}
              testID="b2b-orders-status"
            />
          </View>}
          </>
        }
        ListEmptyComponent={
          query.isPending ? (
            <Loading label="Loading your orders…" />
          ) : query.isError && !query.data ? (
            <ErrorState
              error={query.error as ApiError}
              title="Could not load your orders"
              message={(query.error as ApiError).message}
              onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
            />
          ) : (
            <EmptyState
              title={status ? 'Nothing with that status' : 'No wholesale orders yet'}
              description={
                status ? 'Try a different filter.' : 'An order appears here when you accept a supplier’s quotation.'
              }
              actionLabel={status ? undefined : 'Go to procurement'}
              onAction={status ? undefined : () => router.push('/b2b')}
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={query} what="orders" testID="b2b-orders" />}
        renderItem={({ item }) => (
          <B2BOrderRow order={item} onPress={() => router.push(`/b2b/order/${item.id}`)} />
        )}
      />
    </>
  );
}

/**
 * One wholesale order: what was bought, at what AGREED price, and where it
 * stands — payment and fulfilment as two separate states, because a paid order
 * can still be waiting to ship. The unit price is the one on the order's own
 * line, which is the price the accepted quotation fixed; nothing here is
 * recalculated.
 */
function B2BOrderRow({ order, onPress }: { order: B2BOrder; onPress: () => void }) {
  const shipped = order.fulfillment?.shipmentCount ?? 0;

  return (
    <Card
      onPress={onPress}
      testID={`b2b-order-${order.id}`}
      accessibilityLabel={`${shipped > 0 ? 'Track order' : 'Open'} ${order.orderNumber}, ${statusLabel(order.status)}`}
    >
      <Row justify="space-between" align="flex-start">
        <View style={{ flex: 1, paddingRight: spacing.sm, gap: spacing.xs }}>
          <AppText variant="bodyStrong">{order.orderNumber}</AppText>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
            {order.disputeId ? <Badge label="Disputed" tone="danger" /> : null}
            {order.refundedAmount > 0 ? (
              <Badge label={`${formatMoney(order.refundedAmount)} refunded`} tone="warning" />
            ) : null}
          </Row>
          <AppText variant="caption" color={colors.muted}>
            {order.placedAt ? `Placed ${shortDate(order.placedAt)}` : ''}
            {order.b2b?.quotationNumber ? ` · from quotation ${order.b2b.quotationNumber}` : ''}
          </AppText>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <AppText variant="caption" color={colors.muted}>
            Order total
          </AppText>
          <AppText variant="heading" style={{ fontVariant: ['tabular-nums'] }}>
            {formatMoney(order.totals.grandTotal)}
          </AppText>
        </View>
      </Row>

      <Divider />

      <View style={{ gap: spacing.sm }}>
        {order.items.map((item) => (
          <Row key={item.id} gap={spacing.md}>
            <Thumb src={item.image} size={44} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="smallStrong" numberOfLines={1}>
                {item.name}
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                {item.sku ? `${item.sku} · ` : ''}
                {item.quantity} {item.unit ?? 'units'} × {formatMoney(item.unitPrice)} agreed
              </AppText>
            </View>
            <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
              {formatMoney(item.lineTotal)}
            </AppText>
          </Row>
        ))}
      </View>

      <Divider />

      <Row gap={spacing.md} style={{ flexWrap: 'wrap' }}>
        <Row gap={spacing.xs}>
          <AppText variant="caption" color={colors.muted}>
            Payment
          </AppText>
          <Badge label={statusLabel(order.paymentStatus)} tone={paymentTone(order.paymentStatus)} />
        </Row>
        <Row gap={spacing.xs}>
          <AppText variant="caption" color={colors.muted}>
            Fulfilment
          </AppText>
          <Badge label={statusLabel(order.status)} tone={orderTone(order.status)} />
        </Row>
        {shipped > 0 ? (
          <AppText variant="caption" color={colors.muted}>
            Shipments{' '}
            <AppText variant="caption" style={{ fontWeight: '600' }}>
              {shipped}
              {order.fulfillment?.shippedAt ? ` · dispatched ${shortDate(order.fulfillment.shippedAt)}` : ''}
            </AppText>
          </AppText>
        ) : null}
      </Row>
    </Card>
  );
}
