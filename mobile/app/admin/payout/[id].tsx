import React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AdminGate, AdminScroll, Field, FieldGrid, Mono, QueryError } from '../../../src/components/admin-finance';
import { PayoutActions } from '../../../src/components/admin-finance/PayoutActions';
import { ADMIN_PERMISSIONS, useCan } from '../../../src/features/admin/finance/access';
import { payoutLabel, payoutTone, titleCase } from '../../../src/features/admin/finance/display';
import { dateTime } from '../../../src/features/admin/finance/shared';
import { useAdminPayout } from '../../../src/features/admin/finance/useSettlement';
import { formatMoney } from '../../../src/lib/money';
import { Alert, AppText, Badge, Card, Divider, Loading, Row, colors, spacing } from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE PAYOUT — `GET /admin/payouts/:payoutId`
 * ==========================================================================
 *
 * Everything the server holds about one payout: who it is for, where it is
 * going (the account is masked by the server, not here), what it is made of,
 * and what has happened to it. The website shows this in the list row; on a
 * phone the row is short, so the rest lives here.
 *
 * The same two actions as the list, from the same component, and nothing else:
 * there is no way to set an amount, a status or a destination on a payout.
 */

function Payout({ payoutId }: { payoutId: string }) {
  const canManage = useCan(ADMIN_PERMISSIONS.PAYOUT_MANAGE);
  const query = useAdminPayout(payoutId);

  if (query.isPending) return <Loading label="Loading payout…" />;

  if (query.isError || !query.data) {
    return (
      <QueryError
        title="Could not load this payout"
        error={query.error}
        onRetry={() => void query.refetch()}
        testID="payout-error"
      />
    );
  }

  const payout = query.data;
  const timeline = payout.timeline ?? [];
  const lines = payout.lines ?? [];

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => void query.refetch()} testID="admin-payout">
      <Card style={{ gap: spacing.sm }}>
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <AppText variant="title" style={{ fontVariant: ['tabular-nums'] }} testID="payout-amount">
            {formatMoney(payout.amount)}
          </AppText>
          <Badge label={payoutLabel(payout.status)} tone={payoutTone(payout.status)} testID="payout-status" />
          <Badge label={payout.payeeType === 'SELLER' ? 'Seller' : 'Affiliate'} />
          {payout.initiatedByAdmin ? <Badge label="manual" tone="brand" /> : null}
        </Row>
        <Mono>{payout.payoutNumber}</Mono>

        {payout.status === 'UNKNOWN' ? (
          <Alert tone="warning" title="Needs checking">
            The provider did not say whether the money moved. The payee&apos;s balance is still reserved for this payout.
          </Alert>
        ) : null}
        {payout.failureReason ? <Alert tone="danger">{payout.failureReason}</Alert> : null}

        {canManage ? <PayoutActions payout={payout} /> : null}
      </Card>

      <Card style={{ gap: spacing.md }}>
        <AppText variant="heading" accessibilityRole="header">
          Payee and destination
        </AppText>
        <View style={{ gap: 2 }}>
          <AppText variant="caption" color={colors.muted}>
            {payout.payeeType === 'SELLER' ? 'Seller id' : 'Affiliate id'}
          </AppText>
          <Mono testID="payout-payee-id">{(payout.payeeType === 'SELLER' ? payout.sellerId : payout.affiliateId) ?? '—'}</Mono>
        </View>
        <FieldGrid>
          <Field label="Account holder" value={payout.destination?.accountHolderName} />
          <Field label="Bank" value={payout.destination?.bankName} />
          <Field label="Account" value={payout.destination?.last4 ? `••••${payout.destination.last4}` : null} />
          <Field label="Provider" value={payout.provider} />
          <Field label="Provider status" value={payout.providerStatus} />
          <Field label="Attempts" value={payout.attempts} />
        </FieldGrid>
        {payout.providerReference ? (
          <View style={{ gap: 2 }}>
            <AppText variant="caption" color={colors.muted}>
              Provider reference
            </AppText>
            <Mono>{payout.providerReference}</Mono>
          </View>
        ) : null}
        <FieldGrid>
          <Field label="Requested" value={dateTime(payout.requestedAt)} />
          <Field label="Sent to provider" value={dateTime(payout.processedAt)} />
          <Field label="Completed" value={dateTime(payout.completedAt)} />
        </FieldGrid>
      </Card>

      <Card style={{ gap: spacing.sm }}>
        <AppText variant="heading" accessibilityRole="header">
          {`What it is made of (${payout.lineCount})`}
        </AppText>
        {lines.length === 0 ? (
          <AppText variant="small" color={colors.muted}>
            No items are recorded on this payout.
          </AppText>
        ) : null}
        {lines.map((line, index) => (
          <View key={`${line.refId ?? 'line'}-${index}`}>
            {index > 0 ? <Divider /> : null}
            <Row justify="space-between" align="flex-start" gap={spacing.md}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText variant="small">{titleCase(line.kind)}</AppText>
                {line.reference ? <Mono>{line.reference}</Mono> : null}
              </View>
              <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                {formatMoney(line.amount)}
              </AppText>
            </Row>
          </View>
        ))}
      </Card>

      <Card style={{ gap: spacing.sm }}>
        <AppText variant="heading" accessibilityRole="header">
          History
        </AppText>
        {timeline.length === 0 ? (
          <AppText variant="small" color={colors.muted}>
            Nothing has been recorded yet.
          </AppText>
        ) : null}
        {timeline.map((event, index) => (
          <View key={`${event.status}-${event.at}-${index}`} style={{ gap: 2 }}>
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <Badge label={payoutLabel(event.status)} tone={payoutTone(event.status)} />
              <AppText variant="caption" color={colors.muted}>
                {dateTime(event.at)}
              </AppText>
            </Row>
            {event.note ? (
              <AppText variant="caption" color={colors.muted}>
                {event.note}
              </AppText>
            ) : null}
          </View>
        ))}
      </Card>
    </AdminScroll>
  );
}

export default function AdminPayoutScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <AdminGate title="Payout" permission={ADMIN_PERMISSIONS.PAYOUT_READ_ANY}>
      <Payout payoutId={String(id ?? '')} />
    </AdminGate>
  );
}
