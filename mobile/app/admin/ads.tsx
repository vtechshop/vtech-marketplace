import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { AdminGate, AdminScroll, Pager, QueryError } from '../../src/components/admin-finance';
import { CAMPAIGN_STATUS_FILTERS, campaignLabel, campaignTone } from '../../src/features/admin/ads/display';
import { useAdminCampaigns } from '../../src/features/admin/ads/useCampaigns';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import { dateOnly } from '../../src/features/admin/finance/shared';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  SPONSORED CAMPAIGNS — the queue of `pages/admin/AdminCampaignReview.jsx`
 * ==========================================================================
 *
 * Approve or decline paid placement. The queue opens on what is awaiting
 * review, as the website's does; "Review" opens the campaign's own screen,
 * where the seller, the product, the server's live eligibility verdict and the
 * decisions are. On the website that is a dialog over this list.
 */

function Campaigns() {
  const router = useRouter();
  const [status, setStatus] = useState('SUBMITTED');
  const [page, setPage] = useState(1);

  const campaigns = useAdminCampaigns({ page, limit: 20, ...(status && { status }) });
  const items = campaigns.data?.items ?? [];

  return (
    <AdminScroll refreshing={campaigns.isRefetching} onRefresh={() => void campaigns.refetch()} testID="admin-ads">
      <PageHeader
        title="Sponsored campaigns"
        description="Approve or decline paid placement. Approval re-checks that the product is still published and the seller still approved."
      />

      <Select
        label="Filter by status"
        value={status}
        options={CAMPAIGN_STATUS_FILTERS}
        onChange={(next) => {
          setStatus(next);
          setPage(1);
        }}
        testID="ads-status"
      />

      {campaigns.isPending ? <Loading label="Loading campaigns…" /> : null}

      {!campaigns.isPending && campaigns.isError ? (
        <QueryError
          title="Could not load campaigns"
          error={campaigns.error}
          onRetry={() => void campaigns.refetch()}
          testID="ads-error"
        />
      ) : null}

      {!campaigns.isPending && !campaigns.isError && items.length === 0 ? (
        <EmptyState
          title={status === 'SUBMITTED' ? 'Nothing awaiting review' : 'Nothing with that status'}
          description="Campaigns appear here when a seller submits one."
        />
      ) : null}

      {!campaigns.isPending && !campaigns.isError
        ? items.map((campaign) => (
            <Card key={campaign.id} testID={`campaign-${campaign.id}`} style={{ gap: spacing.sm }}>
              <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
                  {campaign.name}
                </AppText>
                <Badge label={campaignLabel(campaign.status)} tone={campaignTone(campaign.status)} />
              </Row>
              <AppText variant="caption" color={colors.muted}>
                {campaign.targetType === 'PRODUCT' ? 'One product' : 'A category'} · {formatMoney(campaign.budget)}{' '}
                budget · {formatMoney(campaign.bidAmount)} per click
              </AppText>
              <AppText variant="caption" color={colors.muted}>
                {dateOnly(campaign.startAt)} to {dateOnly(campaign.endAt)}
                {campaign.submittedAt ? ` · submitted ${dateOnly(campaign.submittedAt)}` : ''}
              </AppText>
              <Button
                title="Review"
                variant="secondary"
                size="sm"
                onPress={() => router.push(`/admin/ad/${campaign.id}` as never)}
                testID={`campaign-review-${campaign.id}`}
              />
            </Card>
          ))
        : null}

      {!campaigns.isPending && !campaigns.isError ? (
        <Pager pagination={campaigns.data?.pagination} onPage={setPage} testID="ads-pager" />
      ) : null}
    </AdminScroll>
  );
}

export default function AdminAdsScreen() {
  return (
    <AdminGate title="Sponsored campaigns" permission={ADMIN_PERMISSIONS.SPONSORSHIP_MODERATE}>
      <Campaigns />
    </AdminGate>
  );
}
