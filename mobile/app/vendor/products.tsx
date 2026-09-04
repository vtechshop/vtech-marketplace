import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { useVendorProducts } from '../../src/features/vendor/useVendor';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { effectivePrice, formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * The seller's catalogue.
 *
 * Paginated and virtualised: a vendor with four thousand listings must not
 * pull four thousand rows to a handset (C19).
 *
 * The status badge shows the SERVER's lifecycle value. The app maps it to a
 * colour and nothing more — it does not decide what a status permits.
 */
function statusTone(status: string | null) {
  if (status === 'PUBLISHED') return 'success' as const;
  if (status === 'DRAFT') return 'neutral' as const;
  if (status === 'REJECTED' || status === 'SUSPENDED') return 'danger' as const;
  return 'warning' as const;
}

export default function VendorProducts() {
  const [term, setTerm] = useState('');
  const search = useDebouncedValue(term, 350);
  const query = useVendorProducts({ search: search.trim() || undefined });

  const products = query.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ padding: spacing.lg, paddingBottom: spacing.sm }}>
        <Input
          label="Search your products"
          value={term}
          onChangeText={setTerm}
          placeholder="Name or SKU"
          autoCorrect={false}
          testID="vendor-product-search"
        />
      </View>

      {query.isPending ? (
        <Loading label="Loading your products…" />
      ) : query.isError ? (
        <ErrorState
          message={(query.error as ApiError).message}
          onRetry={(query.error as ApiError).isRetryable ? () => void query.refetch() : undefined}
        />
      ) : (
        <FlatList
          data={products}
          keyExtractor={(product) => product.id}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
          initialNumToRender={10}
          windowSize={7}
          removeClippedSubviews
          onEndReachedThreshold={0.6}
          onEndReached={() => {
            if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
          }}
          ListEmptyComponent={
            <EmptyState
              title={search ? 'Nothing matches' : 'No products yet'}
              description={
                search
                  ? 'Try a shorter word, or search by SKU.'
                  : 'Listings are created in the web console, where images and specifications are easier to enter.'
              }
            />
          }
          ListFooterComponent={query.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
          renderItem={({ item }) => (
            <Card testID={`vendor-product-${item.id}`}>
              <Row justify="space-between" align="flex-start">
                <View style={{ flex: 1, paddingRight: spacing.md }}>
                  <AppText variant="bodyStrong" numberOfLines={2}>
                    {item.name}
                  </AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {item.sku}
                  </AppText>
                </View>
                <Badge
                  label={(item.status ?? 'UNKNOWN').replace(/_/g, ' ')}
                  tone={statusTone(item.status)}
                />
              </Row>

              <Row gap={spacing.sm} style={{ marginTop: spacing.sm, flexWrap: 'wrap' }}>
                {item.b2c ? (
                  <Badge label={`Retail ${formatMoney(effectivePrice(item.b2c))}`} />
                ) : null}
                {item.b2b ? (
                  <Badge label={`Wholesale ${formatMoney(item.b2b.wholesalePrice)}`} />
                ) : null}
                {(item.channels ?? []).map((channel) => (
                  <Badge key={channel} label={channel} tone="info" />
                ))}
              </Row>
            </Card>
          )}
        />
      )}
    </View>
  );
}
