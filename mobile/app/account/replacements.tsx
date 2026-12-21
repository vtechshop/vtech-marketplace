import React from 'react';
import { FlatList, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import { useMyReplacements } from '../../src/features/replacements/useReplacements';
import { ReplacementStatusBadge } from '../../src/components/replacements/ReplacementParts';
import {
  REPLACEMENT_COPY,
  istDate,
  replacementReasonLabel,
} from '../../src/features/replacements/replacementDisplay';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';
import { AppText, Card, EmptyState, ErrorState, Loading, PageHeader, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  MY REPLACEMENT REQUESTS — `GET /customer/replacements`, newest first
 * ==========================================================================
 *
 * Every request this account has made, with where each stands. Opening one
 * shows its history and the order it is about.
 */
export default function MyReplacementsScreen() {
  const router = useRouter();
  const query = useMyReplacements();
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];
  const error = query.error as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: REPLACEMENT_COPY.profileRow }} />
      <FlatList
        testID="replacements-list"
        data={rows}
        keyExtractor={(row) => row.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        onEndReachedThreshold={0.6}
        onEndReached={() => loadNextOnScroll(query)}
        refreshing={query.isRefetching && !query.isFetchingNextPage}
        onRefresh={() => void query.refetch()}
        ListHeaderComponent={
          <>
            <PagedListRefreshError query={query} testID="replacements" />
            <View style={{ marginBottom: spacing.xs }}>
              <PageHeader
                title="My replacement requests"
                description="Requests to replace an item from a delivered order, and where each one stands."
              />
            </View>
          </>
        }
        ListEmptyComponent={
          query.isPending ? (
            <Loading label="Loading your requests…" />
          ) : error && !query.data ? (
            <ErrorState
              error={error}
              title="Could not load your requests"
              message={error.message}
              onRetry={error.isRetryable ? () => void query.refetch() : undefined}
              testID="replacements-error"
            />
          ) : (
            <EmptyState
              title="No replacement requests"
              description="You can ask for a replacement from a delivered order, within 7 days of delivery."
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={query} what="requests" testID="replacements" />}
        renderItem={({ item }) => (
          <Card
            onPress={() => router.push(`/account/replacement/${item.id}` as never)}
            accessibilityLabel={`Replacement request ${item.requestNumber}, ${item.product.name ?? 'item'}`}
            testID={`replacement-row-${item.id}`}
            style={{ gap: spacing.xs }}
          >
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <AppText variant="bodyStrong">{item.requestNumber}</AppText>
              <ReplacementStatusBadge status={item.status} testID={`replacement-row-${item.id}-status`} />
            </Row>
            <AppText variant="small" numberOfLines={2}>
              {item.product.name ?? 'Item'} · {item.quantity} · {replacementReasonLabel(item.reason)}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              Order {item.orderNumber} · sent {istDate(item.createdAt) ?? ''}
            </AppText>
          </Card>
        )}
      />
    </>
  );
}
