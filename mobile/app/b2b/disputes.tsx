import React from 'react';
import { FlatList, View } from 'react-native';
import { useDisputes } from '../../src/features/b2b/useB2B';
import {
  AppText, Badge, Card, EmptyState, ErrorState, Loading, Row, colors, spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * Dispute cases.
 *
 * A dispute FREEZES an order: while one is open the fulfilment path refuses
 * further transitions, which is why the status here is worth surfacing even
 * though the case itself is worked through the web console where evidence can
 * be uploaded. Evidence is private media (Phase N), so it is not rendered on a
 * handset for the same reason chat attachments are not.
 */
function tone(status: string) {
  if (status === 'RESOLVED' || status === 'CLOSED') return 'success' as const;
  if (status === 'REJECTED' || status === 'WITHDRAWN') return 'danger' as const;
  if (status === 'UNDER_REVIEW') return 'info' as const;
  return 'warning' as const;
}

export default function B2BDisputes() {
  const disputes = useDisputes();

  if (disputes.isPending) return <Loading label="Loading disputes..." />;

  if (disputes.isError) {
    const error = disputes.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void disputes.refetch() : undefined}
      />
    );
  }

  const list = (disputes.data?.data ?? []) as Record<string, unknown>[];

  return (
    <FlatList
      data={list}
      keyExtractor={(dispute) => String(dispute.id)}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={disputes.isRefetching}
      onRefresh={() => void disputes.refetch()}
      ListEmptyComponent={
        <EmptyState
          title="No disputes"
          description="If something goes wrong with an order, a case opened against it appears here."
        />
      }
      renderItem={({ item }) => {
        const status = String(item.status ?? '');
        return (
          <Card testID={`dispute-${item.id}`}>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="bodyStrong">{String(item.disputeNumber ?? item.id)}</AppText>
                <AppText variant="caption" color={colors.muted} numberOfLines={2}>
                  {String(item.reason ?? '').replace(/_/g, ' ')}
                </AppText>
              </View>
              <Badge label={status.replace(/_/g, ' ')} tone={tone(status)} />
            </Row>
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              Opened {item.createdAt ? new Date(String(item.createdAt)).toLocaleDateString() : ''}
            </AppText>
          </Card>
        );
      }}
    />
  );
}
