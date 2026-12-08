import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuotations } from '../../src/features/b2b/useB2B';
import { quoteLabel, quoteTone, shortDate } from '../../src/features/b2b/display';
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
import type { ApiError } from '../../src/api/client';

/**
 * Every quotation a supplier has sent this buyer.
 *
 * The status is the server's, in the website's words. Whether a quotation may
 * still be accepted is decided on the request it belongs to — which is where a
 * row leads — not inferred here from the label: a quotation can lapse between
 * the list being fetched and a row being tapped.
 */
export default function B2BQuotations() {
  const router = useRouter();
  const quotations = useQuotations();

  if (quotations.isPending) return <Loading label="Loading quotations…" />;

  if (quotations.isError) {
    const error = quotations.error as ApiError;
    return (
      <ErrorState
        error={error}
        message={error.message}
        onRetry={error.isRetryable ? () => void quotations.refetch() : undefined}
      />
    );
  }

  const list = quotations.data.pages.flatMap((page) => page.items);

  return (
    <FlatList
      data={list}
      keyExtractor={(quotation) => quotation.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={quotations.isRefetching && !quotations.isFetchingNextPage}
      onRefresh={() => void quotations.refetch()}
      initialNumToRender={10}
      windowSize={7}
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (quotations.hasNextPage && !quotations.isFetchingNextPage) void quotations.fetchNextPage();
      }}
      ListEmptyComponent={
        <EmptyState
          title="No quotations yet"
          description="When a supplier prices one of your requests, their answer appears here."
        />
      }
      ListFooterComponent={quotations.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item }) => (
        <Card
          onPress={() => router.push(`/b2b/quotation/${item.id}`)}
          accessibilityLabel={`Quotation ${item.quotationNumber}, ${quoteLabel(item.status)}`}
          testID={`quotation-${item.id}`}
        >
          <Row justify="space-between">
            <AppText variant="bodyStrong" style={{ flex: 1 }}>
              {item.quotationNumber}
            </AppText>
            <Badge label={quoteLabel(item.status)} tone={quoteTone(item.status)} />
          </Row>

          <Row justify="space-between" style={{ marginTop: spacing.sm }}>
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              <AppText variant="caption" color={colors.muted}>
                v{item.versionCount}
                {item.isFinal ? ' · final' : ''}
                {item.validUntil ? ` · valid until ${shortDate(item.validUntil)}` : ''}
              </AppText>
            </View>
            <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
              {formatMoney(item.grandTotal)}
            </AppText>
          </Row>
        </Card>
      )}
    />
  );
}
