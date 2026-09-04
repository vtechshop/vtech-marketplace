import React from 'react';
import { FlatList, View } from 'react-native';
import { useCommissions } from '../../src/features/affiliate/useAffiliate';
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
 * Commission history.
 *
 * Each row carries an amount, a status and the order NUMBER — which is a
 * reference, not a link to somebody's purchase. There is no customer identity
 * and no order contents, because the server's DTO does not carry them.
 *
 * The status is the server's lifecycle value:
 *
 *   PENDING   the order's return window is still open
 *   APPROVED  the window closed and the sale stood
 *   PAYABLE   the hold lapsed; it can be included in a payout
 *   PAID      a payout succeeded
 *   REVERSED  the order was refunded, so the commission was clawed back
 *
 * The app renders the label. It never decides that a commission has become
 * payable — that decision releases money and has exactly one owner.
 */
function tone(status: string) {
  if (status === 'PAID') return 'success' as const;
  if (status === 'PAYABLE' || status === 'APPROVED') return 'info' as const;
  if (status === 'REVERSED' || status === 'CANCELLED') return 'danger' as const;
  return 'warning' as const;
}

export default function AffiliateCommissions() {
  const commissions = useCommissions();

  if (commissions.isPending) return <Loading label="Loading your commissions…" />;

  if (commissions.isError) {
    const error = commissions.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void commissions.refetch() : undefined}
      />
    );
  }

  const list = commissions.data?.data ?? [];

  return (
    <FlatList
      data={list}
      keyExtractor={(commission) => commission.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={commissions.isRefetching}
      onRefresh={() => void commissions.refetch()}
      ListEmptyComponent={
        <EmptyState
          title="No commissions yet"
          description="Once somebody buys through your link, the commission appears here after their return window closes."
        />
      }
      renderItem={({ item }) => (
        <Card testID={`commission-${item.id}`}>
          <Row justify="space-between" align="flex-start">
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              <AppText variant="bodyStrong">{formatMoney(item.amount)}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {/* A reference, not a link into somebody's order. */}
                {item.orderNumber ?? 'Order reference unavailable'}
              </AppText>
            </View>
            <Badge label={item.status.replace(/_/g, ' ')} tone={tone(item.status)} />
          </Row>

          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            Earned {new Date(item.createdAt).toLocaleDateString()}
            {item.approvedAt
              ? ` · approved ${new Date(item.approvedAt).toLocaleDateString()}`
              : ''}
          </AppText>
        </Card>
      )}
    />
  );
}
