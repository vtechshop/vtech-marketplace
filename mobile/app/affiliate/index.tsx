import React from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import { useAffiliateDashboard, useAffiliateProfile } from '../../src/features/affiliate/useAffiliate';
import {
  AFFILIATE_PERMISSIONS,
  affiliateLabel,
  affiliateTone,
  commissionLabel,
  commissionTone,
  formatDate,
  formatRateBasisPoints,
  referralLabel,
  referralTone,
} from '../../src/features/affiliate/affiliateDisplay';
import type { AffiliateDashboard, AffiliateProfile } from '../../src/features/affiliate/types';
import { StatTile } from '../../src/components/affiliate/StatTile';
import { useReferralShare } from '../../src/features/affiliate/useReferralShare';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  THE AFFILIATE'S HOME — `pages/affiliate/AffiliateDashboard.jsx`
 * ==========================================================================
 *
 * ONE SCREEN, EVERY STATE
 * -----------------------
 * No application, awaiting approval, approved, suspended, rejected and closed.
 * `GET /affiliate/me` answers for all of them in one call — `isRegistered:
 * false` rather than a 404 — so the screen never treats an error as a state.
 *
 * NOBODY JOINS FROM HERE. The one place to apply is the Create Account screen.
 * Only an APPROVED affiliate has the role, the link and the earnings; a
 * SUSPENDED one keeps read-only access to what they earned and were paid.
 *
 * WHAT THE EARNINGS BREAKDOWN IS FOR
 * ----------------------------------
 * "Awaiting delivery", "Approved" and "Cleared" are the difference between
 * money an affiliate has earned and money they can be paid. One total would be
 * friendlier, and would start a support conversation every time a return moved
 * the number.
 *
 * NO CUSTOMER NAMES, NO ORDER CONTENTS. A referral is shown by an opaque
 * suffix and a commission by an order number, because that is all the server
 * sends — an affiliate is paid for an introduction, not shown somebody's
 * shopping.
 */
export default function AffiliateHome() {
  const profile = useAffiliateProfile();
  const isRegistered = profile.data?.isRegistered ?? false;
  const status = profile.data?.affiliate?.status;
  // The two standings that hold the role, and so can read earnings.
  const hasEarnings = status === 'ACTIVE' || status === 'SUSPENDED';

  // Only for an approved (or suspended) affiliate: the route needs the role, so
  // asking for an applicant would be a refusal on every visit.
  const dashboard = useAffiliateDashboard(isRegistered && hasEarnings);

  if (profile.isPending) return <Loading />;

  if (profile.isError) {
    const error = profile.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load the affiliate programme"
        message={error.message}
        onRetry={error.isRetryable ? () => void profile.refetch() : undefined}
        testID="affiliate-error"
      />
    );
  }

  if (!isRegistered || !profile.data.affiliate) return <NoAffiliateAccount />;

  return (
    <Dashboard
      profile={profile.data.affiliate}
      dashboard={dashboard}
      refreshing={profile.isRefetching || dashboard.isRefetching}
      onRefresh={() => {
        void profile.refetch();
        void dashboard.refetch();
      }}
    />
  );
}

/* -------------------------------------------------------------------------- *
 * Not registered
 * -------------------------------------------------------------------------- */

/** Deliberately not a form: applying is done on the Create Account screen only. */
function NoAffiliateAccount() {
  const router = useRouter();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background, padding: spacing.lg, gap: spacing.lg }}>
      <Stack.Screen options={{ title: 'Affiliate' }} />
      <PageHeader title="No affiliate account" description="This account has no affiliate application." />
      <Button
        title="Back to shopping"
        variant="secondary"
        onPress={() => router.replace('/(tabs)' as never)}
        testID="affiliate-none-back"
      />
    </View>
  );
}

/* -------------------------------------------------------------------------- *
 * Registered
 * -------------------------------------------------------------------------- */

