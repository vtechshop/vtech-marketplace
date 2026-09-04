import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuotations } from '../../src/features/b2b/useB2B';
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
 * Supplier answers awaiting a decision.
 *
 * The status is the server's. Whether a quotation may still be accepted is
 * decided per-quotation on the detail screen, from `canAccept` — this list
 * does not infer it from the label, because a quotation can lapse between the
 * list being fetched and a row being tapped.
 */
function tone(status: string) {
  if (status === 'ACCEPTED') return 'success' as const;
  if (status === 'REJECTED' || status === 'EXPIRED' || status === 'WITHDRAWN') {
    return 'danger' as const;
  }
  if (status === 'COUNTERED' || status === 'REVISED') return 'warning' as const;
  return 'info' as const;
}

export default function B2BQuotations() {
  const router = useRouter();
  const quotations = useQuotations();

  if (quotations.isPending) return <Loading label="Loading quotations…" />;

  if (quotations.isError) {
    const error = quotations.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void quotations.refetch() : undefined}
      />
    );
  }

  const list = quotations.data?.data ?? [];

  return (
    <FlatList
      data={list}
      keyExtractor={(quotation) => quotation.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={quotations.isRefetching}
      onRefresh={() => void quotations.refetch()}
      initialNumToRender={10}
      windowSize={7}
      removeClippedSubviews
      ListEmptyComponent={
        <EmptyState
          title="No quotations yet"
          description="When a supplier prices one of your requests, their answer appears here."
        />
      }
      renderItem={({ item }) => (
        <Card
          onPress={() => router.push(`/b2b/quotation/${item.id}`)}
          accessibilityLabel={`Quotation ${item.quotationNumber}, ${item.status.toLowerCase()}`}
          testID={`quotation-${item.id}`}
        >
          <Row justify="space-between">
            <AppText variant="bodyStrong">{item.quotationNumber}</AppText>
            <Badge label={item.status.replace(/_/g, ' ')} tone={tone(item.status)} />
          </Row>

          <Row justify="space-between" style={{ marginTop: spacing.sm }}>
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              <AppText variant="caption" color={colors.muted}>
                Version {item.version} · {item.lines?.length ?? 0} line
                {(item.lines?.length ?? 0) === 1 ? '' : 's'}
              </AppText>
            </View>
            <AppText variant="bodyStrong">{formatMoney(item.totals?.grandTotal)}</AppText>
          </Row>
        </Card>
      )}
    />
  );
}
