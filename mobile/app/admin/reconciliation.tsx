import React, { useState } from 'react';
import { View } from 'react-native';
import { AdminGate, AdminScroll, Mono, QueryError } from '../../src/components/admin-finance';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import { payoutLabel } from '../../src/features/admin/finance/display';
import { dateTime, messageOf } from '../../src/features/admin/finance/shared';
import {
  useReconcilePayout,
  useReconciliation,
  type AdminPayout,
  type BalanceTriple,
} from '../../src/features/admin/finance/useSettlement';
import { formatMoney } from '../../src/lib/money';
import { Alert, AppText, Button, Card, Divider, Loading, PageHeader, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  RECONCILIATION — `AdminReconciliation` in `pages/admin/AdminSettlements.jsx`
 * ==========================================================================
 *
 * Payouts whose outcome we are not sure about, and any disagreement between a
 * cached balance and the ledger behind it.
 *
 * THE ONE ACTION IS "ASK THE PROVIDER". There is no "mark as paid" here on
 * purpose, and no endpoint for one: an operator's belief about an unknown
 * transfer is not evidence, and the two ways of being wrong are paying twice
 * and never paying at all. Asking changes the payout only to what the provider
 * reports.
 */

const triple = (balance: BalanceTriple) =>
  `held ${formatMoney(balance.held)} · payable ${formatMoney(balance.payable)} · processing ${formatMoney(balance.processing)}`;

function ExceptionList({
  title,
  description,
  payouts,
  detail,
  busyId,
  onAsk,
}: {
  title: string;
  description: string;
  payouts: AdminPayout[];
  detail: (payout: AdminPayout) => string;
  busyId: string | null;
  onAsk: (payout: AdminPayout) => void;
}) {
  if (payouts.length === 0) return null;

  return (
    <Card style={{ gap: spacing.sm }}>
      <AppText variant="heading" accessibilityRole="header">
        {title}
      </AppText>
      <AppText variant="small" color={colors.muted}>
        {description}
      </AppText>

      {payouts.map((payout, index) => (
        <View key={payout.id} testID={`reconcile-${payout.id}`} style={{ gap: spacing.sm }}>
          {index > 0 ? <Divider /> : null}
          <Row justify="space-between" align="flex-start" gap={spacing.md}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(payout.amount)}
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                {detail(payout)}
              </AppText>
            </View>
          </Row>
          <Button
            title="Ask the provider"
            size="sm"
            loading={busyId === payout.id}
            // One question to the provider at a time.
            disabled={busyId !== null}
            onPress={() => onAsk(payout)}
            testID={`reconcile-ask-${payout.id}`}
          />
        </View>
      ))}
    </Card>
  );
}

function Reconciliation() {
  const query = useReconciliation();
  const reconcile = useReconcilePayout();
  const [outcome, setOutcome] = useState<{ payout: AdminPayout; changed: boolean } | null>(null);

  if (query.isPending) return <Loading label="Checking…" />;

  if (query.isError || !query.data) {
    return (
      <QueryError
        title="Could not load reconciliation"
        error={query.error}
        onRetry={() => void query.refetch()}
        testID="reconciliation-error"
      />
    );
  }

  const { unknown, stuck, balanceDrift, healthy } = query.data;
  const busyId = reconcile.isPending ? (reconcile.variables?.payoutId ?? null) : null;

  const ask = (payout: AdminPayout) => {
    setOutcome(null);
    reconcile.mutate({ payoutId: payout.id }, { onSuccess: setOutcome });
  };

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => void query.refetch()} testID="admin-reconciliation">
      <PageHeader
        title="Reconciliation"
        description="Payouts whose outcome we are not sure about, and any disagreement between a cached balance and the ledger behind it."
      />

      {healthy ? (
        <Alert tone="success" title="Everything reconciles" testID="reconciliation-healthy">
          No unknown payouts, nothing stuck, and every cached balance matches its ledger.
        </Alert>
      ) : null}

      {balanceDrift.length > 0 ? (
        <Alert tone="danger" title="A cached balance disagrees with the ledger" testID="reconciliation-drift">
          <AppText variant="small" color={colors.inkSoft}>
            This should never happen. The ledger is authoritative — these balances need recomputing.
          </AppText>
          {balanceDrift.map((row) => (
            <View key={row.sellerId} style={{ marginTop: spacing.sm }}>
              <Mono>{row.sellerId}</Mono>
              <AppText variant="caption" color={colors.inkSoft}>
                {`cached: ${triple(row.cached)}`}
              </AppText>
              <AppText variant="caption" color={colors.inkSoft}>
                {`ledger: ${triple(row.ledger)}`}
              </AppText>
            </View>
          ))}
        </Alert>
      ) : null}

      {reconcile.isError ? (
        <Alert tone="danger" testID="reconcile-failed">
          {messageOf(reconcile.error)}
        </Alert>
      ) : null}

      {/* What the PROVIDER said — the payout is whatever it reported, nothing more. */}
      {outcome ? (
        <Alert tone={outcome.changed ? 'success' : 'info'} testID="reconcile-outcome">
          {outcome.changed
            ? `Provider confirmed: ${outcome.payout.payoutNumber} is ${payoutLabel(outcome.payout.status)}.`
            : `No change to ${outcome.payout.payoutNumber}. It is still ${payoutLabel(outcome.payout.status)}.`}
        </Alert>
      ) : null}

      <ExceptionList
        title="Unknown outcome"
        description="The provider did not tell us whether the money moved. The payee's balance is still reserved for these."
        payouts={unknown}
        detail={(payout) =>
          `${payout.payoutNumber} · ${payout.provider ?? '—'}${
            payout.providerStatus ? ` · reported "${payout.providerStatus}"` : ''
          }`
        }
        busyId={busyId}
        onAsk={ask}
      />

      <ExceptionList
        title="Stuck in progress"
        description="Sent to the provider but never resolved — usually a process that died mid-call."
        payouts={stuck}
        detail={(payout) => `${payout.payoutNumber} · started ${dateTime(payout.processedAt)}`}
        busyId={busyId}
        onAsk={ask}
      />

      <AppText variant="caption" color={colors.muted}>
        Resolving an exception asks the payment provider what actually happened. There is no &quot;mark as
        paid&quot; here on purpose: an operator&apos;s belief about an unknown transfer is not evidence, and the
        two ways of being wrong are paying twice and never paying at all.
      </AppText>
    </AdminScroll>
  );
}

export default function AdminReconciliationScreen() {
  return (
    <AdminGate title="Reconciliation" permission={ADMIN_PERMISSIONS.RECONCILIATION_MANAGE}>
      <Reconciliation />
    </AdminGate>
  );
}
