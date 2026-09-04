import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useRfqs, useSubmitRfq, useWithdrawRfq } from '../../src/features/b2b/useB2B';
import {
  AppText,
  Badge,
  Button,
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
 * Requests for quote.
 *
 * A DRAFT can be submitted and a submitted one withdrawn — both are decided by
 * the server's RFQ state machine, and the buttons appear from the status the
 * server sent rather than from a rule reimplemented here. Composing a new RFQ
 * with line items and quantities happens in the web console, where the line
 * editor has room; this screen is for driving the ones that exist.
 */
function tone(status: string) {
  if (status === 'DRAFT') return 'neutral' as const;
  if (status === 'OPEN' || status === 'SUBMITTED') return 'info' as const;
  if (status === 'WON' || status === 'CLOSED') return 'success' as const;
  if (status === 'WITHDRAWN' || status === 'EXPIRED') return 'danger' as const;
  return 'warning' as const;
}

export default function B2BRfqs() {
  const router = useRouter();
  const rfqs = useRfqs();
  const submit = useSubmitRfq();
  const withdraw = useWithdrawRfq();

  const items = rfqs.data?.pages.flatMap((page) => page.items) ?? [];
  const busy = submit.isPending || withdraw.isPending;
  const actionError = (submit.error ?? withdraw.error) as ApiError | null;

  if (rfqs.isPending) return <Loading label="Loading your requests…" />;

  if (rfqs.isError) {
    const error = rfqs.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void rfqs.refetch() : undefined}
      />
    );
  }

  return (
    <FlatList
      data={items}
      keyExtractor={(rfq) => rfq.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={rfqs.isRefetching}
      onRefresh={() => void rfqs.refetch()}
      initialNumToRender={10}
      windowSize={7}
      removeClippedSubviews
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (rfqs.hasNextPage && !rfqs.isFetchingNextPage) void rfqs.fetchNextPage();
      }}
      ListHeaderComponent={
        actionError ? (
          <AppText
            variant="caption"
            color={colors.danger}
            style={{ marginBottom: spacing.sm }}
            accessibilityLiveRegion="polite"
          >
            {actionError.message}
          </AppText>
        ) : null
      }
      ListEmptyComponent={
        <EmptyState
          title="No requests yet"
          description="Ask suppliers to price what you need from the web console, then track their answers here."
        />
      }
      ListFooterComponent={rfqs.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item }) => (
        <Card
          onPress={() => router.push(`/b2b/rfq/${item.id}`)}
          accessibilityLabel={`RFQ ${item.rfqNumber}, ${item.status.toLowerCase()}`}
          testID={`rfq-${item.id}`}
        >
          <Row justify="space-between">
            <AppText variant="bodyStrong">{item.rfqNumber}</AppText>
            <Badge label={item.status.replace(/_/g, ' ')} tone={tone(item.status)} />
          </Row>

          <Row justify="space-between" style={{ marginTop: spacing.sm }}>
            <AppText variant="caption" color={colors.muted}>
              {item.lines?.length ?? 0} line{(item.lines?.length ?? 0) === 1 ? '' : 's'} ·{' '}
              {new Date(item.createdAt).toLocaleDateString()}
            </AppText>
          </Row>

          {item.status === 'DRAFT' ? (
            <View style={{ marginTop: spacing.md }}>
              <Button
                title="Send to suppliers"
                fullWidth={false}
                disabled={busy}
                loading={submit.isPending}
                onPress={() => submit.mutate(item.id)}
                testID={`submit-rfq-${item.id}`}
              />
            </View>
          ) : null}

          {item.status === 'OPEN' || item.status === 'SUBMITTED' ? (
            <View style={{ marginTop: spacing.md }}>
              <Button
                title="Withdraw"
                variant="secondary"
                fullWidth={false}
                disabled={busy}
                loading={withdraw.isPending}
                onPress={() => withdraw.mutate(item.id)}
                testID={`withdraw-rfq-${item.id}`}
              />
            </View>
          ) : null}
        </Card>
      )}
    />
  );
}
