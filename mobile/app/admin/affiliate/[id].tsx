import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AdminGate, AdminScroll, Field, FieldGrid, Mono, QueryError } from '../../../src/components/admin-finance';
import { ADMIN_PERMISSIONS } from '../../../src/features/admin/finance/access';
import {
  affiliateLabel,
  affiliateTone,
  commissionLabel,
  commissionTone,
  formatRateBasisPoints,
} from '../../../src/features/admin/finance/display';
import { dateOnly, fieldErrorsOf, messageOf } from '../../../src/features/admin/finance/shared';
import {
  useAdminAffiliate,
  useAdminAffiliateCommissions,
  useConfigureAffiliate,
  useReviewAffiliate,
  type AdminAffiliate,
  type AffiliateConfigurationPatch,
  type AffiliateDecision,
} from '../../../src/features/admin/finance/useAffiliates';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  Input,
  Loading,
  Row,
  Select,
  colors,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE AFFILIATE — the review panel of `pages/admin/AdminAffiliateReview.jsx`
 * ==========================================================================
 *
 * THE SERVER OWNS THE TRANSITIONS, NOT THIS SCREEN
 * ------------------------------------------------
 * All four decisions are offered for every account rather than being filtered
 * by the current status. The affiliate state machine lives in
 * `affiliate.service.js` and it asserts each transition; a second copy of that
 * table here would give the platform two answers to "may this account be
 * activated?", and the copy in the app is the one that would drift. An invalid
 * decision comes back as a refusal, and the refusal is shown verbatim.
 *
 * MONEY IS RENDERED, NEVER COMPUTED
 * ---------------------------------
 * Every figure arrives as integer paise and goes through `formatMoney`
 * unchanged. Commission rates are integer basis points and are sent back as
 * integers; `formatRateBasisPoints` is display only.
 *
 * Reading needs `affiliate:read:any`. Deciding needs `affiliate:manage`,
 * configuring needs `commission:manage` as well, and so does the commission
 * list — the server checks each, and a narrower console account is told so by
 * the server rather than by a guess made here.
 */

/** One affiliate's commissions, for checking a balance or a complaint. */
function CommissionsCard({ affiliateId }: { affiliateId: string }) {
  const commissions = useAdminAffiliateCommissions(affiliateId);
  const items = commissions.data?.items ?? [];

  return (
    <Card style={{ gap: spacing.sm }} testID="affiliate-commissions">
      <AppText variant="heading" accessibilityRole="header">
        Recent commissions
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Ten most recent, newest first.
      </AppText>

      {commissions.isPending ? <Loading label="Loading commissions…" /> : null}

      {!commissions.isPending && commissions.isError ? (
        <Alert tone="danger" testID="affiliate-commissions-error">
          {messageOf(commissions.error)}
        </Alert>
      ) : null}

      {!commissions.isPending && !commissions.isError && items.length === 0 ? (
        <AppText variant="small" color={colors.muted}>
          No commissions on this account yet.
        </AppText>
      ) : null}

      {!commissions.isPending && !commissions.isError
        ? items.map((commission, index) => (
            <View key={commission.id} testID={`commission-${commission.id}`}>
              {index > 0 ? <Divider /> : null}
              <Row justify="space-between" gap={spacing.md}>
                <Row gap={spacing.sm} style={{ flex: 1, flexWrap: 'wrap' }}>
                  <AppText variant="small">{commission.orderNumber}</AppText>
                  <Badge label={commissionLabel(commission.status)} tone={commissionTone(commission.status)} />
                </Row>
                <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatMoney(commission.netAmount)}
                </AppText>
              </Row>
            </View>
          ))
        : null}
    </Card>
  );
}

/** The channel choice as the one string the picker holds. */
function channelsValue(channels: string[] | null | undefined): string {
  const set = new Set(channels ?? []);
  if (set.has('B2C') && set.has('B2B')) return 'B2C,B2B';
  if (set.has('B2B')) return 'B2B';
  if (set.has('B2C')) return 'B2C';
  return '';
}

