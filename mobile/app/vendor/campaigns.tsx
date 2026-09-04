import React from 'react';
import { FlatList, View } from 'react-native';
import { useCampaignAction, useCampaigns } from '../../src/features/vendor/useVendor';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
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
 *  SPONSORED CAMPAIGNS  (Phase P C2, P11)
 * ==========================================================================
 *
 * Budget arithmetic is the SERVER's, entirely.
 *
 * `budget = spend + remainingBudget` is maintained by one atomic `$inc` on the
 * server — the same guard inventory uses — so ten concurrent clicks against a
 * budget that can pay for three charge exactly three times. This screen shows
 * the three figures and never computes one from the others: a "remaining"
 * derived on a phone would disagree with the ledger the moment a click landed.
 *
 * Lifecycle actions post an INTENT. Whether a campaign may be submitted,
 * paused or resumed is decided by the campaign state machine on the server.
 */
export default function VendorCampaigns() {
  const campaigns = useCampaigns();
  const action = useCampaignAction();

  if (campaigns.isPending) return <Loading label="Loading campaigns…" />;

  if (campaigns.isError) {
    const error = campaigns.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void campaigns.refetch() : undefined}
      />
    );
  }

  const list = (campaigns.data?.data ?? []) as Record<string, unknown>[];

  return (
    <FlatList
      data={list}
      keyExtractor={(campaign) => String(campaign.id)}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      refreshing={campaigns.isRefetching}
      onRefresh={() => void campaigns.refetch()}
      ListHeaderComponent={
        action.isError ? (
          <AppText
            variant="caption"
            color={colors.danger}
            style={{ marginBottom: spacing.sm }}
            accessibilityLiveRegion="polite"
          >
            {(action.error as ApiError).message}
          </AppText>
        ) : null
      }
      ListEmptyComponent={
        <EmptyState
          title="No campaigns yet"
          description="Campaigns are created in the web console, where the targeting and budget controls have room."
        />
      }
      renderItem={({ item }) => {
        const status = String(item.status ?? '');
        const budget = Number(item.budget ?? 0);
        const spend = Number(item.spend ?? 0);
        const remaining = Number(item.remainingBudget ?? 0);

        return (
          <Card testID={`campaign-${item.id}`}>
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="bodyStrong" numberOfLines={2}>
                  {String(item.name ?? 'Campaign')}
                </AppText>
              </View>
              <Badge
                label={status.replace(/_/g, ' ')}
                tone={
                  status === 'ACTIVE'
                    ? 'success'
                    : status === 'PAUSED' || status === 'PENDING_REVIEW'
                      ? 'warning'
                      : status === 'REJECTED'
                        ? 'danger'
                        : 'neutral'
                }
              />
            </Row>

            <Divider />

            {/* Three server figures, displayed. None derived from the others. */}
            <Row justify="space-between">
              <View>
                <AppText variant="caption" color={colors.muted}>
                  Budget
                </AppText>
                <AppText variant="bodyStrong">{formatMoney(budget)}</AppText>
              </View>
              <View>
                <AppText variant="caption" color={colors.muted}>
                  Spent
                </AppText>
                <AppText variant="bodyStrong">{formatMoney(spend)}</AppText>
              </View>
              <View>
                <AppText variant="caption" color={colors.muted}>
                  Remaining
                </AppText>
                <AppText variant="bodyStrong">{formatMoney(remaining)}</AppText>
              </View>
            </Row>

            <Row gap={spacing.sm} style={{ marginTop: spacing.md }}>
              {status === 'DRAFT' ? (
                <Button
                  title="Submit for review"
                  fullWidth={false}
                  loading={action.isPending}
                  disabled={action.isPending}
                  onPress={() =>
                    action.mutate({ campaignId: String(item.id), action: 'submit' })
                  }
                />
              ) : null}

              {status === 'ACTIVE' ? (
                <Button
                  title="Pause"
                  variant="secondary"
                  fullWidth={false}
                  loading={action.isPending}
                  disabled={action.isPending}
                  onPress={() => action.mutate({ campaignId: String(item.id), action: 'pause' })}
                />
              ) : null}

              {status === 'PAUSED' ? (
                <Button
                  title="Resume"
                  fullWidth={false}
                  loading={action.isPending}
                  disabled={action.isPending}
                  onPress={() => action.mutate({ campaignId: String(item.id), action: 'resume' })}
                />
              ) : null}
            </Row>
          </Card>
        );
      }}
    />
  );
}
