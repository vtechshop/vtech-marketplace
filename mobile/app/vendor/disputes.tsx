import React from 'react';
import { FlatList, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  DISPUTE_REASON_LABELS,
  DISPUTE_STATUS_TONES,
  useSellerDisputes,
} from '../../src/features/vendor/sellerDisputes';
import { shortDate } from '../../src/features/vendor/sellerFormat';
import {
  AppText,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  DISPUTES — `pages/b2b/Disputes.jsx` `VendorDisputeList`
 * ==========================================================================
 *
 * Complaints buyers have raised against this seller's orders. Each row says
 * what the complaint is about, where it stands and how many replies it has;
 * opening one is where the seller answers.
 */
export default function VendorDisputes() {
  const router = useRouter();
  const query = useSellerDisputes();
  const disputes = query.data?.pages.flatMap((page) => page.items) ?? [];
  const error = query.error as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: 'Disputes' }} />
      <FlatList
        data={query.isPending || error ? [] : disputes}
        keyExtractor={(dispute) => dispute.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
        }}
        refreshing={query.isRefetching && !query.isFetchingNextPage}
        onRefresh={() => void query.refetch()}
        ListHeaderComponent={
          <View style={{ marginBottom: spacing.xs }}>
            <PageHeader title="Disputes" description="Complaints raised by buyers against your orders." />
          </View>
        }
        ListEmptyComponent={
          query.isPending ? (
            <Loading label="Loading disputes…" />
          ) : error ? (
            <ErrorState
              title="Could not load disputes"
              message={error.message}
              onRetry={error.isRetryable ? () => void query.refetch() : undefined}
              testID="vendor-disputes-error"
            />
          ) : (
            <EmptyState title="No disputes" description="Nothing has been raised against your orders." />
          )
        }
        ListFooterComponent={query.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
        renderItem={({ item }) => (
          <Card
            onPress={() => router.push(`/vendor/dispute/${item.id}` as never)}
            accessibilityLabel={`Dispute ${item.disputeNumber}, ${item.status.toLowerCase().replace(/_/g, ' ')}`}
            testID={`vendor-dispute-${item.id}`}
            style={{ gap: spacing.sm }}
          >
            <AppText variant="bodyStrong">{item.disputeNumber}</AppText>
            <Row gap={spacing.xs} style={{ flexWrap: 'wrap' }}>
              <Badge label={item.status} tone={DISPUTE_STATUS_TONES[item.status] ?? 'neutral'} />
              <Badge label={DISPUTE_REASON_LABELS[item.reason] ?? item.reason} />
            </Row>
            <AppText variant="small" color={colors.muted} numberOfLines={2}>
              {item.description}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Raised {shortDate(item.openedAt)} · {item.responses.length}{' '}
              {item.responses.length === 1 ? 'response' : 'responses'}
            </AppText>
          </Card>
        )}
      />
    </>
  );
}