const isWholeNumber = (value: string) => /^\d+$/.test(value.trim());

/**
 * Commission rate, channels and attribution window.
 *
 * Rates are INTEGER BASIS POINTS on the wire (500 = 5%), which is what the
 * server validates, so the fields collect basis points directly rather than a
 * percentage this screen would have to convert. A conversion here would be the
 * only multiplication in the affiliate console, and rounding it is how a rate
 * quietly stops matching what was agreed.
 */
function ConfigurationCard({ affiliate }: { affiliate: AdminAffiliate }) {
  const configure = useConfigureAffiliate();

  const [retail, setRetail] = useState(String(affiliate.commissionRateBasisPoints ?? ''));
  const [wholesale, setWholesale] = useState(String(affiliate.b2bCommissionRateBasisPoints ?? ''));
  const [windowDays, setWindowDays] = useState(String(affiliate.attributionWindowDays ?? ''));
  const [channels, setChannels] = useState(channelsValue(affiliate.eligibleChannels));
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});

  const serverErrors = fieldErrorsOf(configure.error);
  const errorFor = (name: string) => localErrors[name] ?? serverErrors[name];
  const hasFieldError = Object.keys(serverErrors).length > 0;

  const submit = () => {
    // Only fields that were actually given are sent: the server refuses an
    // empty patch, and sending a blank as zero would silently set the rate to
    // nothing.
    const patch: AffiliateConfigurationPatch = {};
    const problems: Record<string, string> = {};
    const whole = 'Enter a whole number.';

    if (retail.trim() !== '') {
      if (isWholeNumber(retail)) patch.commissionRateBasisPoints = Number(retail.trim());
      else problems.commissionRateBasisPoints = whole;
    }
    if (wholesale.trim() !== '') {
      if (isWholeNumber(wholesale)) patch.b2bCommissionRateBasisPoints = Number(wholesale.trim());
      else problems.b2bCommissionRateBasisPoints = whole;
    }
    if (windowDays.trim() !== '') {
      if (isWholeNumber(windowDays)) patch.attributionWindowDays = Number(windowDays.trim());
      else problems.attributionWindowDays = whole;
    }
    if (channels) patch.eligibleChannels = channels.split(',').filter(Boolean);

    setLocalErrors(problems);
    if (Object.keys(problems).length > 0 || Object.keys(patch).length === 0) return;

    configure.mutate({ affiliateId: affiliate.id, patch });
  };

  return (
    <Card style={{ gap: spacing.sm }} testID="affiliate-configuration">
      <AppText variant="heading" accessibilityRole="header">
        Configuration
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Rates are integer basis points — 500 is 5%.
      </AppText>

      {configure.isError && !hasFieldError ? (
        <Alert tone="danger" testID="affiliate-configuration-error">
          {messageOf(configure.error)}
        </Alert>
      ) : null}
      {configure.isSuccess ? (
        <Alert tone="success" testID="affiliate-configuration-saved">
          Affiliate configuration updated
        </Alert>
      ) : null}

      <View>
        <Input
          label="Retail rate (basis points)"
          keyboardType="number-pad"
          value={retail}
          onChangeText={setRetail}
          error={errorFor('commissionRateBasisPoints')}
          hint={formatRateBasisPoints(isWholeNumber(retail) ? Number(retail.trim()) : null)}
          testID="affiliate-retail-rate"
        />
        <Input
          label="Wholesale rate (basis points)"
          keyboardType="number-pad"
          value={wholesale}
          onChangeText={setWholesale}
          error={errorFor('b2bCommissionRateBasisPoints')}
          hint={formatRateBasisPoints(isWholeNumber(wholesale) ? Number(wholesale.trim()) : null)}
          testID="affiliate-wholesale-rate"
        />
        <Input
          label="Attribution window (days)"
          keyboardType="number-pad"
          value={windowDays}
          onChangeText={setWindowDays}
          error={errorFor('attributionWindowDays')}
          testID="affiliate-window-days"
        />
        <Select
          label="Eligible channels"
          value={channels}
          options={[
            { value: 'B2C', label: 'Retail only' },
            { value: 'B2B', label: 'Wholesale only' },
            { value: 'B2C,B2B', label: 'Both' },
          ]}
          onChange={setChannels}
          testID="affiliate-channels"
        />
        {errorFor('eligibleChannels') ? (
          <AppText variant="caption" color={colors.danger}>
            {errorFor('eligibleChannels')}
          </AppText>
        ) : null}
      </View>

      <Button
        title="Save configuration"
        variant="secondary"
        loading={configure.isPending}
        onPress={submit}
        testID="affiliate-configuration-save"
      />
    </Card>
  );
}