function Dashboard({
  profile,
  dashboard,
  refreshing,
  onRefresh,
}: {
  profile: AffiliateProfile;
  dashboard: ReturnType<typeof useAffiliateDashboard>;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const router = useRouter();
  const { user } = useAuth();
  const hasEarnings = profile.status === 'ACTIVE' || profile.status === 'SUSPENDED';

  /**
   * Which ways out to offer. The website guards these pages on the permission
   * their API routes check, not on the affiliate's status: a suspended
   * affiliate can still read what they were already paid. Hiding a button is
   * presentation only — the server decides every request either way.
   */
  // A session restored without its permission list is not a refusal: offer the
  // way in and let the server answer.
  const may = (permission: string) =>
    hasEarnings && (user?.permissions?.includes(permission) ?? true);
  const dashboardError = dashboard.error as ApiError | null;

  return (
    <ScrollView
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
    >
      <View style={{ gap: spacing.xs }}>
        <Row justify="space-between" align="flex-start">
          <AppText variant="display" accessibilityRole="header" style={{ flex: 1 }}>
            Affiliate
          </AppText>
          <Badge
            label={affiliateLabel(profile.status)}
            tone={affiliateTone(profile.status)}
            testID="affiliate-status"
          />
        </Row>
        <AppText variant="small" color={colors.muted}>
          {profile.displayName}
        </AppText>
      </View>

      {may(AFFILIATE_PERMISSIONS.commissionRead) || may(AFFILIATE_PERMISSIONS.payoutRead) ? (
        <Row gap={spacing.md}>
          {may(AFFILIATE_PERMISSIONS.commissionRead) ? (
            <View style={{ flex: 1 }}>
              <Button
                title="All commissions"
                variant="secondary"
                onPress={() => router.push('/affiliate/commissions')}
                testID="affiliate-all-commissions"
              />
            </View>
          ) : null}
          {may(AFFILIATE_PERMISSIONS.payoutRead) ? (
            <View style={{ flex: 1 }}>
              <Button
                title="Payouts"
                variant="secondary"
                onPress={() => router.push('/affiliate/payouts')}
                testID="affiliate-payouts"
              />
            </View>
          ) : null}
        </Row>
      ) : null}

      {profile.status === 'PENDING' ? (
        <Alert tone="warning" title="Your application is being reviewed" testID="affiliate-pending">
          We will email you when it has been reviewed. Your referral link and earnings appear here once you are approved.
        </Alert>
      ) : null}

      {profile.status === 'REJECTED' ? (
        <Alert tone="danger" title="Your application was not approved" testID="affiliate-rejected">
          {profile.rejectionReason ?? 'Contact support for details.'}
        </Alert>
      ) : null}

      {profile.status === 'CLOSED' ? (
        <Alert tone="info" title="This affiliate account is closed" testID="affiliate-closed">
          No new referrals or commissions are recorded. Contact support with any questions.
        </Alert>
      ) : null}

      {profile.status === 'SUSPENDED' ? (
        <Alert tone="danger" title="Your account is suspended" testID="affiliate-suspended">
          {`${profile.suspensionReason ?? 'Contact support for details.'} New referrals and commissions are not being recorded, and changes are paused. Your earnings and payout history remain available to view.`}
        </Alert>
      ) : null}

      {profile.status === 'ACTIVE' ? <ReferralCard profile={profile} /> : null}

      {hasEarnings && dashboard.isPending ? <Loading label="Loading your earnings…" /> : null}

      {hasEarnings && dashboardError ? (
        <Alert tone="danger" title="Could not load your earnings" testID="affiliate-earnings-error">
          {`${dashboardError.message}${dashboardError.isRetryable ? ' Pull down to try again.' : ''}`}
        </Alert>
      ) : null}

      {hasEarnings && dashboard.data ? (
        <Earnings data={dashboard.data} canOpenCommissions={may(AFFILIATE_PERMISSIONS.commissionRead)} />
      ) : null}
    </ScrollView>
  );
}

/* -------------------------------------------------------------------------- *
 * Referral link
 * -------------------------------------------------------------------------- */

/** Shown to an ACTIVE affiliate only; nobody else has a link to share. */
function ReferralCard({ profile }: { profile: AffiliateProfile }) {
  // Copy and Share, shared with the affiliate's Profile (`features/affiliate/useReferralShare.ts`).
  const { copied, copy, share } = useReferralShare(profile);

  return (
    <Card testID="affiliate-referral-card">
      <AppText variant="heading" accessibilityRole="header">
        Your referral link
      </AppText>
      <AppText variant="small" color={colors.muted}>
        Anyone who follows this and signs in is attributed to you.
      </AppText>
      <Divider />

      <AppText variant="overline" color={colors.muted}>
        REFERRAL CODE
      </AppText>
      <AppText variant="title" selectable style={{ letterSpacing: 2 }} testID="referral-code">
        {profile.referralCode}
      </AppText>

      {profile.referralUrl ? (
        <View style={{ marginTop: spacing.md }}>
          <AppText variant="overline" color={colors.muted}>
            LINK
          </AppText>
          <AppText variant="small" selectable testID="referral-link">
            {profile.referralUrl}
          </AppText>
        </View>
      ) : (
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
          No public link is configured yet. Share the code — it works on its own.
        </AppText>
      )}

      <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
        <Button
          title={copied ? 'Copied' : 'Copy'}
          variant="secondary"
          onPress={() => void copy()}
          testID="copy-referral"
          accessibilityHint={
            profile.referralUrl
              ? 'Puts your referral link on the clipboard, to paste anywhere'
              : 'Puts your referral code on the clipboard, to paste anywhere'
          }
        />
        <Button
          title={profile.referralUrl ? 'Share your link' : 'Share your code'}
          onPress={share}
          testID="share-referral"
          accessibilityHint="Opens the share sheet, to send it through another app"
        />
      </View>
      {/* Said to a screen reader too: the button's words change, and that is easy to miss. */}
      <AppText
        variant="caption"
        color={colors.muted}
        style={{ marginTop: spacing.sm }}
        accessibilityLiveRegion="polite"
        testID="copy-referral-status"
      >
        {copied
          ? profile.referralUrl
            ? 'Your link is on the clipboard.'
            : 'Your code is on the clipboard.'
          : 'Copy it to paste anywhere, or share it straight to another app.'}
      </AppText>

      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.md }} testID="referral-stats">
        {profile.clickCount} {profile.clickCount === 1 ? 'visit' : 'visits'} · {profile.stats.referrals}{' '}
        referred · {profile.stats.conversions} converted
        {profile.codeLocked ? ' · this code is now in circulation and cannot be changed' : ''}
      </AppText>
    </Card>
  );
}

