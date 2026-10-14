import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDisputes } from '../../src/features/b2b/useB2B';
import { REASON_LABELS, disputeTone, shortDate, statusLabel } from '../../src/features/b2b/display';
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
 * Disputes — the phone's `/b2b/disputes`: complaints this buyer has raised
 * about a wholesale order.
 *
 * A dispute FREEZES an order: while one is open the fulfilment path refuses
 * further transitions. Each row leads to the case, where it is answered,
 * followed and — while it is still live — withdrawn.
 */
export default function B2BDisputes() {
  const router = useRouter();
  const disputes = useDisputes();

  if (disputes.isPending) return <Loading label="Loading disputes…" />;

  if (disputes.isError) {
    const error = disputes.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load disputes"
        message={error.message}
        onRetry={error.isRetryable ? () => void disputes.refetch() : undefined}
      />
    );
  }

  const list = disputes.data.pages.flatMap((page) => page.items);

  return (
    <FlatList
      data={list}
      keyExtractor={(dispute) => dispute.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={disputes.isRefetching && !disputes.isFetchingNextPage}
      onRefresh={() => void disputes.refetch()}
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (disputes.hasNextPage && !disputes.isFetchingNextPage) void disputes.fetchNextPage();
      }}
      ListHeaderComponent={
        <AppText variant="small" color={colors.muted}>
          Complaints you have raised about a wholesale order.
        </AppText>
      }
      ListEmptyComponent={
        <EmptyState
          title="No disputes"
          description="You can raise one from a wholesale order once it has shipped."
        />
      }
      ListFooterComponent={disputes.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item }) => (
        <Card
          onPress={() => router.push(`/b2b/dispute/${item.id}` as never)}
          accessibilityLabel={`Open dispute ${item.disputeNumber}, ${statusLabel(item.status)}`}
          testID={`dispute-${item.id}`}
        >
          <AppText variant="bodyStrong">{item.disputeNumber}</AppText>
          <Row gap={spacing.xs} style={{ flexWrap: 'wrap', marginTop: spacing.xs }}>
            <Badge label={statusLabel(item.status)} tone={disputeTone(item.status)} />
            <Badge label={REASON_LABELS[item.reason] ?? statusLabel(item.reason)} />
          </Row>
          <View style={{ marginTop: spacing.sm }}>
            <AppText variant="small" color={colors.muted} numberOfLines={2}>
              {item.description}
            </AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
              Raised {shortDate(item.openedAt)} · {item.responses.length}{' '}
              {item.responses.length === 1 ? 'response' : 'responses'}
            </AppText>
          </View>
        </Card>
      )}
    />
  );
}
