import React, { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { AdminGate, AdminScroll, Field, FieldGrid, QueryError } from '../../../src/components/admin-finance';
import { campaignLabel, campaignTone } from '../../../src/features/admin/ads/display';
import {
  useAdminCampaign,
  useApproveCampaign,
  useEndCampaign,
  usePauseCampaign,
  useRejectCampaign,
  useResumeCampaign,
} from '../../../src/features/admin/ads/useCampaigns';
import { ADMIN_PERMISSIONS, useCan } from '../../../src/features/admin/finance/access';
import { dateOnly, fieldErrorsOf, messageOf } from '../../../src/features/admin/finance/shared';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Loading,
  Row,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  REVIEW ONE CAMPAIGN — the review panel of
 *  `pages/admin/AdminCampaignReview.jsx`
 * ==========================================================================
 *
 * WHAT THE REVIEWER IS SHOWN
 * --------------------------
 * The campaign, the seller, the product as a CUSTOMER would see it, and the
 * server's live eligibility verdict. The last one matters: a campaign can sit
 * in the queue while the seller unpublishes the product it points at, and
 * approving it then would create something that can never legitimately serve.
 * The API re-checks on approval and refuses; showing the verdict here means the
 * reviewer is not surprised by that.
 *
 * Declining needs a reason — the seller sees it, and the server requires one.
 * Ending a campaign cannot be undone, so it asks first.
 */

function Campaign({ campaignId }: { campaignId: string }) {
  const router = useRouter();
  const query = useAdminCampaign(campaignId);
  const approve = useApproveCampaign();
  const reject = useRejectCampaign();
  const pause = usePauseCampaign();
  const resume = useResumeCampaign();
  const end = useEndCampaign();

  // The permission the admin resume route itself requires. A courtesy, not the
  // control: the service refuses a seller lifting an admin hold whatever is drawn.
  const canModerate = useCan(ADMIN_PERMISSIONS.SPONSORSHIP_MODERATE);

  const [reason, setReason] = useState('');
  const [confirmingEnd, setConfirmingEnd] = useState(false);

  if (query.isPending) return <Loading />;

  if (query.isError || !query.data) {
    return (
      <QueryError
        title="Could not load this campaign"
        error={query.error}
        onRetry={() => void query.refetch()}
        testID="campaign-error"
      />
    );
  }

  const { campaign, seller, product, eligibility, report } = query.data;
  const busy = approve.isPending || reject.isPending || pause.isPending || resume.isPending || end.isPending;
  const failure = approve.error ?? reject.error ?? pause.error ?? resume.error ?? end.error;
  const reasonError = fieldErrorsOf(reject.error ?? pause.error).reason;

  // The website closes its dialog when a decision lands; this is that.
  const done = () => (router.canGoBack() ? router.back() : router.replace('/admin/ads' as never));

  return (
    <>
      <AdminScroll refreshing={query.isRefetching} onRefresh={() => void query.refetch()} testID="admin-campaign">
        {failure && !reasonError ? (
          <Alert tone="danger" testID="campaign-failure">
            {messageOf(failure)}
          </Alert>
        ) : null}

        {!eligibility.eligible ? (
          <Alert tone="danger" title="Not currently eligible" testID="campaign-ineligible">
            {`${eligibility.reason ?? 'This campaign cannot serve'}. Approving will be refused until this is resolved.`}
          </Alert>
        ) : null}

        <Card style={{ gap: spacing.md }}>
          <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
            <AppText variant="title" accessibilityRole="header" style={{ flexShrink: 1 }}>
              {campaign.name}
            </AppText>
            <Badge label={campaignLabel(campaign.status)} tone={campaignTone(campaign.status)} testID="campaign-status" />
          </Row>

          <FieldGrid>
            <Field label="Seller" value={seller ? `${seller.businessName} (${seller.status})` : null} />
            <Field
              label="Advertising"
              value={
                product
                  ? product.name
                  : campaign.targetType === 'CATEGORY'
                    ? 'A category of their products'
                    : null
              }
            />
            <Field label="Budget" value={formatMoney(campaign.budget)} />
            <Field label="Cost per click" value={formatMoney(campaign.bidAmount)} />
            <Field label="Spent so far" value={formatMoney(report?.spend)} />
            <Field label="Schedule" value={`${dateOnly(campaign.startAt)} — ${dateOnly(campaign.endAt)}`} />
          </FieldGrid>
        </Card>

        {campaign.status === 'SUBMITTED' ? (
          <Card style={{ gap: spacing.sm }}>
            <Input
              label="Reason (required to decline)"
              value={reason}
              onChangeText={setReason}
              maxLength={500}
              error={reasonError}
              hint="The seller sees this."
              testID="campaign-reason"
            />
            <Button
              title="Approve"
              disabled={busy || !eligibility.eligible}
              loading={approve.isPending}
              onPress={() => approve.mutate({ campaignId }, { onSuccess: done })}
              testID="campaign-approve"
            />
            <Button
              title="Decline"
              variant="danger"
              disabled={busy || !reason.trim()}
              loading={reject.isPending}
              onPress={() => reject.mutate({ campaignId, reason: reason.trim() }, { onSuccess: done })}
              testID="campaign-decline"
            />
          </Card>
        ) : (
          <Card style={{ gap: spacing.sm }}>
            {['ACTIVE', 'APPROVED'].includes(campaign.status) ? (
              <View>
                <Input
                  label="Reason"
                  value={reason}
                  onChangeText={setReason}
                  maxLength={500}
                  error={reasonError}
                  hint="Optional. Recorded with the pause."
                  testID="campaign-reason"
                />
                <Button
                  title="Pause"
                  variant="secondary"
                  disabled={busy}
                  loading={pause.isPending}
                  onPress={() =>
                    pause.mutate({ campaignId, reason: reason.trim() || undefined }, { onSuccess: done })
                  }
                  testID="campaign-pause"
                />
              </View>
            ) : null}
            {campaign.status === 'PAUSED' && canModerate ? (
              <Button
                title="Resume"
                variant="secondary"
                disabled={busy}
                loading={resume.isPending}
                onPress={() => resume.mutate({ campaignId }, { onSuccess: done })}
                testID="campaign-resume"
              />
            ) : null}
            {!['ENDED', 'REJECTED'].includes(campaign.status) ? (
              <Button
                title="End"
                variant="danger"
                disabled={busy}
                loading={end.isPending}
                onPress={() => setConfirmingEnd(true)}
                testID="campaign-end"
              />
            ) : null}
            <Button title="Close" variant="secondary" onPress={done} testID="campaign-close" />
          </Card>
        )}
      </AdminScroll>

      <ConfirmDialog
        open={confirmingEnd}
        title="End this campaign?"
        message="An ended campaign can no longer serve or spend. This cannot be undone."
        confirmLabel="End campaign"
        cancelLabel="Keep it"
        destructive
        loading={end.isPending}
        onCancel={() => setConfirmingEnd(false)}
        onConfirm={() =>
          end.mutate(
            { campaignId },
            {
              onSuccess: done,
              onSettled: () => setConfirmingEnd(false),
            },
          )
        }
        testID="campaign-end-confirm"
      />
    </>
  );
}

export default function AdminCampaignScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();

  return (
    <AdminGate title="Review campaign" permission={ADMIN_PERMISSIONS.SPONSORSHIP_MODERATE}>
      <Campaign campaignId={String(id ?? '')} />
    </AdminGate>
  );
}
