import React from 'react';
import { ScrollView, Share, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useAffiliateProfile,
  useCommissions,
  useReferrals,
} from '../../src/features/affiliate/useAffiliate';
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
 *  AFFILIATE DASHBOARD  (Phase P C4)
 * ==========================================================================
 *
 * A referral link to share, and what it has earned.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS NOT HERE, AND WHY
 * ---------------------------------------------------------------------------
 * No customer names. No order contents. No addresses. An affiliate is paid for
 * introducing somebody to the marketplace, not entitled to watch them shop —
 * and the server's DTO enforces that, so this screen could not show it even if
 * somebody added the markup.
 *
 * The referral count is a COUNT. Turning a referral programme into a list of
 * identifiable people is the failure this boundary prevents.
 */
export default function AffiliateDashboard() {
  const router = useRouter();

  const profile = useAffiliateProfile();
  const commissions = useCommissions();
  const referrals = useReferrals();

  if (profile.isPending) return <Loading label="Loading your dashboard…" />;

  if (profile.isError) {
    const error = profile.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void profile.refetch() : undefined}
      />
    );
  }

  // The endpoint answers for a non-affiliate too, so this is a state rather
  // than an error.
  if (!profile.data?.isRegistered || !profile.data.affiliate) {
    return (
      <EmptyState
        title="You are not in the affiliate programme"
        description="Applications are made from the web console, and reviewed before a referral code becomes active."
      />
    );
  }

  const affiliate = profile.data.affiliate;
  const commissionList = commissions.data?.data ?? [];
  const referralCount = referrals.data?.data?.length ?? 0;

  const isActive = affiliate.status === 'ACTIVE';

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      <Card>
        <Row justify="space-between">
          <AppText variant="title" numberOfLines={1} style={{ flex: 1 }}>
            {affiliate.displayName}
          </AppText>
          <Badge
            label={affiliate.status.replace(/_/g, ' ')}
            tone={isActive ? 'success' : affiliate.status === 'PENDING' ? 'warning' : 'danger'}
          />
        </Row>

        {!isActive ? (
          <AppText variant="caption" color={colors.onMuted} style={{ marginTop: spacing.xs }}>
            {affiliate.status === 'PENDING'
              ? 'Your application is being reviewed. Your code starts attributing once it is approved.'
              : 'Your code is not attributing referrals at the moment.'}
          </AppText>
        ) : null}
      </Card>

      <Card>
        <AppText variant="heading">Your referral code</AppText>
        <Divider />
        <AppText variant="display" style={{ letterSpacing: 2 }} testID="referral-code">
          {affiliate.referralCode}
        </AppText>

        {affiliate.referralUrl ? (
          <>
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              {affiliate.referralUrl}
            </AppText>
            <View style={{ marginTop: spacing.md }}>
              <Button
                title="Share your link"
                onPress={() => {
                  void Share.share({
                    message: `Shop with me on the marketplace: ${affiliate.referralUrl}`,
                  });
                }}
                testID="share-referral"
                accessibilityHint="Opens the system share sheet"
              />
            </View>
          </>
        ) : (
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            A shareable link appears once the programme base URL is configured.
          </AppText>
        )}
      </Card>

      <Row gap={spacing.md}>
        <Card style={{ flex: 1 }}>
          <AppText variant="caption" color={colors.muted}>
            Referrals
          </AppText>
          <AppText variant="title">{referralCount}</AppText>
        </Card>
        <Card style={{ flex: 1 }}>
          <AppText variant="caption" color={colors.muted}>
            Commissions
          </AppText>
          <AppText variant="title">{commissionList.length}</AppText>
        </Card>
      </Row>

      <Card
        onPress={() => router.push('/affiliate/commissions')}
        accessibilityLabel="Commissions"
      >
        <AppText variant="bodyStrong">Commissions</AppText>
        <AppText variant="caption" color={colors.muted}>
          What each referral has earned, and where it is in the payout cycle
        </AppText>
      </Card>

      <Card onPress={() => router.push('/affiliate/payouts')} accessibilityLabel="Payouts">
        <AppText variant="bodyStrong">Payouts</AppText>
        <AppText variant="caption" color={colors.muted}>
          What has been paid, and what is on its way
        </AppText>
      </Card>

      <AppText variant="caption" color={colors.muted}>
        Earnings are held until each order&apos;s return window closes, so a refunded order does
        not become a commission that has to be clawed back.
      </AppText>
    </ScrollView>
  );
}
