import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAffiliateCommissions } from '../../src/features/affiliate/useAffiliate';
import {
  COMMISSION_STATUS_FILTERS,
  commissionLabel,
  commissionTone,
  formatDate,
  formatRateBasisPoints,
} from '../../src/features/affiliate/affiliateDisplay';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  Select,
  SummaryRow,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { loadNextOnRequest, loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  THE COMMISSION LEDGER — `pages/affiliate/AffiliateCommissions.jsx`
 * ==========================================================================
 *
 * Every row shows what the commission is worth NOW and, where they differ, what
 * was reversed — because the number that matters to an affiliate is what they
 * will actually be paid, and a list that showed only the gross would make a
 * refund look like a disappearing act.
 *
 * There is no order link and no customer anywhere on this screen. The API
 * returns neither, deliberately: an affiliate is owed a figure and an
 * explanation of how it was reached, not the buyer's shopping.
 *
 * The filter is the server's (`status`), and so is the paging: the next page is
 * asked for as the end of the list is reached.
 */
export default function AffiliateCommissions() {
  const router = useRouter();
  const [status, setStatus] = useState('');
  const commissions = useAffiliateCommissions(status);

  const items = commissions.data?.pages.flatMap((page) => page.data) ?? [];
  const error = commissions.error as ApiError | null;

  const header = (
    <View style={{ gap: spacing.lg }}>
      <PageHeader title="Commissions" description="Every commission you have earned, and what happened to it." />
      <Select
        label="Filter by status"
        value={status}
        options={COMMISSION_STATUS_FILTERS}
        onChange={setStatus}
        testID="commission-status-filter"
      />
    </View>
  );

  return (
    <FlatList
      testID="commissions-list"
      data={items}
      keyExtractor={(commission) => commission.id}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }}
      refreshing={commissions.isRefetching && !commissions.isFetchingNextPage}
      onRefresh={() => void commissions.refetch()}
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        // Not while a page is loading, and not straight after one FAILED — the end
        // of the list is still on screen, and asking again by itself would be a
        // request loop. "Try again" below asks again.
        loadNextOnScroll(commissions);
      }}
      ListHeaderComponent={header}
      ListEmptyComponent={
        commissions.isPending ? (
          <Loading label="Loading commissions…" />
        ) : error ? (
          <ErrorState
            error={error}
            title="Could not load your commissions"
            message={error.message}
            onRetry={error.isRetryable ? () => void commissions.refetch() : undefined}
            testID="commissions-error"
          />
        ) : (
          <EmptyState
            title={status ? 'Nothing with that status' : 'Nothing earned yet'}
            description={
              status
                ? 'Try a different filter.'
                : 'A commission appears when an order from your referral link is paid for.'
            }
          />
        )
      }
      ListFooterComponent={
        commissions.isFetchingNextPage ? (
          <Loading label="Loading more…" />
        ) : commissions.isFetchNextPageError && error ? (
          // The pages already shown stay; only the next one failed.
          <View style={{ gap: spacing.sm }}>
            <AppText variant="small" color={colors.danger} style={{ textAlign: 'center' }}>
              {error.message}
            </AppText>
            {error.isRetryable ? (
              <Button
                title="Try again"
                variant="secondary"
                onPress={() => loadNextOnRequest(commissions)}
                testID="commissions-load-more-retry"
              />
            ) : null}
          </View>
        ) : null
      }
      renderItem={({ item }) => (
        <Card
          testID={`commission-${item.id}`}
          onPress={() => router.push(`/affiliate/commission/${item.id}` as never)}
          accessibilityLabel={`Commission on ${item.orderNumber ?? 'an order'}, ${formatMoney(
            item.netAmount,
          )}, ${commissionLabel(item.status)}. Opens the detail.`}
        >
          <Row justify="space-between" align="flex-start">
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              {/* A reference, not a link into somebody's order. */}
              <AppText variant="bodyStrong">{item.orderNumber ?? '—'}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {formatDate(item.createdAt)} · {item.channel}
              </AppText>
            </View>
            <Badge label={commissionLabel(item.status)} tone={commissionTone(item.status)} />
          </Row>

          <View style={{ marginTop: spacing.md }}>
            <SummaryRow label="Goods value" value={formatMoney(item.basisAmount)} />
            <SummaryRow label="Rate" value={formatRateBasisPoints(item.rateBasisPoints)} />
            {/* What it is worth NOW: less anything taken back on a refund. */}
            <SummaryRow label="You earn" value={formatMoney(item.netAmount)} strong />
          </View>
          {item.reversedAmount > 0 ? (
            <AppText variant="caption" color={colors.danger} style={{ textAlign: 'right' }}>
              −{formatMoney(item.reversedAmount)} reversed
            </AppText>
          ) : null}
        </Card>
      )}
    />
  );
}