/* -------------------------------------------------------------------------- *
 * Earnings
 * -------------------------------------------------------------------------- */

function Earnings({ data, canOpenCommissions }: { data: AffiliateDashboard; canOpenCommissions: boolean }) {
  const router = useRouter();
  const { affiliate, effectiveRateBasisPoints, holdDays, attributionWindowDays } = data;
  const { stats } = affiliate;

  return (
    <>
      <Card testID="affiliate-earnings">
        <AppText variant="heading" accessibilityRole="header">
          Earnings
        </AppText>
        <AppText variant="small" color={colors.muted}>
          {formatRateBasisPoints(effectiveRateBasisPoints)} of the goods value on eligible orders.
        </AppText>
        <Divider />

        <View style={{ gap: spacing.lg }}>
          <Row gap={spacing.lg} align="flex-start">
            <StatTile
              label="Awaiting delivery"
              amount={stats.pendingAmount}
              note="Confirmed once the goods arrive"
              testID="affiliate-stat-pending"
            />
            <StatTile
              label="Approved"
              amount={stats.approvedAmount}
              note={`Clears ${holdDays} days after delivery`}
              testID="affiliate-stat-approved"
            />
          </Row>
          <Row gap={spacing.lg} align="flex-start">
            <StatTile
              label="Cleared"
              amount={stats.payableAmount}
              note="Ready to be paid"
              emphasis
              testID="affiliate-stat-cleared"
            />
            <StatTile label="Paid" amount={stats.paidAmount} note="Settled" testID="affiliate-stat-paid" />
          </Row>
        </View>

        {stats.reversedAmount > 0 ? (
          <>
            <Divider />
            <AppText variant="small" color={colors.muted}>
              {formatMoney(stats.reversedAmount)} was reversed from cancelled or refunded orders.
            </AppText>
          </>
        ) : null}

        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.md }}>
          A referral keeps tracking for {attributionWindowDays} days, and a newer link replaces an
          older one. Commission is calculated on the goods value — not tax or delivery.
        </AppText>
      </Card>

      <Card testID="affiliate-recent-referrals">
        <AppText variant="heading" accessibilityRole="header">
          Recent referrals
        </AppText>
        <Divider />
        {data.recentReferrals.length === 0 ? (
          <InlineEmpty title="No referrals yet" description="Share your link and they will appear here." />
        ) : (
          <View style={{ gap: spacing.md }}>
            {data.recentReferrals.map((referral) => (
              <Row key={referral.id} justify="space-between">
                <View style={{ flex: 1 }}>
                  {/* An opaque suffix, so two rows can be told apart without naming anybody. */}
                  <AppText variant="small">Customer …{referral.customerRef}</AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {formatDate(referral.attributedAt)}
                    {referral.source ? ` · ${referral.source}` : ''}
                  </AppText>
                </View>
                <Badge label={referralLabel(referral.status)} tone={referralTone(referral.status)} />
              </Row>
            ))}
          </View>
        )}
      </Card>

      <Card testID="affiliate-recent-commissions">
        <AppText variant="heading" accessibilityRole="header">
          Recent commissions
        </AppText>
        <Divider />
        {data.recentCommissions.length === 0 ? (
          <InlineEmpty
            title="Nothing earned yet"
            description="A commission appears when a referred order is paid for."
          />
        ) : (
          <View style={{ gap: spacing.sm }}>
            {data.recentCommissions.map((commission) => (
              <Card
                key={commission.id}
                style={{ padding: spacing.md }}
                onPress={
                  canOpenCommissions
                    ? () => router.push(`/affiliate/commission/${commission.id}` as never)
                    : undefined
                }
                accessibilityLabel={`Commission on ${commission.orderNumber ?? 'an order'}, ${formatMoney(
                  commission.netAmount,
                )}, ${commissionLabel(commission.status)}`}
                testID={`recent-commission-${commission.id}`}
              >
                <Row justify="space-between">
                  <View style={{ flex: 1 }}>
                    <AppText variant="smallStrong">{commission.orderNumber ?? '—'}</AppText>
                    <AppText variant="caption" color={colors.muted}>
                      {formatDate(commission.createdAt)}
                    </AppText>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: spacing.xs }}>
                    <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                      {formatMoney(commission.netAmount)}
                    </AppText>
                    <Badge label={commissionLabel(commission.status)} tone={commissionTone(commission.status)} />
                  </View>
                </Row>
              </Card>
            ))}
          </View>
        )}
      </Card>
    </>
  );
}

/** An empty list inside a card: said in place, not as a whole empty screen. */
function InlineEmpty({ title, description }: { title: string; description: string }) {
  return (
    <View style={{ paddingVertical: spacing.sm }}>
      <AppText variant="smallStrong">{title}</AppText>
      <AppText variant="caption" color={colors.muted}>
        {description}
      </AppText>
    </View>
  );
}
