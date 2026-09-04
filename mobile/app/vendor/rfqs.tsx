import React from 'react';
import { FlatList } from 'react-native';
import { useRouter } from 'expo-router';
import { useVendorRfqs, useVendorQuotations } from '../../src/features/vendor/useVendor';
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
 * ==========================================================================
 *  SUPPLIER RFQ INBOX  (Phase P C2)
 * ==========================================================================
 *
 * Requests a buyer has sent to this supplier, and the quotations answering
 * them.
 *
 * QUOTING HAPPENS ON THE WEB, deliberately. A quotation is a priced, per-line,
 * legally meaningful document with terms and a validity window — entering one
 * on a phone invites mistakes that become orders at the wrong price. The
 * mobile console is for SEEING what needs a response and how negotiations
 * stand; the answer is composed where there is room to check it.
 *
 * That is a product decision, not a missing screen, and it is stated here so
 * nobody adds a cramped quotation form later without weighing it.
 */
export default function VendorRfqs() {
  const router = useRouter();
  const rfqs = useVendorRfqs();
  const quotations = useVendorQuotations();

  const items = rfqs.data?.pages.flatMap((page) => page.items) ?? [];

  if (rfqs.isPending) return <Loading label="Loading your RFQ inbox…" />;

  if (rfqs.isError) {
    const error = rfqs.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void rfqs.refetch() : undefined}
      />
    );
  }

  const openQuotations = quotations.data?.data?.length ?? 0;

  return (
    <FlatList
      data={items}
      keyExtractor={(rfq) => rfq.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      initialNumToRender={10}
      windowSize={7}
      removeClippedSubviews
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (rfqs.hasNextPage && !rfqs.isFetchingNextPage) void rfqs.fetchNextPage();
      }}
      refreshing={rfqs.isRefetching}
      onRefresh={() => void rfqs.refetch()}
      ListHeaderComponent={
        <Card style={{ marginBottom: spacing.md }}>
          <Row justify="space-between">
            <AppText variant="bodyStrong">Quotations you have issued</AppText>
            <Badge label={String(openQuotations)} tone={openQuotations > 0 ? 'info' : 'neutral'} />
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            Compose and revise quotations in the web console, where the line editor has room.
          </AppText>
        </Card>
      }
      ListEmptyComponent={
        <EmptyState
          title="No requests waiting"
          description="Buyers who ask you to quote will appear here."
        />
      }
      ListFooterComponent={rfqs.isFetchingNextPage ? <Loading label="Loading more…" /> : null}
      renderItem={({ item }) => (
        <Card
          onPress={() => router.push(`/vendor/rfq/${item.id}`)}
          accessibilityLabel={`RFQ ${item.rfqNumber}, ${item.status.toLowerCase()}`}
          testID={`vendor-rfq-${item.id}`}
        >
          <Row justify="space-between">
            <AppText variant="bodyStrong">{item.rfqNumber}</AppText>
            <Badge
              label={item.status.replace(/_/g, ' ')}
              tone={item.status === 'OPEN' || item.status === 'SUBMITTED' ? 'warning' : 'neutral'}
            />
          </Row>
          <Row justify="space-between" style={{ marginTop: spacing.sm }}>
            <AppText variant="caption" color={colors.muted}>
              {item.lines?.length ?? 0} line{(item.lines?.length ?? 0) === 1 ? '' : 's'}
            </AppText>
            <AppText variant="caption" color={colors.muted}>
              {new Date(item.createdAt).toLocaleDateString()}
            </AppText>
          </Row>
        </Card>
      )}
    />
  );
}
