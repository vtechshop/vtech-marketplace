import React from 'react';
import { ScrollView, View } from 'react-native';
import { usePayouts, useSellerBalance, useSettlements } from '../../src/features/vendor/useVendor';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Card,
  Divider,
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
 *  SETTLEMENT  (Phase P C2)
 * ==========================================================================
 *
 * READ ONLY. A seller sees what they have earned, what is on hold, what is
 * payable and what has been paid — and nothing on this screen moves money.
 *
 * WHY NO "REQUEST PAYOUT" BUTTON HERE
 * -----------------------------------
 * A payout is the single most consequential action in the platform. It claims
 * ledger entries, contacts a provider and moves real money, and Phase K built
 * four separate mechanisms to stop it happening twice. Putting it behind a
 * thumb on a bus is not where that belongs — it stays in the web console, with
 * the destination confirmation flow beside it.
 *
 * NO BANK DETAIL APPEARS ANYWHERE. The platform never stores a full account
 * number in any form, and the payout DTO exposes only a last-4 (Phase K).
 */
export default function VendorSettlements() {
  const balance = useSellerBalance();
  const settlements = useSettlements();
  const payouts = usePayouts();

  if (balance.isPending) return <Loading label="Loading your balance…" />;

  if (balance.isError) {
    const error = balance.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void balance.refetch() : undefined}
      />
    );
  }

  const money = balance.data?.balance;
  const ledger = settlements.data?.data ?? [];
  const payoutList = (payouts.data?.data ?? []) as Record<string, unknown>[];

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
      refreshControl={undefined}
    >
      <Card>
        <AppText variant="heading">Your balance</AppText>
        <Divider />

        <Row justify="space-between">
          <AppText variant="body">Payable now</AppText>
          <AppText variant="title">{formatMoney(money?.payable)}</AppText>
        </Row>

        <Row justify="space-between" style={{ marginTop: spacing.sm }}>
          <AppText variant="caption" color={colors.muted}>
            On hold
          </AppText>
          <AppText variant="caption">{formatMoney(money?.held)}</AppText>
        </Row>
        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted}>
            Being paid out
          </AppText>
          <AppText variant="caption">{formatMoney(money?.processing)}</AppText>
        </Row>

        <Divider />

        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted}>
            Earned all time
          </AppText>
          <AppText variant="caption">{formatMoney(money?.lifetimeGross)}</AppText>
        </Row>
        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted}>
            Paid all time
          </AppText>
          <AppText variant="caption">{formatMoney(money?.lifetimePaid)}</AppText>
        </Row>

        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.md }}>
          Earnings are held until the return window closes. Request a payout from the web
          console.
        </AppText>
      </Card>

      <View style={{ gap: spacing.sm }}>
        <AppText variant="heading">Recent payouts</AppText>
        {payouts.isPending ? (
          <Loading label="Loading payouts…" />
        ) : payoutList.length === 0 ? (
          <EmptyState title="No payouts yet" description="Payouts appear here once requested." />
        ) : (
          payoutList.map((payout) => (
            <Card key={String(payout.id)}>
              <Row justify="space-between">
                <AppText variant="bodyStrong">{String(payout.payoutNumber ?? payout.id)}</AppText>
                <Badge
                  label={String(payout.status ?? '').replace(/_/g, ' ')}
                  tone={
                    payout.status === 'PAID'
                      ? 'success'
                      : payout.status === 'FAILED'
                        ? 'danger'
                        : 'warning'
                  }
                />
              </Row>
              <Row justify="space-between" style={{ marginTop: spacing.xs }}>
                <AppText variant="caption" color={colors.muted}>
                  {payout.createdAt
                    ? new Date(String(payout.createdAt)).toLocaleDateString()
                    : ''}
                </AppText>
                <AppText variant="bodyStrong">{formatMoney(Number(payout.amount))}</AppText>
              </Row>
            </Card>
          ))
        )}
      </View>

      <View style={{ gap: spacing.sm }}>
        <AppText variant="heading">Statement</AppText>
        {settlements.isPending ? (
          <Loading label="Loading your statement…" />
        ) : ledger.length === 0 ? (
          <EmptyState
            title="Nothing settled yet"
            description="Earnings appear once an order is delivered."
          />
        ) : (
          <AppText variant="caption" color={colors.muted}>
            {ledger.length} recent entries. The full statement is in the web console.
          </AppText>
        )}
      </View>
    </ScrollView>
  );
}
