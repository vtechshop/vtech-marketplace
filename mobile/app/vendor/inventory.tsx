import React from 'react';
import { FlatList, View } from 'react-native';
import { useVendorInventory } from '../../src/features/vendor/useVendor';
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
 * ==========================================================================
 *  INVENTORY  (Phase P C2, P3)
 * ==========================================================================
 *
 * AVAILABILITY IS READ, NEVER COMPUTED.
 *
 * `available` is `onHand` minus live reservations, and reservations change
 * whenever anybody opens a payment anywhere in the platform. A phone that
 * subtracted a cached `reserved` from a cached `onHand` would display stock
 * that is already spoken for — an oversell arrived at by arithmetic.
 *
 * So all three figures come from the server, the query never serves a cached
 * copy (`staleTime: 0` in the hook), and this screen only displays them.
 */
export default function VendorInventory() {
  const query = useVendorInventory();
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (query.isPending) return <Loading label="Loading inventory…" />;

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
      data={rows}
      keyExtractor={(row) => row.product}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      initialNumToRender={10}
      windowSize={7}
      removeClippedSubviews
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
      }}
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
      ListEmptyComponent={
        <EmptyState
          title="Nothing stocked yet"
          description="Inventory appears once a product has been created."
        />
      }
      ListFooterComponent={query.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item }) => {
        const low = item.lowStockThreshold != null && item.available <= item.lowStockThreshold;

        return (
          <Card testID={`inventory-${item.product}`}>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="bodyStrong" numberOfLines={2}>
                  {item.productName ?? item.product}
                </AppText>
              </View>
              {low ? <Badge label="Low" tone="warning" /> : null}
            </Row>

            <Row justify="space-between" style={{ marginTop: spacing.sm }}>
              <View>
                <AppText variant="caption" color={colors.muted}>
                  On hand
                </AppText>
                <AppText variant="bodyStrong">{item.onHand}</AppText>
              </View>
              <View>
                <AppText variant="caption" color={colors.muted}>
                  Reserved
                </AppText>
                <AppText variant="bodyStrong">{item.reserved}</AppText>
              </View>
              <View>
                {/* The server's figure — not onHand minus reserved computed here. */}
                <AppText variant="caption" color={colors.muted}>
                  Available
                </AppText>
                <AppText variant="bodyStrong">{item.available}</AppText>
              </View>
            </Row>
          </Card>
        );
      }}
    />
  );
}
