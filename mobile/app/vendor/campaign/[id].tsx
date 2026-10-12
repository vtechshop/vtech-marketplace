import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ApiError } from '../../../src/api/client';
import { Fact, Facts, SpendBar } from '../../../src/components/ads/parts';
import { fieldError, fromMinor, toMinor } from '../../../src/features/ads/amount';
import {
  CAMPAIGN_EXPLANATIONS,
  campaignLabel,
  campaignTone,
  dateLabel,
  dateTimeLabel,
  endReasonLabel,
  formatBasisPoints,
  spendPercent,
} from '../../../src/features/ads/campaignDisplay';
import {
  useCampaignReport,
  useEndCampaign,
  usePauseCampaign,
  useReopenCampaign,
  useResumeCampaign,
  useSubmitCampaign,
  useUpdateCampaign,
  useVendorCampaign,
  type Campaign,
} from '../../../src/features/ads/useAds';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  SummaryRow,
  colors,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE CAMPAIGN — `pages/vendor/VendorCampaignDetail.jsx`
 * ==========================================================================
 *
 * Its state, its money, and what the seller can do next.
 *
 * WHICH ACTIONS APPEAR IS DERIVED FROM THE SERVER'S STATUS, not from a local
 * guess about what is legal. The screen maps the status the API returned onto
 * one obvious next step; every action then re-validates against the state
 * machine, so a stale screen cannot drive an invalid transition — it gets a
 * refusal with a message that says why, and that message is shown as given.
 *
 * THE EXHAUSTED AND EXPIRED CASES ARE CALLED OUT. A campaign that ended because
 * its budget ran out and one that ended because its date passed both read as
 * "Ended". A seller wondering why their ads stopped is told which, here.
 *
 * Every figure — spent, remaining, shown, clicked, click rate — is the
 * server's. Nothing is added up on the phone.
 */

/** Budget and bid can be changed while the campaign is still a draft. */
function DraftEditor({ campaign }: { campaign: Campaign }) {
  const update = useUpdateCampaign();
  const [budget, setBudget] = useState(fromMinor(campaign.budget));
  const [bidAmount, setBidAmount] = useState(fromMinor(campaign.bidAmount));
  const [problems, setProblems] = useState<{ budget?: string; bidAmount?: string }>({});
  const [saved, setSaved] = useState(false);

  const error = update.error as ApiError | null;

  const save = () => {
    setSaved(false);
    const parsedBudget = toMinor(budget);
    const parsedBid = toMinor(bidAmount);

    const found = {
      budget: parsedBudget === null ? 'Enter an amount in rupees, e.g. 1000.00' : undefined,
      bidAmount: parsedBid === null ? 'Enter an amount in rupees, e.g. 10.00' : undefined,
    };
    setProblems(found);
    if (parsedBudget === null || parsedBid === null) return;

    update.mutate(
      { campaignId: campaign.id, budget: parsedBudget, bidAmount: parsedBid },
      { onSuccess: () => setSaved(true) },
    );
  };

  return (
    <Card testID="campaign-draft-editor">
      <AppText variant="heading" accessibilityRole="header">
        Edit the draft
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
        Only a draft can be changed.
      </AppText>

      {error ? (
        <View style={{ marginBottom: spacing.md }}>
          <Alert tone="danger" testID="campaign-edit-error">
            {error.message}
          </Alert>
        </View>
      ) : null}

      <Input
        label="Total budget"
        value={budget}
        onChangeText={(text) => {
          setBudget(text);
          setSaved(false);
        }}
        keyboardType="decimal-pad"
        error={problems.budget ?? fieldError(error, 'budget')}
        testID="campaign-edit-budget"
      />
      <Input
        label="Cost per click"
        value={bidAmount}
        onChangeText={(text) => {
          setBidAmount(text);
          setSaved(false);
        }}
        keyboardType="decimal-pad"
        error={problems.bidAmount ?? fieldError(error, 'bidAmount')}
        testID="campaign-edit-bid"
      />

      <Button
        title="Save"
        variant="secondary"
        onPress={save}
        loading={update.isPending}
        testID="campaign-edit-save"
      />

      {saved && !error ? (
        <AppText
          variant="caption"
          color={colors.success}
          style={{ marginTop: spacing.sm }}
          accessibilityLiveRegion="polite"
          testID="campaign-edit-saved"
        >
          Draft updated.
        </AppText>
      ) : null}
    </Card>
  );
}

