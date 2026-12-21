import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import { useAuth } from '../../src/auth/AuthProvider';
import { SELLER_PERMISSIONS } from '../../src/features/vendor/sellerProfile';
import { useSellerReplacements } from '../../src/features/replacements/useReplacements';
import { ReplacementStatusBadge } from '../../src/components/replacements/ReplacementParts';
import {
  REPLACEMENT_COPY,
  REPLACEMENT_STATUS_FILTERS,
  istDate,
  replacementReasonLabel,
} from '../../src/features/replacements/replacementDisplay';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';
import {
  AccessDenied,
  AppText,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  REPLACEMENTS — the seller's desk, the list
 * ==========================================================================
 *
 * Retail customers' requests to replace a delivered line of this seller's,
 * newest first, filtered by status. Opening one is where it is moved on.
 *
 * Offered to an account holding `return:manage`, the permission the server's
 * `/vendor/replacements` routes require; the server checks it again, and that
 * the seller is approved, on every request.
 */
export default function VendorReplacementsScreen() {
  const { user } = useAuth();
  const allowed = Boolean(user?.permissions?.includes(SELLER_PERMISSIONS.RETURN_MANAGE));

  return (
    <>
      <Stack.Screen options={{ title: REPLACEMENT_COPY.menu }} />
      {allowed ? <Desk /> : <AccessDenied testID="vendor-replacements-denied" />}
    </>
  );
}

function Desk() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const query = useSellerReplacements(status);
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];
  const error = query.error as ApiError | null;

  return (
    <FlatList
      testID="vendor-replacements-list"
      data={rows}
      keyExtractor={(row) => row.id}
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
      onEndReachedThreshold={0.6}
      onEndReached={() => loadNextOnScroll(query)}
      refreshing={query.isRefetching && !query.isFetchingNextPage}
      onRefresh={() => void query.refetch()}
      ListHeaderComponent={
        <View style={{ gap: spacing.md, marginBottom: spacing.xs }}>
          <PagedListRefreshError query={query} testID="vendor-replacements" />
          <PageHeader
            title="Replacements"
            description="Customers' requests to replace an item they received from you, within 7 days of delivery."
          />
          <Select
            label="Filter by status"
            value={status}
            options={REPLACEMENT_STATUS_FILTERS}
            onChange={setStatus}
            testID="vendor-replacements-status"
          />
        </View>
      }
      ListEmptyComponent={
        query.isPending ? (
          <Loading label="Loading replacement requests…" />
        ) : error && !query.data ? (
          <ErrorState
            error={error}
            title="Could not load replacement requests"
            message={error.message}
            onRetry={error.isRetryable ? () => void query.refetch() : undefined}
            testID="vendor-replacements-error"
          />
        ) : (
          <EmptyState
            title="No replacement requests"
            description={status ? 'None with this status.' : 'Nothing has been asked of you yet.'}
          />
        )
      }
      ListFooterComponent={<PagedListFoot query={query} what="requests" testID="vendor-replacements" />}
      renderItem={({ item }) => (
        <Card
          onPress={() => router.push(`/vendor/replacement/${item.id}` as never)}
          accessibilityLabel={`Replacement request ${item.requestNumber}, ${item.product.name ?? 'item'}`}
          testID={`vendor-replacement-${item.id}`}
          style={{ gap: spacing.xs }}
        >
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <AppText variant="bodyStrong">{item.requestNumber}</AppText>
            <ReplacementStatusBadge status={item.status} testID={`vendor-replacement-${item.id}-status`} />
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
  );
}
