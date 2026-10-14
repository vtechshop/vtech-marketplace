import React, { useEffect, useRef, useState } from 'react';
import { RefreshControl, ScrollView, Share, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Stack, useRouter } from 'expo-router';
import { useAuth } from '../../src/auth/AuthProvider';
import {
  useAffiliateDashboard,
  useAffiliateProfile,
  useRegisterAffiliate,
} from '../../src/features/affiliate/useAffiliate';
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
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Input,
  Loading,
  PageHeader,
  Row,
  colors,
  spacing,
  KeyboardScreen,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  THE AFFILIATE'S HOME — `pages/affiliate/AffiliateDashboard.jsx`
 * ==========================================================================
 *
 * ONE SCREEN, THREE STATES
 * ------------------------
 * Not registered, awaiting approval, and active. `GET /affiliate/me` answers
 * for all three in one call — `isRegistered: false` rather than a 404 — so the
 * screen never has to treat an error as a state.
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

  // Only for an account that has joined: the route needs an affiliate
  // permission, so asking for everybody would be a refusal on every visit.
  const dashboard = useAffiliateDashboard(isRegistered);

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

  if (!isRegistered || !profile.data.affiliate) return <JoinProgramme />;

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

function JoinProgramme() {
  const register = useRegisterAffiliate();
  const [form, setForm] = useState({ displayName: '', website: '', promotionMethod: '' });

  const error = register.error as ApiError | null;
  const serverField = (field: string) =>
    error?.fieldErrors?.find((entry) => entry.field.replace('body.', '') === field)?.message;

  const submit = () => {
    const website = form.website.trim();
    const promotionMethod = form.promotionMethod.trim();
    // Exactly the three fields the server reads. An optional one left empty is
    // not sent; the rate, the code and the status are never the applicant's.
    register.mutate({
      displayName: form.displayName.trim(),
      ...(website ? { website } : {}),
      ...(promotionMethod ? { promotionMethod } : {}),
    });
  };

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: 'Affiliate programme' }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
      >
        <PageHeader
          title="Join the affiliate programme"
          description="Promote listings with your own referral link and earn a commission on orders that come through it. You keep the account you already have — this adds a capability to it."
        />

        {error ? (
          <Alert tone="danger" testID="affiliate-join-error">
            {error.message}
          </Alert>
        ) : null}

        <Card>
          <Input
            label="Display name"
            value={form.displayName}
            onChangeText={(displayName) => setForm((previous) => ({ ...previous, displayName }))}
            maxLength={120}
            hint="How you appear in reports. Not shown to customers."
            error={serverField('displayName')}
            testID="affiliate-display-name"
          />
          <Input
            label="Website or channel"
            value={form.website}
            onChangeText={(website) => setForm((previous) => ({ ...previous, website }))}
            placeholder="https://"
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={300}
            hint="Optional."
            error={serverField('website')}
            testID="affiliate-website"
          />
          <Input
            label="How will you promote?"
            value={form.promotionMethod}
            onChangeText={(promotionMethod) => setForm((previous) => ({ ...previous, promotionMethod }))}
            multiline
            maxLength={1000}
            hint="Optional. Helps the review go faster."
            error={serverField('promotionMethod')}
            testID="affiliate-promotion-method"
          />
          <Button
            title="Apply"
            onPress={submit}
            loading={register.isPending}
            disabled={!form.displayName.trim()}
            testID="affiliate-apply"
          />
        </Card>

        <AppText variant="caption" color={colors.muted}>
          Applications are reviewed by our team. You cannot earn from your own orders.
        </AppText>
      </ScrollView>
    </KeyboardScreen>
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

  /**
   * Which ways out to offer. The website guards these pages on the permission
   * their API routes check, not on the affiliate's status: a suspended
   * affiliate can still read what they were already paid. Hiding a button is
   * presentation only — the server decides every request either way.
   */
  // A session restored without its permission list is not a refusal: offer the
  // way in and let the server answer.
  const may = (permission: string) => user?.permissions?.includes(permission) ?? true;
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
          Your referral link starts working once you are approved. Nothing is tracked until then.
        </Alert>
      ) : null}

      {profile.status === 'SUSPENDED' ? (
        <Alert tone="danger" title="Your account is suspended" testID="affiliate-suspended">
          {`${profile.suspensionReason ?? 'Contact support for details.'} New referrals are not being tracked. Commissions already earned are unaffected.`}
        </Alert>
      ) : null}

      <ReferralCard profile={profile} />

      {dashboard.isPending ? <Loading label="Loading your earnings…" /> : null}

      {dashboardError ? (
        <Alert tone="danger" title="Could not load your earnings" testID="affiliate-earnings-error">
          {`${dashboardError.message}${dashboardError.isRetryable ? ' Pull down to try again.' : ''}`}
        </Alert>
      ) : null}

      {dashboard.data ? (
        <Earnings data={dashboard.data} canOpenCommissions={may(AFFILIATE_PERMISSIONS.commissionRead)} />
      ) : null}
    </ScrollView>
  );
}

/* -------------------------------------------------------------------------- *
 * Referral link
 * -------------------------------------------------------------------------- */

/** How long the button reads "Copied" — the website's two seconds. */
const COPIED_FOR_MS = 2000;

function ReferralCard({ profile }: { profile: AffiliateProfile }) {
  const isActive = profile.status === 'ACTIVE';
  // The link when there is one; the code works on its own when there is not.
  const shareable = profile.referralUrl ?? profile.referralCode;

  /**
   * "Copy" — the website's button (`AffiliateDashboard.jsx` `ReferralCard`).
   *
   * WHAT IS COPIED is `shareable`: the link the server gave, or the code when
   * there is no link. Nothing is put together on the phone.
   *
   * "COPIED" IS SAID ONLY WHEN IT WAS. The clipboard answers whether the text
   * was placed on it; a refusal, or an error, leaves the button reading "Copy"
   * — the code and the link are on screen either way. After two seconds it
   * reads "Copy" again, as on the website.
   */
  const [copied, setCopied] = useState(false);
  const copying = useRef(false);
  const revert = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Leaving the screen within the two seconds must not leave a timer behind.
  useEffect(
    () => () => {
      if (revert.current) clearTimeout(revert.current);
    },
    [],
  );

  const copy = async () => {
    // One tap, one copy: a second tap while the first is being done does nothing.
    if (copying.current) return;
    copying.current = true;

    let placed = false;
    try {
      placed = await Clipboard.setStringAsync(shareable);
    } catch {
      // Clipboard access can be refused; the code is on screen either way.
      placed = false;
    }
    copying.current = false;

    if (revert.current) clearTimeout(revert.current);
    setCopied(placed);
    if (placed) revert.current = setTimeout(() => setCopied(false), COPIED_FOR_MS);
  };

  /**
   * "Share" — the phone's own way to send it somewhere: the system share
   * sheet, with every app the link could go through. Kept beside Copy.
   */
  const share = () => {
    // Dismissing the sheet is not an error, and neither is having nowhere to
    // send it: the code and the link stay on screen either way.
    Share.share({ message: shareable }).catch(() => undefined);
  };

  return (
    <Card testID="affiliate-referral-card">
      <AppText variant="heading" accessibilityRole="header">
        Your referral link
      </AppText>
      <AppText variant="small" color={colors.muted}>
        {isActive
          ? 'Anyone who follows this and signs in is attributed to you.'
          : 'This starts working once your account is approved.'}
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
