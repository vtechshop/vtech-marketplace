import React from 'react';
import { FlatList, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useRfqPage } from '../../src/features/b2b/useB2B';
import { RfqRowCard } from '../../src/components/b2b/RfqRowCard';
import { AppText, Button, EmptyState, ErrorState, Loading, colors, spacing } from '../../src/ui';
import type { ApiError } from '../../src/api/client';

/**
 * Requests with quotations to compare — the phone's `/b2b?tab=compare`.
 *
 * Comparison itself is the per-request screen (`/b2b/rfq/compare/:id`); this
 * only finds the requests that have something to compare, from the buyer's most
 * recent fifty — and says so when there are more than fifty.
 */
export default function CompareList() {
  const router = useRouter();
  const rfqs = useRfqPage(50);

  if (rfqs.isPending) return <Loading label="Loading your requests…" />;

  if (rfqs.isError) {
    const error = rfqs.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load this"
        message={error.message}
        onRetry={error.isRetryable ? () => void rfqs.refetch() : undefined}
      />
    );
  }

  const comparable = rfqs.data.items.filter((rfq) => rfq.quotationCount > 0);
  const more = (rfqs.data.pagination?.totalPages ?? 1) > 1;

  return (
    <>
      <Stack.Screen options={{ title: 'Compare' }} />
      <FlatList
        data={comparable}
        keyExtractor={(rfq) => rfq.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        refreshing={rfqs.isRefetching}
        onRefresh={() => void rfqs.refetch()}
        ListHeaderComponent={
          <AppText variant="small" color={colors.muted}>
            Put the quotations for one request side by side — totals, lead times and payment terms — before
            you counter or accept.
          </AppText>
        }
        ListEmptyComponent={
          <EmptyState
            title="Nothing to compare yet"
            description="A request appears here once a supplier has sent a quotation for it."
          />
        }
        ListFooterComponent={
          more ? (
            <AppText variant="caption" color={colors.muted}>
              Showing requests from your 50 most recent. Older requests are under Requests.
            </AppText>
          ) : null
        }
        renderItem={({ item }) => (
          <RfqRowCard
            row={item}
            footer={
              <View style={{ marginTop: spacing.md }}>
                <Button
                  title={`Compare quotations for ${item.rfqNumber}`}
                  variant="secondary"
                  size="sm"
                  onPress={() => router.push(`/b2b/rfq/compare/${item.id}` as never)}
                  testID={`compare-${item.id}`}
                />
              </View>
            }
          />
        )}
      />
    </>
  );
}
