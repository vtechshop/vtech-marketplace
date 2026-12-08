import React from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useAffiliateCommission } from '../../../src/features/affiliate/useAffiliate';
import {
  COMMISSION_EXPLANATIONS,
  commissionLabel,
  commissionTone,
  formatDateTime,
  formatRateBasisPoints,
} from '../../../src/features/affiliate/affiliateDisplay';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Loading,
  Row,
  SummaryRow,
  colors,
  spacing,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  ONE COMMISSION — `AffiliateCommissionDetail` in
 *  `pages/affiliate/AffiliateCommissions.jsx`
 * ==========================================================================
 *
 * One commission, with the arithmetic shown. Basis, rate and result are all on
 * screen, because "why is this the amount?" is the only question a commission
 * detail exists to answer.
 *
 * The arithmetic is SHOWN, not done: each line is a figure the server sent.
 *
 * Somebody else's commission is "not found", never "not allowed" — the server
 * does not confirm that an id it will not show exists.
 */
export default function AffiliateCommissionDetail() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const query = useAffiliateCommission(typeof id === 'string' ? id : undefined);

  if (query.isPending) return <Loading />;

  if (query.isError) {
    const error = query.error as ApiError;
    const missing = error.status === 404;
    return (
      <View style={{ flex: 1 }}>
        <ErrorState
          error={error}
          title={missing ? 'Commission not found' : 'Could not load this commission'}
          message={missing ? 'This commission does not exist, or it is not yours.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="commission-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to commissions"
            variant="secondary"
            onPress={() => router.replace('/affiliate/commissions')}
            testID="commission-back"
          />
        </View>
      </View>
    );
  }

  const { commission } = query.data;

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          tintColor={colors.primary}
        />
      }
    >
      <Stack.Screen options={{ title: commission.orderNumber ?? 'Commission' }} />

      <View style={{ gap: spacing.xs }}>
        <Row justify="space-between" align="flex-start">
          <AppText variant="display" accessibilityRole="header" style={{ flex: 1 }} testID="commission-order-number">
            {commission.orderNumber ?? '—'}
          </AppText>
          <Badge
            label={commissionLabel(commission.status)}
            tone={commissionTone(commission.status)}
            testID="commission-status"
          />
        </Row>
        <AppText variant="small" color={colors.muted}>
          {formatDateTime(commission.createdAt)} · {commission.channel}
        </AppText>
      </View>

      <Alert tone={commission.status === 'REVERSED' ? 'warning' : 'info'} testID="commission-explanation">
        {COMMISSION_EXPLANATIONS[commission.status] ?? 'No further information.'}
      </Alert>

      <Card testID="commission-calculation">
        <AppText variant="heading" accessibilityRole="header">
          How this was calculated
        </AppText>
        <Divider />
        <SummaryRow label="Goods value on the order" value={formatMoney(commission.basisAmount)} />
        <SummaryRow label="Your rate" value={formatRateBasisPoints(commission.rateBasisPoints)} />
        <Divider />
        <SummaryRow label="Commission" value={formatMoney(commission.amount)} />
        {commission.reversedAmount > 0 ? (
          <SummaryRow label="Reversed" value={`− ${formatMoney(commission.reversedAmount)}`} />
        ) : null}
        <Divider />
        <SummaryRow
          label="You earn"
          value={formatMoney(commission.netAmount)}
          strong
          testID="commission-net-amount"
        />
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.md }}>
          Commission is calculated on the goods value only — not tax, which the marketplace remits to
          the government, and not delivery, which pays the courier.
        </AppText>
      </Card>

      {commission.reversals.length > 0 ? (
        <Card testID="commission-reversals">
          <AppText variant="heading" accessibilityRole="header">
            Reversals
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Nothing is deleted; each one is recorded.
          </AppText>
          <Divider />
          <View style={{ gap: spacing.md }}>
            {commission.reversals.map((reversal) => (
              <Row key={reversal.id} justify="space-between" align="flex-start">
                <View style={{ flex: 1 }}>
                  <AppText variant="small">{reversal.reason}</AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {formatDateTime(reversal.at)}
                  </AppText>
                </View>
                <AppText variant="small" color={colors.danger} style={{ fontVariant: ['tabular-nums'] }}>
                  − {formatMoney(reversal.amount)}
                </AppText>
              </Row>
            ))}
          </View>
        </Card>
      ) : null}

      <Card testID="commission-history">
        <AppText variant="heading" accessibilityRole="header">
          History
        </AppText>
        <Divider />
        <View style={{ gap: spacing.md }}>
          {commission.timeline.map((event, index) => (
            // Append-only and never reordered, so the position is a stable key.
            <View key={`${event.status}-${index}`} style={{ gap: spacing.xs }}>
              <Row justify="space-between">
                <Badge label={commissionLabel(event.status)} tone={commissionTone(event.status)} />
                <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
                  {formatDateTime(event.at)}
                </AppText>
              </Row>
              {event.note ? (
                <AppText variant="small" color={colors.muted}>
                  {event.note}
                </AppText>
              ) : null}
            </View>
          ))}
        </View>
      </Card>
    </ScrollView>
  );
}
