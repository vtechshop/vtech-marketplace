import React, { useState } from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { AdminGate, AdminScroll, Field, FieldGrid, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { ADMIN_PERMISSIONS, useCan } from '../../src/features/admin/finance/access';
import { messageOf } from '../../src/features/admin/finance/shared';
import {
  useRunSweep,
  useSellerBalances,
  useSettlementOverview,
} from '../../src/features/admin/finance/useSettlement';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Button,
  Card,
  Divider,
  EmptyState,
  Loading,
  PageHeader,
  Row,
  SectionHeader,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  THE PLATFORM'S MONEY — `AdminSettlementOverview` in
 *  `pages/admin/AdminSettlements.jsx`
 * ==========================================================================
 *
 * THERE IS NO CONTROL ON THIS SCREEN THAT SETS A BALANCE.
 *
 * Not a field, not a sheet, not an "adjust" button. An operator cannot type a
 * figure and have it be so, because no such endpoint exists — a balance is the
 * sum of immutable ledger entries and the only way to change one is to record
 * another entry. The absence is the feature.
 *
 * NOTHING IS COMPUTED HERE. Every figure arrives already aggregated by the
 * database.
 *
 * "Release due earnings" runs the same sweep the scheduler runs: it moves
 * earnings whose hold has ended from "on hold" to "payable". It pays nobody.
 */

function Figures({ title, children, footnote }: { title: string; children: React.ReactNode; footnote?: string }) {
  return (
    <Card style={{ gap: spacing.md }}>
      <AppText variant="heading" accessibilityRole="header">
        {title}
      </AppText>
      <FieldGrid>{children}</FieldGrid>
      {footnote ? (
        <AppText variant="caption" color={colors.muted}>
          {footnote}
        </AppText>
      ) : null}
    </Card>
  );
}

function Settlement() {
  const router = useRouter();
  const canManage = useCan(ADMIN_PERMISSIONS.PAYOUT_MANAGE);
  const canReconcile = useCan(ADMIN_PERMISSIONS.RECONCILIATION_MANAGE);

  const [page, setPage] = useState(1);
  const overview = useSettlementOverview();
  const balances = useSellerBalances({ page, limit: 20 });
  const sweep = useRunSweep();

  if (overview.isPending) return <Loading label="Loading settlement…" />;

  if (overview.isError || !overview.data) {
    return (
      <QueryError
        title="Could not load settlement"
        error={overview.error}
        onRetry={() => void overview.refetch()}
        testID="settlement-error"
      />
    );
  }

  const { settlement, payouts, exceptions, payoutsConfigured } = overview.data;
  const rows = balances.data?.items ?? [];

  return (
    <AdminScroll
      refreshing={overview.isRefetching || balances.isRefetching}
      onRefresh={() => {
        void overview.refetch();
        void balances.refetch();
      }}
      testID="admin-settlements"
    >
      <PageHeader
        title="Settlement"
        description="What sellers have earned, what the platform has taken, and what has been paid out."
      />

      {/*
        An operator should learn that payouts are unwired from a dashboard, not
        from the first seller who tries to request one.
      */}
      {!payoutsConfigured ? (
        <Alert tone="danger" title="No payout provider is configured" testID="settlement-unconfigured">
          Payouts cannot be sent until a real provider is set in the server environment. Sellers can still earn; nothing can leave the platform.
        </Alert>
      ) : null}

      {exceptions > 0 ? (
        <Alert tone="warning" title={`${exceptions} payout(s) need checking`} testID="settlement-exceptions">
          <AppText variant="small" color={colors.inkSoft}>
            A payout whose outcome is unknown still holds the seller&apos;s money. Resolve it on the
            reconciliation screen.
          </AppText>
          {canReconcile ? (
            <View style={{ marginTop: spacing.sm }}>
              <Button
                title="Open reconciliation"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => router.push('/admin/reconciliation' as never)}
                testID="settlement-open-reconciliation"
              />
            </View>
          ) : null}
        </Alert>
      ) : null}

      <Figures title="Seller money">
        <Field label="On hold" value={formatMoney(settlement.seller.held ?? 0)} testID="settlement-held" />
        <Field label="Payable" value={formatMoney(settlement.seller.payable ?? 0)} testID="settlement-payable" />
        <Field label="Paying out" value={formatMoney(settlement.seller.processing ?? 0)} />
        <Field label="Paid" value={formatMoney(settlement.seller.paid ?? 0)} />
      </Figures>
      <AppText variant="caption" color={colors.muted} style={{ marginTop: -spacing.sm }}>
        On hold is inside the replacement window or hold period. Payable is claimable now.
      </AppText>

      <Figures
        title="Platform revenue"
        footnote={`${settlement.sellersOwed} seller(s) are owed money${
          settlement.sellersInDebt > 0 ? `, ${settlement.sellersInDebt} carry a balance to recover` : ''
        }.`}
      >
        <Field label="Fees earned" value={formatMoney(settlement.platform.feesEarned ?? 0)} />
        <Field label="Gross settled" value={formatMoney(settlement.platform.grossSettled ?? 0)} />
        <Field label="Reversed" value={formatMoney(settlement.platform.reversed ?? 0)} tone="danger" />
      </Figures>
      <AppText variant="caption" color={colors.muted} style={{ marginTop: -spacing.sm }}>
        Fees earned is net of fees returned on refunds.
      </AppText>

      <Figures title="Seller payouts">
        <Field label="Paid" value={formatMoney(payouts.SELLER.paid ?? 0)} />
        <Field label="In progress" value={formatMoney(payouts.SELLER.processing ?? 0)} />
        <Field label="Failed" value={formatMoney(payouts.SELLER.failed ?? 0)} tone="danger" />
        <Field label="Unknown" value={formatMoney(payouts.SELLER.unknown ?? 0)} tone="danger" />
      </Figures>

      <Figures title="Affiliate payouts">
        <Field label="Paid" value={formatMoney(payouts.AFFILIATE.paid ?? 0)} />
        <Field label="In progress" value={formatMoney(payouts.AFFILIATE.processing ?? 0)} />
        <Field label="Failed" value={formatMoney(payouts.AFFILIATE.failed ?? 0)} tone="danger" />
        <Field label="Unknown" value={formatMoney(payouts.AFFILIATE.unknown ?? 0)} tone="danger" />
      </Figures>

      <Card style={{ gap: spacing.md }}>
        <SectionHeader title="Seller balances" description="Who is owed money, largest first." />

        {canManage ? (
          <Button
            title="Release due earnings"
            variant="secondary"
            size="sm"
            loading={sweep.isPending}
            onPress={() => sweep.mutate({})}
            testID="settlement-sweep"
          />
        ) : null}

        {sweep.isError ? (
          <Alert tone="danger" testID="settlement-sweep-error">
            {messageOf(sweep.error)}
          </Alert>
        ) : null}
        {sweep.isSuccess ? (
          <Alert tone="success" testID="settlement-sweep-done">
            Settlement sweep complete
          </Alert>
        ) : null}

        {balances.isPending ? <Loading /> : null}

        {!balances.isPending && balances.isError ? (
          <QueryError
            title="Could not load the balances"
            error={balances.error}
            onRetry={() => void balances.refetch()}
            testID="balances-error"
          />
        ) : null}

        {!balances.isPending && !balances.isError && rows.length === 0 ? (
          <EmptyState title="No balances yet" description="Sellers appear here once they earn." />
        ) : null}

        {!balances.isPending && !balances.isError
          ? rows.map((balance, index) => (
              <View key={balance.sellerId} testID={`balance-${balance.sellerId}`}>
                {index > 0 ? <Divider /> : null}
                <Row justify="space-between" align="flex-start" gap={spacing.md}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Mono>{balance.sellerId}</Mono>
                    <AppText variant="caption" color={colors.muted}>
                      held {formatMoney(balance.held)} · processing {formatMoney(balance.processing)} · paid{' '}
                      {formatMoney(balance.lifetime?.paid)}
                    </AppText>
                  </View>
                  <AppText
                    variant="bodyStrong"
                    color={balance.payable < 0 ? colors.danger : colors.ink}
                    style={{ fontVariant: ['tabular-nums'] }}
                  >
                    {formatMoney(balance.payable)}
                  </AppText>
                </Row>
              </View>
            ))
          : null}

        <Pager pagination={balances.data?.pagination} onPage={setPage} testID="balances-pager" />
      </Card>
    </AdminScroll>
  );
}

export default function AdminSettlementsScreen() {
  return (
    <AdminGate title="Settlement" permission={ADMIN_PERMISSIONS.SETTLEMENT_READ_ANY}>
      <Settlement />
    </AdminGate>
  );
}
