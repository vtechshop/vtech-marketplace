import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { Stack } from 'expo-router';
import { useSellerEarnings, useSellerPayoutList } from '../../src/features/vendor/sellerPayouts';
import { PayoutDestinationForm, PayoutGetPaidCard, PayoutRow } from '../../src/components/vendor/PayoutPanels';
import {
  Card,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  SectionHeader,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { PagedListFoot, PagedListRefreshError } from '../../src/components/PagedListStates';
import { loadNextOnScroll } from '../../src/lib/pagedList';

/**
 * ==========================================================================
 *  PAYOUTS — the website's `/vendor/payouts`
 * ==========================================================================
 *
 * On the website this address opens the earnings page, where the payout
 * destination, the request button and the ten most recent payouts sit beside
 * the balance. A phone has room for one thing at a time, so this is the payout
 * half on its own: where the money goes, asking for it, and EVERY payout —
 * paged by the server, where the earnings screen shows the first ten.
 *
 * The same rules, from the same component (`PayoutGetPaidCard`): the request
 * names no amount, carries one idempotency key per attempt, and whatever the
 * server refuses is shown in its own words.
 */
export default function VendorPayouts() {
  const [editingDestination, setEditingDestination] = useState(false);

  const earnings = useSellerEarnings();
  const payouts = useSellerPayoutList(20);

  if (earnings.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Payouts' }} />
        <Loading label="Loading your payouts…" />
      </>
    );
  }

  if (earnings.isError) {
    const error = earnings.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Payouts' }} />
        <ErrorState
          title="Could not load your earnings"
          message={error.message}
          onRetry={error.isRetryable ? () => void earnings.refetch() : undefined}
          testID="vendor-payouts-error"
        />
      </>
    );
  }

  if (editingDestination) {
    return (
      <PayoutDestinationForm
        destination={earnings.data.destination}
        onDone={() => setEditingDestination(false)}
      />
    );
  }

  const list = payouts.data?.pages.flatMap((page) => page.items) ?? [];
  const listError = payouts.error as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: 'Payouts' }} />
      <FlatList
        testID="vendor-payout-list-list"
        // What is loaded is shown. A later page, or a refresh, that failed takes
        // nothing away: the failure is said beside the rows, not instead of them.
        data={list}
        keyExtractor={(payout) => payout.id}
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          // Not while a page is loading, and not straight after one FAILED — the
          // end of the list is still on screen, and asking again by itself would
          // be a request loop. "Try again" at the foot asks again.
          loadNextOnScroll(payouts);
        }}
        refreshing={earnings.isRefetching}
        onRefresh={() => {
          void earnings.refetch();
          void payouts.refetch();
        }}
        ListHeaderComponent={
          <>
            {/* A refresh that failed: said here, with the rows still shown below. */}
            <PagedListRefreshError query={payouts} testID="vendor-payout-list" />
            {<View style={{ gap: spacing.lg, marginBottom: spacing.xs }}>
            <PageHeader title="Payouts" description="Where your money goes, and everything we have sent you." />
            <PayoutGetPaidCard earnings={earnings.data} onEditDestination={() => setEditingDestination(true)} />
            <SectionHeader title="Payout history" />
          </View>}
          </>
        }
        ListEmptyComponent={
          payouts.isPending ? (
            <Loading label="Loading payouts…" />
          ) : listError && !payouts.data ? (
            // A failed read is not an empty list.
            <ErrorState
              title="Could not load your payouts"
              message={listError.message}
              onRetry={listError.isRetryable ? () => void payouts.refetch() : undefined}
              testID="vendor-payout-list-error"
            />
          ) : (
            <EmptyState title="No payouts yet" description="Your payouts will be listed here." />
          )
        }
        ListFooterComponent={<PagedListFoot query={payouts} what="payouts" testID="vendor-payout-list" />}
        renderItem={({ item }) => (
          <Card>
            <PayoutRow payout={item} last />
          </Card>
        )}
      />
    </>
  );
}