const DECISION_CONFIRM: Record<
  Exclude<AffiliateDecision, 'ACTIVATE'>,
  { title: string; message: string; confirmLabel: string }
> = {
  REJECT: {
    title: 'Reject this application?',
    message: 'The account will be marked not approved. The decision is recorded in the audit trail.',
    confirmLabel: 'Reject',
  },
  SUSPEND: {
    title: 'Suspend this affiliate?',
    message: 'A suspended affiliate cannot be paid. The decision is recorded in the audit trail.',
    confirmLabel: 'Suspend',
  },
  CLOSE: {
    title: 'Close this account?',
    message: 'The affiliate account will be closed. The decision is recorded in the audit trail.',
    confirmLabel: 'Close account',
  },
};

function Affiliate({ affiliateId }: { affiliateId: string }) {
  const query = useAdminAffiliate(affiliateId);
  const review = useReviewAffiliate();

  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState<Exclude<AffiliateDecision, 'ACTIVATE'> | null>(null);

  if (query.isPending) return <Loading label="Loading affiliate…" />;

  // A failed lookup is not a pending one: reading the affiliate without this
  // guard would break on any 403 or network failure.
  if (query.isError || !query.data) {
    return (
      <QueryError
        title="Could not load this affiliate"
        error={query.error ?? new Error('The server did not return an affiliate record.')}
        onRetry={() => void query.refetch()}
        testID="affiliate-error"
      />
    );
  }

  const affiliate = query.data;
  const stats = affiliate.stats ?? {};
  const reasonError = fieldErrorsOf(review.error).reason;

  const decide = (decision: AffiliateDecision) =>
    review.mutate(
      { affiliateId, decision, reason: reason.trim() || undefined },
      {
        onSuccess: () => setReason(''),
        onSettled: () => setConfirming(null),
      },
    );

  return (
    <>
      <AdminScroll refreshing={query.isRefetching} onRefresh={() => void query.refetch()} testID="admin-affiliate">
        <Card style={{ gap: spacing.md }}>
          <View style={{ gap: spacing.xs }}>
            <AppText variant="title" accessibilityRole="header">
              {affiliate.displayName || 'Unnamed affiliate'}
            </AppText>
            <Mono>{affiliate.referralCode}</Mono>
            <Row>
              <Badge
                label={affiliateLabel(affiliate.status)}
                tone={affiliateTone(affiliate.status)}
                testID="affiliate-status"
              />
            </Row>
          </View>

          <FieldGrid>
            <Field label="Website" value={affiliate.website} />
            <Field label="How they promote" value={affiliate.promotionMethod} />
            <Field label="Retail rate" value={formatRateBasisPoints(affiliate.commissionRateBasisPoints)} />
            <Field label="Wholesale rate" value={formatRateBasisPoints(affiliate.b2bCommissionRateBasisPoints)} />
            <Field label="Channels" value={(affiliate.eligibleChannels ?? []).join(', ')} />
            <Field
              label="Attribution window"
              value={affiliate.attributionWindowDays ? `${affiliate.attributionWindowDays} days` : null}
            />
            <Field label="Clicks" value={affiliate.clickCount ?? 0} />
            <Field label="Applied" value={affiliate.createdAt ? dateOnly(affiliate.createdAt) : null} />
          </FieldGrid>

          {affiliate.suspensionReason ? <Alert tone="warning">{affiliate.suspensionReason}</Alert> : null}
        </Card>

        <Card style={{ gap: spacing.sm }} testID="affiliate-earnings">
          <AppText variant="heading" accessibilityRole="header">
            Earnings
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Recomputed from the commission rows on every read.
          </AppText>
          <FieldGrid>
            <Field label="Referrals" value={stats.referrals ?? 0} />
            <Field label="Conversions" value={stats.conversions ?? 0} />
            <Field label="Lifetime earned" value={formatMoney(stats.lifetimeEarned ?? 0)} />
            <Field label="Pending" value={formatMoney(stats.pendingAmount ?? 0)} />
            <Field label="Approved" value={formatMoney(stats.approvedAmount ?? 0)} />
            <Field label="Payable" value={formatMoney(stats.payableAmount ?? 0)} />
            <Field label="Paid" value={formatMoney(stats.paidAmount ?? 0)} />
            <Field label="Reversed" value={formatMoney(stats.reversedAmount ?? 0)} />
          </FieldGrid>
        </Card>

        <CommissionsCard affiliateId={affiliateId} />

        <ConfigurationCard key={affiliate.id} affiliate={affiliate} />

        <Card style={{ gap: spacing.sm }} testID="affiliate-decision">
          <AppText variant="heading" accessibilityRole="header">
            Decision
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Every decision is audited. The server asserts the transition.
          </AppText>

          {review.isError && !reasonError ? (
            <Alert tone="danger" testID="affiliate-decision-error">
              {messageOf(review.error)}
            </Alert>
          ) : null}
          {review.isSuccess ? (
            <Alert tone="success" testID="affiliate-decision-done">
              {`The account is now: ${affiliateLabel(review.data.affiliate.status)}.`}
            </Alert>
          ) : null}

          <Input
            label="Reason"
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            error={reasonError}
            hint="Recorded on the account and in the audit trail. Required to reject: the applicant is emailed it."
            testID="affiliate-reason"
          />
          <AppText variant="caption" color={colors.muted}>
            Activate grants the affiliate role. Suspend keeps their earnings and payout history visible to them, read-only. Reject and Close remove the role. No record is ever deleted.
          </AppText>

          <Button
            title="Activate"
            loading={review.isPending && review.variables?.decision === 'ACTIVATE'}
            disabled={review.isPending}
            onPress={() => decide('ACTIVATE')}
            testID="affiliate-activate"
          />
          <Button
            title="Reject"
            variant="danger"
            // The applicant is told why; the server refuses a rejection without one.
            disabled={review.isPending || !reason.trim()}
            onPress={() => setConfirming('REJECT')}
            testID="affiliate-reject"
          />
          <Row gap={spacing.sm}>
            <View style={{ flex: 1 }}>
              <Button
                title="Suspend"
                variant="secondary"
                disabled={review.isPending}
                onPress={() => setConfirming('SUSPEND')}
                testID="affiliate-suspend"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Button
                title="Close account"
                variant="secondary"
                disabled={review.isPending}
                onPress={() => setConfirming('CLOSE')}
                testID="affiliate-close"
              />
            </View>
          </Row>
        </Card>
      </AdminScroll>

      <ConfirmDialog
        open={confirming !== null}
        title={confirming ? DECISION_CONFIRM[confirming].title : ''}
        message={confirming ? DECISION_CONFIRM[confirming].message : undefined}
        confirmLabel={confirming ? DECISION_CONFIRM[confirming].confirmLabel : 'Confirm'}
        destructive
        loading={review.isPending}
        onCancel={() => setConfirming(null)}
        onConfirm={() => confirming && decide(confirming)}
        testID="affiliate-decision-confirm"
      />
    </>
  );
}

export default function AdminAffiliateScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <AdminGate title="Affiliate" permission={ADMIN_PERMISSIONS.AFFILIATE_READ_ANY}>
      <Affiliate affiliateId={String(id ?? '')} />
    </AdminGate>
  );
}
