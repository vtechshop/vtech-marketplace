import React from 'react';
import { FlatList } from 'react-native';
import { useAffiliatePayouts } from '../../src/features/affiliate/useAffiliate';
import { formatMoney } from '../../src/lib/money';
import {
  AppText, Badge, Card, EmptyState, ErrorState, Loading, Row, colors, spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * Payout history.
 *
 * Amounts, statuses and dates. NO BENEFICIARY DETAIL: the platform never
 * stores a full account number in any form, and the payout DTO exposes only a
 * last-4 (Phase K). An affiliate confirming where their money went does that
 * in the web console, beside the destination management flow.
 */
export default function AffiliatePayouts() {
  const payouts = useAffiliatePayouts();

  if (payouts.isPending) return <Loading label="Loading your payouts..." />;

  if (payouts.isError) {
    const error = payouts.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void payouts.refetch() : undefined}
      />
    );
  }

  const list = (payouts.data?.data ?? []) as Record<string, unknown>[];

  return (
    <FlatList
      data={list}
      keyExtractor={(payout) => String(payout.id)}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={payouts.isRefetching}
      onRefresh={() => void payouts.refetch()}
      ListEmptyComponent={
        <EmptyState
          title="No payouts yet"
          description="Approved commissions become payable after their hold period, and appear here once paid."
        />
      }
      renderItem={({ item }) => {
        const status = String(item.status ?? '');
        return (
          <Card testID={`payout-${item.id}`}>
            <Row justify="space-between">
              <AppText variant="bodyStrong">{String(item.payoutNumber ?? item.id)}</AppText>
              <Badge
                label={status.replace(/_/g, ' ')}
                tone={
                  status === 'PAID' ? 'success'
                  : status === 'FAILED' ? 'danger'
                  : 'warning'
                }
              />
            </Row>
            <Row justify="space-between" style={{ marginTop: spacing.xs }}>
              <AppText variant="caption" color={colors.muted}>
                {item.createdAt ? new Date(String(item.createdAt)).toLocaleDateString() : ''}
              </AppText>
              <AppText variant="bodyStrong">{formatMoney(Number(item.amount))}</AppText>
            </Row>
          </Card>
        );
      }}
    />
  );
}
