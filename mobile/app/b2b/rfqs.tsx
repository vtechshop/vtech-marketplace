import React, { useState } from 'react';
import { FlatList, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useRfqSummary, useRfqs, useSubmitRfq, useWithdrawRfq } from '../../src/features/b2b/useB2B';
import { B2B_PERMISSIONS, VIEW_OPTIONS, hasPermission, isView } from '../../src/features/b2b/display';
import { useAuth } from '../../src/auth/AuthProvider';
import { BecomeBusinessBuyer } from '../../src/components/b2b/BecomeBusinessBuyer';
import { useMyBuyerApplication } from '../../src/features/b2b/useBusinessBuyerApplication';
import { RfqRowCard } from '../../src/components/b2b/RfqRowCard';
import {
  Alert,
  AppText,
  Button,
  Chip,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import type { ApiError } from '../../src/api/client';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  RFQS & QUOTATIONS
 * ==========================================================================
 *
 * Every request, in one list — the phone's `/b2b?tab=rfqs`.
 *
 * A request and its quotation are one conversation, so they are one row, with
 * where it stands and whether it is waiting on the buyer. The chips filter by
 * that (`view`, the server's parameter), and the count on each chip is the
 * server's, over the same rows the chip shows.
 *
 * A DRAFT can be sent and an unanswered request withdrawn from its row; both
 * are guarded transitions on the server's RFQ state machine, and the buttons
 * follow what the server reported rather than a rule reimplemented here.
 */
export default function B2BRfqs() {
  const router = useRouter();
  const { user } = useAuth();
  const canTransact = hasPermission(user, B2B_PERMISSIONS.quoteRequest);
  /**
   * Phase 3. An account with a business buyer application — under review,
   * moved to verification, or withdrawn — keeps its own requests, read-only
   * (the website's Procurement does the same). The server answers those reads
   * and refuses anything new.
   */
  const mine = useMyBuyerApplication({
    enabled: !canTransact && hasPermission(user, B2B_PERMISSIONS.historyRead),
  });
  const canRead = canTransact || Boolean(mine.data?.application);

  // The wholesale home's counters arrive with their filter already chosen.
  const params = useLocalSearchParams<{ view?: string }>();
  const [view, setView] = useState(isView(params.view) ? (params.view as string) : 'all');

  const rfqs = useRfqs({ view }, canRead);
  const summary = useRfqSummary(canRead);
  const submit = useSubmitRfq();
  const withdraw = useWithdrawRfq();
  const [withdrawing, setWithdrawing] = useState<string | null>(null);

  /**
   * The procurement workspace is not browsing: every part of it reads an
   * endpoint behind `b2b:quote:request`. A browse-only account is told so, and
   * given the way to get it, rather than shown a refused request.
   */
  if (!canRead) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Alert tone="info" title="You need a business buyer account">
          You can browse the wholesale catalogue with this account, but requesting quotes and negotiating
          with suppliers are business buyer features.
        </Alert>
        <BecomeBusinessBuyer />
        <Button
          title="Browse the wholesale catalogue"
          variant="secondary"
          onPress={() => router.push('/b2b/products' as never)}
          testID="rfqs-browse-catalogue"
        />
      </ScrollView>
    );
  }

  const items = rfqs.data?.pages.flatMap((page) => page.items) ?? [];
  const busy = submit.isPending || withdraw.isPending;
  const actionError = submit.error ?? withdraw.error;
  const filtered = view !== 'all';

  const header = (
    <View style={{ gap: spacing.md }}>
      <AppText variant="small" color={colors.muted}>
        Every request for quotation and its negotiation, each showing whether it is waiting on you or on the
        supplier. An accepted quotation becomes a B2B order.
      </AppText>

      {!canTransact ? <BecomeBusinessBuyer /> : null}

      <Row gap={spacing.sm}>
        {canTransact ? (
          <View style={{ flex: 1 }}>
            <Button
              title="New request"
              size="sm"
              onPress={() => router.push('/b2b/rfq/new' as never)}
              testID="rfqs-new"
            />
          </View>
        ) : null}
        <View style={{ flex: 1 }}>
          <Button
            title="Compare"
            size="sm"
            variant="secondary"
            onPress={() => router.push('/b2b/compare' as never)}
            testID="rfqs-compare"
          />
        </View>
      </Row>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: spacing.sm, paddingVertical: 2 }}
        accessibilityLabel="Filter requests"
      >
        {VIEW_OPTIONS.map((option) => {
          const count = summary.data?.[option.value];
          return (
            <Chip
              key={option.value}
              label={count != null ? `${option.label} ${count}` : option.label}
              accessibilityLabel={count != null ? `${option.label}, ${count}` : option.label}
              selected={view === option.value}
              onPress={() => setView(option.value)}
              testID={`rfq-view-${option.value}`}
            />
          );
        })}
      </ScrollView>

      {actionError ? <Alert tone="danger">{actionError.message}</Alert> : null}
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'RFQs & quotations' }} />

      <FlatList
        testID="b2b-rfqs-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={items}
        keyExtractor={(rfq) => rfq.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        refreshing={rfqs.isRefetching && !rfqs.isFetchingNextPage}
        onRefresh={() => {
          void rfqs.refetch();
          void summary.refetch();
        }}
        initialNumToRender={8}
        windowSize={7}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(rfqs);
        }}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={rfqs} testID="b2b-rfqs" />
            {header}
          </>
        }
        ListEmptyComponent={
          rfqs.isPending ? (
            <Loading label="Loading requests…" />
          ) : rfqs.isError && !rfqs.data ? (
            <ErrorState
              error={rfqs.error as ApiError}
              title="Could not load your requests"
              message={(rfqs.error as ApiError).message}
              onRetry={(rfqs.error as ApiError).isRetryable ? () => void rfqs.refetch() : undefined}
            />
          ) : (
            <EmptyState
              title={filtered ? 'Nothing here' : 'No RFQs yet'}
              description={
                filtered
                  ? 'No requests match this filter right now.'
                  : 'Request a quote on a wholesale product and the supplier’s reply will appear here.'
              }
              actionLabel={filtered ? undefined : 'Find a product to quote'}
              onAction={filtered ? undefined : () => router.push('/b2b/products' as never)}
            />
          )
        }
        ListFooterComponent={<PagedListFoot query={rfqs} what="requests" testID="b2b-rfqs" />}
        renderItem={({ item }) => (
          <RfqRowCard
            row={item}
            footer={
              item.status === 'DRAFT' ? (
                <View style={{ marginTop: spacing.md }}>
                  <Button
                    title="Send to suppliers"
                    size="sm"
                    disabled={busy}
                    loading={submit.isPending && submit.variables === item.id}
                    onPress={() => submit.mutate(item.id)}
                    testID={`submit-rfq-${item.id}`}
                  />
                </View>
              ) : !item.isTerminal && item.quotationCount === 0 ? (
                /*
                  Still open, sent, and not yet answered. One that already has a
                  quotation is withdrawn from its own page, where the offer can
                  be seen first.
                */
                <View style={{ marginTop: spacing.md }}>
                  <Button
                    title="Withdraw"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    loading={withdraw.isPending && withdraw.variables?.rfqId === item.id}
                    onPress={() => setWithdrawing(item.id)}
                    testID={`withdraw-rfq-${item.id}`}
                  />
                </View>
              ) : null
            }
          />
        )}
      />

      <ConfirmDialog
        open={withdrawing !== null}
        title="Withdraw this request?"
        message="The supplier will no longer be able to quote. This cannot be undone."
        confirmLabel="Withdraw request"
        destructive
        loading={withdraw.isPending}
        onCancel={() => setWithdrawing(null)}
        onConfirm={() => {
          if (!withdrawing) return;
          withdraw.mutate({ rfqId: withdrawing }, { onSettled: () => setWithdrawing(null) });
        }}
        testID="withdraw-rfq-dialog"
      />
    </>
  );
}
