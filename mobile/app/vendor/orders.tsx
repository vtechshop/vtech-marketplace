import React, { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  ORDER_STATUS_FILTERS,
  nextAction,
  orderStatusTone,
  useSellerOrders,
  type OrderChannel,
  type SellerOrder,
} from '../../src/features/vendor/sellerFulfilment';
import { shortDate } from '../../src/features/vendor/sellerFormat';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  radius,
  spacing,
  touchTarget,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  THE FULFILMENT QUEUE — `pages/vendor/VendorB2BOrders.jsx`
 * ==========================================================================
 *
 * BOTH CHANNELS, switchable. A paid retail order used to be invisible to the
 * only person who could ship it — the endpoint behind this returned wholesale
 * only — so it never reached DELIVERED and never settled. The channel is
 * explicit here for that reason, and `?channel=` on the route picks the half a
 * link wants.
 *
 * Ordered by what needs doing: the status filter defaults to everything, but
 * "confirmed and not yet packed" is one tap away, and the next action is named
 * on every row. Channel, status and search are all the SERVER's filters —
 * nothing is filtered on the phone.
 */

const CHANNELS: { value: OrderChannel; label: string }[] = [
  { value: 'B2B', label: 'Wholesale' },
  { value: 'B2C', label: 'Retail' },
];

function OrderRow({ order, onOpen }: { order: SellerOrder; onOpen: () => void }) {
  const action = nextAction(order.status);
  const shipments = order.fulfillment?.shipmentCount ?? 0;

  return (
    <Card
      onPress={onOpen}
      accessibilityLabel={`Order ${order.orderNumber}, ${order.status.toLowerCase().replace(/_/g, ' ')}, ${formatMoney(order.totals.grandTotal)}`}
      testID={`vendor-order-${order.id}`}
      style={{ gap: spacing.sm }}
    >
      <Row justify="space-between" align="flex-start" gap={spacing.md}>
        <AppText variant="bodyStrong" style={{ flex: 1 }}>
          {order.orderNumber}
        </AppText>
        <AppText variant="bodyStrong" style={styles.figures}>
          {formatMoney(order.totals.grandTotal)}
        </AppText>
      </Row>

      <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
        <Badge label={order.status} tone={orderStatusTone(order.status)} />
        {order.disputeId ? <Badge label="Disputed" tone="danger" /> : null}
        {action ? <Badge label={action} tone="brand" /> : null}
      </Row>

      <AppText variant="small" color={colors.muted} numberOfLines={2}>
        {order.items.map((item) => `${item.name} × ${item.quantity}`).join(', ')}
      </AppText>

      <AppText variant="caption" color={colors.muted}>
        {order.b2b?.quotationNumber ? `Quotation ${order.b2b.quotationNumber} · ` : ''}
        placed {shortDate(order.placedAt)}
        {shipments > 0 ? ` · ${shipments} consignment${shipments === 1 ? '' : 's'}` : ''}
      </AppText>
    </Card>
  );
}

export default function VendorOrders() {
  const router = useRouter();
  const params = useLocalSearchParams<{ channel?: string }>();

  // An absent or unrecognised value falls back to wholesale, as on the website.
  const [channel, setChannel] = useState<OrderChannel>(params.channel === 'B2C' ? 'B2C' : 'B2B');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  // One request per pause in typing, not one per key.
  const term = useDebouncedValue(search.trim());

  const query = useSellerOrders({ channel, status: status || undefined, search: term || undefined });
  const orders = query.data?.pages.flatMap((page) => page.items) ?? [];
  const error = query.error as ApiError | null;
  const narrowed = Boolean(status || term);
  const retail = channel === 'B2C';

  return (
    <>
      <Stack.Screen options={{ title: retail ? 'Retail orders' : 'Wholesale orders' }} />
      <FlatList
        testID="vendor-orders-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={orders}
        keyExtractor={(order) => order.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={8}
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(query);
        }}
        refreshing={query.isRefetching && !query.isFetchingNextPage}
        onRefresh={() => void query.refetch()}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={query} testID="vendor-orders" />
            {<View style={{ gap: spacing.md }}>
            <PageHeader
              title={retail ? 'Retail orders' : 'Wholesale orders'}
              description={
                retail
                  ? 'Orders placed from the storefront. Payment is verified before an order reaches you.'
                  : 'Orders from accepted quotations. Payment is verified before an order reaches you.'
              }
            />

            <View accessibilityRole="tablist" accessibilityLabel="Order channel" style={styles.tabs}>
              {CHANNELS.map((tab) => {
                const selected = channel === tab.value;
                return (
                  <Pressable
                    key={tab.value}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`${tab.label} orders`}
                    testID={`vendor-orders-channel-${tab.value}`}
                    onPress={() => {
                      setChannel(tab.value);
                      // A status chosen for one channel is not a filter the other asked for.
                      setStatus('');
                    }}
                    style={[styles.tab, selected && { backgroundColor: colors.surface }]}
                  >
                    <AppText variant={selected ? 'bodyStrong' : 'body'} color={selected ? colors.ink : colors.muted}>
                      {tab.label}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            <View>
              <Select
                label="Filter by status"
                value={status}
                options={ORDER_STATUS_FILTERS}
                onChange={setStatus}
                placeholder="All statuses"
                testID="vendor-orders-status"
              />
              <Input
                label="Search"
                value={search}
                onChangeText={setSearch}
                placeholder="ORD- or QTN-"
                hint="Order or quotation number."
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={60}
                returnKeyType="search"
                testID="vendor-orders-search"
              />
            </View>
          </View>}
          </>
        }
        ListEmptyComponent={
          query.isPending ? (
            <Loading label="Loading orders…" />
          ) : error && !query.data ? (
            <ErrorState
              title="Could not load your orders"
              message={error.message}
              onRetry={error.isRetryable ? () => void query.refetch() : undefined}
              testID="vendor-orders-error"
            />
          ) : (
            <EmptyState
              title={narrowed ? 'Nothing matches' : retail ? 'No retail orders yet' : 'No wholesale orders yet'}
              description={
                narrowed
                  ? 'Try a different filter or search term.'
                  : retail
                    ? 'Orders placed from the storefront appear here.'
                    : 'An order appears here when a buyer accepts one of your quotations and pays for it.'
              }
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={query} what="orders" testID="vendor-orders" />}
        renderItem={({ item }) => <OrderRow order={item} onOpen={() => router.push(`/vendor/order/${item.id}`)} />}
      />
    </>
  );
}

const styles = StyleSheet.create({
  figures: { fontVariant: ['tabular-nums'] },
  tabs: {
    flexDirection: 'row',
    gap: spacing.xs,
    backgroundColor: colors.surfaceSunken,
    borderRadius: radius.md,
    padding: spacing.xs,
  },
  tab: {
    flex: 1,
    minHeight: touchTarget - spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
  },
});