export default function VendorCampaignDetail() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const campaignId = Array.isArray(id) ? id[0] : id;

  const query = useVendorCampaign(campaignId);
  const report = useCampaignReport(campaignId);

  const submitCampaign = useSubmitCampaign();
  const pauseCampaign = usePauseCampaign();
  const resumeCampaign = useResumeCampaign();
  const endCampaign = useEndCampaign();
  const reopenCampaign = useReopenCampaign();

  const [confirmEnd, setConfirmEnd] = useState(false);

  if (query.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Campaign' }} />
        <Loading label="Loading the campaign…" />
      </>
    );
  }

  if (query.isError) {
    const error = query.error as ApiError;
    const missing = error.status === 404;
    return (
      <>
        <Stack.Screen options={{ title: 'Campaign' }} />
        <ErrorState
          title={missing ? 'Campaign not found' : 'Could not load this campaign'}
          message={missing ? 'This campaign does not exist, or it is not yours.' : error.message}
          onRetry={error.isRetryable ? () => void query.refetch() : undefined}
          testID="campaign-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to your campaigns"
            variant="secondary"
            onPress={() => router.replace('/vendor/campaigns' as never)}
            testID="campaign-back"
          />
        </View>
      </>
    );
  }

  const { campaign } = query.data;
  const input = { campaignId: campaign.id };

  const busy =
    submitCampaign.isPending ||
    pauseCampaign.isPending ||
    resumeCampaign.isPending ||
    endCampaign.isPending ||
    reopenCampaign.isPending;

  const failure = (submitCampaign.error ??
    pauseCampaign.error ??
    resumeCampaign.error ??
    endCampaign.error ??
    reopenCampaign.error) as ApiError | null;

  // One action at a time, and an earlier refusal does not linger over a later attempt.
  const clearFailures = () => {
    submitCampaign.reset();
    pauseCampaign.reset();
    resumeCampaign.reset();
    endCampaign.reset();
    reopenCampaign.reset();
  };

  const stats = report.data?.report;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: campaign.name }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => {
              void query.refetch();
              void report.refetch();
            }}
            tintColor={colors.primary}
          />
        }
      >
        <View style={{ gap: spacing.sm }}>
          <AppText variant="title" accessibilityRole="header" testID="campaign-name">
            {campaign.name}
          </AppText>
          <Row style={{ flexWrap: 'wrap' }}>
            <Badge
              label={campaignLabel(campaign.status)}
              tone={campaignTone(campaign.status)}
              testID="campaign-status"
            />
            {campaign.isServable ? <Badge label="Live now" tone="success" testID="campaign-live" /> : null}
          </Row>
          <AppText variant="small" color={colors.muted}>
            {dateLabel(campaign.startAt)} to {dateLabel(campaign.endAt)}
          </AppText>
        </View>

        {/* The one obvious next step for the status the server returned. */}
        <View style={{ gap: spacing.sm }}>
          {campaign.status === 'DRAFT' ? (
            <Button
              title="Submit for review"
              onPress={() => {
                clearFailures();
                submitCampaign.mutate(input);
              }}
              loading={submitCampaign.isPending}
              disabled={busy}
              testID="campaign-submit"
            />
          ) : null}
          {campaign.status === 'ACTIVE' || campaign.status === 'APPROVED' ? (
            <Button
              title="Pause"
              variant="secondary"
              onPress={() => {
                clearFailures();
                pauseCampaign.mutate(input);
              }}
              loading={pauseCampaign.isPending}
              disabled={busy}
              testID="campaign-pause"
            />
          ) : null}
          {campaign.status === 'PAUSED' ? (
            <Button
              title="Resume"
              onPress={() => {
                clearFailures();
                resumeCampaign.mutate(input);
              }}
              loading={resumeCampaign.isPending}
              disabled={busy}
              testID="campaign-resume"
            />
          ) : null}
          {campaign.status === 'REJECTED' ? (
            <Button
              title="Reopen as a draft"
              onPress={() => {
                clearFailures();
                reopenCampaign.mutate(input);
              }}
              loading={reopenCampaign.isPending}
              disabled={busy}
              testID="campaign-reopen"
            />
          ) : null}
          {campaign.status !== 'ENDED' && campaign.status !== 'REJECTED' ? (
            <Button
              title="End"
              variant="danger"
              onPress={() => setConfirmEnd(true)}
              disabled={busy}
              testID="campaign-end"
            />
          ) : null}
        </View>

        {failure ? (
          <Alert tone="danger" testID="campaign-action-error">
            {failure.message}
          </Alert>
        ) : null}

        <Alert tone={campaign.status === 'REJECTED' ? 'danger' : 'info'} testID="campaign-explanation">
          <AppText variant="small" color={colors.inkSoft}>
            {CAMPAIGN_EXPLANATIONS[campaign.status] ?? campaignLabel(campaign.status)}
          </AppText>
          {campaign.rejectionReason ? (
            <AppText variant="small" color={colors.inkSoft} testID="campaign-rejection-reason">
              Reason: {campaign.rejectionReason}
            </AppText>
          ) : null}
          {campaign.endReason ? (
            <AppText variant="small" color={colors.inkSoft} testID="campaign-end-reason">
              {endReasonLabel(campaign.endReason)}.
            </AppText>
          ) : null}
        </Alert>

        <Card testID="campaign-budget">
          <AppText variant="heading" accessibilityRole="header">
            Budget
          </AppText>
          <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
            You are never charged more than this.
          </AppText>

          <SummaryRow
            label="Spent"
            value={`${formatMoney(campaign.spend)} of ${formatMoney(campaign.budget)}`}
            testID="campaign-spent"
          />
          <View style={{ marginVertical: spacing.sm }}>
            <SpendBar percent={spendPercent(campaign)} height={8} />
          </View>
          <SummaryRow
            label="Remaining"
            value={formatMoney(campaign.remainingBudget)}
            strong
            testID="campaign-remaining"
          />
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            {formatMoney(campaign.bidAmount)} per click. The campaign ends automatically when what is left cannot
            pay for another one.
          </AppText>
        </Card>

        <Card testID="campaign-performance">
          <AppText variant="heading" accessibilityRole="header" style={{ marginBottom: spacing.md }}>
            Performance
          </AppText>
          {report.isPending ? (
            <AppText variant="small" color={colors.muted}>
              Loading…
            </AppText>
          ) : null}
          {report.isError ? (
            <View style={{ gap: spacing.sm }}>
              <AppText variant="small" color={colors.danger}>
                {(report.error as ApiError).message}
              </AppText>
              {(report.error as ApiError).isRetryable ? (
                <Button
                  title="Try again"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  onPress={() => void report.refetch()}
                />
              ) : null}
            </View>
          ) : null}
          {stats ? (
            <Facts>
              <Fact label="Shown" value={String(stats.impressions)} testID="campaign-impressions" />
              <Fact label="Clicked" value={String(stats.clicks)} testID="campaign-clicks" />
              <Fact label="Click rate" value={formatBasisPoints(stats.ctrBasisPoints)} testID="campaign-ctr" />
              <Fact label="Spent" value={formatMoney(stats.spend)} emphasis testID="campaign-report-spend" />
            </Facts>
          ) : null}
        </Card>

        {campaign.status === 'DRAFT' ? <DraftEditor campaign={campaign} /> : null}

        <Card testID="campaign-targeting">
          <AppText variant="heading" accessibilityRole="header" style={{ marginBottom: spacing.md }}>
            Targeting
          </AppText>
          <Facts>
            <Fact label="Advertising" value={campaign.targetType === 'PRODUCT' ? 'One product' : 'A category'} />
            <Fact label="Storefront" value={campaign.channel ?? '—'} />
            <Fact label="Pricing" value={campaign.pricingModel ?? '—'} />
            <Fact
              label={campaign.targetType === 'PRODUCT' ? 'Product' : 'Category'}
              value={campaign.productId ?? campaign.categoryId ?? '—'}
              style={{ minWidth: '100%' }}
            />
          </Facts>
        </Card>

        <Card testID="campaign-history">
          <AppText variant="heading" accessibilityRole="header">
            History
          </AppText>
          {(campaign.timeline ?? []).map((event, index) => (
            // Append-only and never reordered, so the index is stable.
            <View key={`${event.status}-${index}`}>
              {index > 0 ? <Divider /> : <View style={{ height: spacing.md }} />}
              <Row justify="space-between" align="flex-start">
                <Badge label={campaignLabel(event.status)} tone={campaignTone(event.status)} />
                <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
                  {dateTimeLabel(event.at)}
                </AppText>
              </Row>
              {event.note ? (
                <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.xs }}>
                  {event.note}
                </AppText>
              ) : null}
            </View>
          ))}
        </Card>
      </ScrollView>

      <ConfirmDialog
        open={confirmEnd}
        title="End this campaign?"
        message="It stops serving immediately and cannot be restarted. Whatever budget is left is simply not spent."
        confirmLabel="End the campaign"
        destructive
        loading={endCampaign.isPending}
        onCancel={() => setConfirmEnd(false)}
        onConfirm={() => {
          clearFailures();
          // Closed either way: a refusal is shown on the screen behind it.
          endCampaign.mutate(input, { onSettled: () => setConfirmEnd(false) });
        }}
        testID="campaign-end-confirm"
      />
    </KeyboardAvoidingView>
  );
}
