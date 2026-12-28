import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { SessionUser } from '../../auth/session';
import type { ApiError } from '../../api/client';
import { AppText, Badge, Button, Skeleton, colors, radius, spacing } from '../../ui';
import { formatMoney } from '../../lib/money';
import { useAdminDashboard } from '../../features/admin/core/useAdminCore';
import { adminOverview } from '../../features/admin/core/overview';
import { ADMIN_GROUPS, ADMIN_SECTIONS, can, sectionShown } from '../../features/admin/permissions';
import { usePlatformFeatures } from '../../features/platform/usePlatformFeatures';
import {
  SELLER_STATUS_TONE,
  sellerStatusLabel,
  useSellerAccess,
  useSellerDashboard,
  type SellerProfile,
} from '../../features/vendor/sellerProfile';
import { useSellerProductCount } from '../../features/vendor/sellerProducts';
import { useLowStock } from '../../features/vendor/sellerInventory';
import { useSellerBalance } from '../../features/vendor/useVendor';
import { useAffiliateDashboard } from '../../features/affiliate/useAffiliate';
import { useReferralShare } from '../../features/affiliate/useReferralShare';
import {
  AFFILIATE_PERMISSIONS,
  affiliateLabel,
  affiliateTone,
  commissionLabel,
  commissionTone,
  formatRateBasisPoints,
} from '../../features/affiliate/affiliateDisplay';
import type { AffiliateProfile } from '../../features/affiliate/types';
import {
  ActionGrid,
  ListGroup,
  ListRow,
  ProfileIcon,
  SectionTitle,
  StatTile,
  WorkspaceButton,
  WorkspaceCard,
  type ActionItem,
  type IconName,
} from './index';

/**
 * ==========================================================================
 *  THE WORKSPACES ON PROFILE — a summary and a way in, never the whole thing
 * ==========================================================================
 *
 * One card per workspace this account holds, each from the request that
 * workspace's own screen makes (one cached read: opening the console after
 * Profile asks nothing again). The account's FIRST workspace — the one it is
 * most likely here for — also gets its shortcuts below the card; any other
 * gets the card alone.
 *
 * Who gets which card is the website's rule, decided by the screen. Showing a
 * card grants nothing: every screen behind it asks the server again.
 */

type Open = (href: string) => void;

/* ========================================================================== *
 * Admin — the console's front door
 * ========================================================================== */

const QUICK_ICONS: Record<string, IconName> = {
  sellers: 'seller',
  products: 'tag',
  orders: 'orders',
  disputes: 'dispute',
  ads: 'ads',
  inventory: 'inventory',
  settlements: 'bank',
  payouts: 'wallet',
};

export function AdminWorkspace({ user, primary, open }: { user: SessionUser; primary: boolean; open: Open }) {
  const dashboard = useAdminDashboard();
  const { data: features } = usePlatformFeatures();
  const [expanded, setExpanded] = useState<string>('marketplace');

  /** The route, if this account may open it — the console's own rule. */
  const reach = (to: string) => {
    const section = ADMIN_SECTIONS.find((entry) => entry.to === to);
    return section && can(user, section.permission) ? to : null;
  };

  const overview = dashboard.data ? adminOverview(dashboard.data, reach) : null;
  const error = dashboard.error as ApiError | null;
  const waiting = overview?.waiting ?? [];
  const title = dashboard.isPending
    ? 'Counting what needs you…'
    : !overview
      ? 'Counts unavailable'
      : waiting.length === 0
        ? 'All queues clear'
        : `${waiting.length} ${waiting.length === 1 ? 'queue needs' : 'queues need'} you`;

  return (
    <View style={{ gap: spacing.lg }}>
      <WorkspaceCard
        variant="console"
        eyebrow="Platform console"
        title={title}
        subtitle={
          dashboard.data ? `Counted live · ${new Date(dashboard.data.generatedAt).toLocaleTimeString()}` : undefined
        }
        testID="profile-admin-card"
        right={
          <Pressable
            onPress={() => void dashboard.refetch()}
            accessibilityRole="button"
            accessibilityLabel="Refresh the counts"
            testID="profile-admin-refresh"
            style={({ pressed }) => [styles.iconButton, { borderColor: colors.primaryDeepLine }, pressed && { opacity: 0.8 }]}
          >
            <ProfileIcon name="refresh" color={colors.onPrimary} />
          </Pressable>
        }
      >
        {dashboard.isPending ? (
          <View style={[styles.raised, { gap: spacing.sm, padding: spacing.md }]} accessibilityLabel="Loading the console">
            <Skeleton width="70%" height={14} />
            <Skeleton width="55%" height={14} />
          </View>
        ) : error ? (
          <View style={[styles.raised, { padding: spacing.md, gap: spacing.sm }]} testID="profile-admin-error">
            <AppText variant="small" color={colors.onPrimary}>
              {error.message}
            </AppText>
            {error.isRetryable ? (
              <Pressable
                onPress={() => void dashboard.refetch()}
                accessibilityRole="button"
                style={styles.inlineAction}
                testID="profile-admin-retry"
              >
                <AppText variant="smallStrong" color={colors.brandBorder}>
                  Try again
                </AppText>
              </Pressable>
            ) : null}
          </View>
        ) : waiting.length > 0 ? (
          <View style={styles.raised}>
            {waiting.map((queue, index) => {
              const body = (
                <>
                  <AppText variant="smallStrong" color={colors.onPrimary} style={{ flex: 1 }}>
                    {queue.label}
                  </AppText>
                  <View style={styles.countPill}>
                    <AppText variant="overline" color={colors.onAccent} style={styles.countPillText}>
                      {String(queue.count)}
                    </AppText>
                  </View>
                  {queue.to ? <ProfileIcon name="chevron" size={16} color={colors.brandBorder} /> : null}
                </>
              );
              const rowStyle = [styles.queueRow, index < waiting.length - 1 && styles.queueDivider];
              return queue.to ? (
                <Pressable
                  key={queue.key}
                  onPress={() => open(queue.to as string)}
                  accessibilityRole="button"
                  accessibilityLabel={`${queue.label}: ${queue.count} waiting`}
                  testID={`profile-admin-queue-${queue.key}`}
                  style={({ pressed }) => [...rowStyle, pressed && { opacity: 0.8 }]}
                >
                  {body}
                </Pressable>
              ) : (
                <View
                  key={queue.key}
                  style={rowStyle}
                  accessible
                  accessibilityLabel={`${queue.label}: ${queue.count} waiting`}
                  testID={`profile-admin-queue-${queue.key}`}
                >
                  {body}
                </View>
              );
            })}
          </View>
        ) : (
          <AppText variant="small" color={colors.brandSurfaceStrong} testID="profile-admin-clear">
            No seller applications, products, disputes, campaigns, affiliate applications or payouts are waiting.
          </AppText>
        )}

        <View style={{ flexDirection: 'row' }}>
          <WorkspaceButton
            title="Open the full console"
            variant="console"
            onPress={() => open('/admin')}
            testID="profile-workspace-ADMIN"
            accessibilityHint="Every console screen you can open"
          />
        </View>
      </WorkspaceCard>

      {primary && overview ? (
        <>
          <View style={{ gap: spacing.sm }} testID="profile-admin-snapshot">
            <SectionTitle
              title="Platform snapshot"
              right={
                <Badge
                  label={`Health ${overview.checks.length - overview.flagged}/${overview.checks.length} clear`}
                  tone={overview.flagged === 0 ? 'success' : 'warning'}
                  testID="profile-admin-health"
                />
              }
            />
            <View style={styles.stats}>
              {overview.kpis.map((kpi) => (
                <StatTile
                  key={kpi.key}
                  label={kpi.label}
                  value={kpi.value}
                  detail={kpi.detail}
                  onPress={kpi.to ? () => open(kpi.to as string) : undefined}
                  testID={`profile-admin-kpi-${kpi.key}`}
                />
              ))}
            </View>
          </View>

          {overview.quickActions.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <SectionTitle title="Quick actions" />
              <ActionGrid
                testID="profile-admin-actions"
                items={overview.quickActions.map((action) => ({
                  key: action.key,
                  label: action.label,
                  icon: QUICK_ICONS[action.key] ?? 'grid',
                  badge: action.waiting,
                  onPress: () => open(action.to),
                  testID: `profile-admin-action-${action.key}`,
                }))}
              />
            </View>
          ) : null}
        </>
      ) : null}

      {primary ? (
        <View style={{ gap: spacing.sm }} testID="profile-admin-sections">
          <SectionTitle title="Console" />
          <ListGroup>
            {ADMIN_GROUPS.filter((group) => group.key !== 'overview').map((group, groupIndex, all) => {
              const sections = ADMIN_SECTIONS.filter(
                (section) => section.group === group.key && sectionShown(user, section, features),
              );
              // A group whose screens are all closed to this account does not appear.
              if (sections.length === 0) return null;
              const isOpen = expanded === group.key;
              return (
                <View key={group.key} style={groupIndex < all.length - 1 ? styles.groupDivider : undefined}>
                  <Pressable
                    onPress={() => setExpanded(isOpen ? '' : group.key)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isOpen }}
                    accessibilityLabel={`${group.label}, ${sections.length} ${sections.length === 1 ? 'screen' : 'screens'}`}
                    testID={`profile-admin-group-${group.key}`}
                    style={({ pressed }) => [styles.groupHead, isOpen && styles.groupHeadOpen, pressed && { opacity: 0.85 }]}
                  >
                    <AppText variant="smallStrong" style={{ flex: 1 }}>
                      {group.label}
                    </AppText>
                    <AppText variant="caption" color={colors.muted} numberOfLines={1} style={{ flexShrink: 1 }}>
                      {isOpen ? `${sections.length} ${sections.length === 1 ? 'screen' : 'screens'}` : sections.map((s) => s.label).join(', ')}
                    </AppText>
                    <ProfileIcon name={isOpen ? 'collapse' : 'expand'} size={18} color={colors.muted} />
                  </Pressable>
                  {isOpen ? (
                    <View style={styles.sectionGrid}>
                      {sections.map((section) => (
                        <Pressable
                          key={section.to}
                          onPress={() => open(section.to)}
                          accessibilityRole="button"
                          accessibilityLabel={section.label}
                          testID={`profile-admin-nav-${section.to.replace('/admin/', '')}`}
                          style={({ pressed }) => [styles.sectionCell, pressed && { backgroundColor: colors.surfaceMuted }]}
                        >
                          <AppText variant="small" style={{ flex: 1 }}>
                            {section.label}
                          </AppText>
                          <ProfileIcon name="chevron" size={16} color={colors.muted} />
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </ListGroup>
        </View>
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * Seller — the seller wing's overview
 * ========================================================================== */

const CHANNELS: Record<string, string> = { B2C: 'Retail', B2B: 'Wholesale' };

export function SellerWorkspace({
  seller,
  mayEarnings,
  primary,
  open,
}: {
  seller: SellerProfile;
  /** The website's Earnings link: `settlement:read:own` and an active seller. */
  mayEarnings: boolean;
  primary: boolean;
  open: Open;
}) {
  const access = useSellerAccess(seller);
  // The server answers these only for a seller who may sell; for any other it is a 403.
  const dashboard = useSellerDashboard(seller.canSell);
  const balance = useSellerBalance(access.payments);
  const products = useSellerProductCount(undefined, access.catalog);
  const live = useSellerProductCount('PUBLISHED', access.catalog);
  const lowStock = useLowStock(access.inventory);

  const actions = dashboard.data?.actionRequired ?? [];
  const channels = (seller.sellingChannels ?? []).map((channel) => CHANNELS[channel] ?? channel).join(' + ');
  const lowStockCount = lowStock.data?.total ?? lowStock.data?.items?.length;

  const manage: ActionItem[] = [
    access.catalog ? { key: 'products', label: 'Products', icon: 'tag' as IconName, onPress: () => open('/vendor/products') } : null,
    access.inventory ? { key: 'inventory', label: 'Inventory', icon: 'inventory' as IconName, onPress: () => open('/vendor/inventory') } : null,
    access.orders ? { key: 'orders', label: 'Orders', icon: 'orders' as IconName, onPress: () => open('/vendor/orders') } : null,
    access.replacements ? { key: 'replacements', label: 'Replacements', icon: 'refresh' as IconName, onPress: () => open('/vendor/replacements') } : null,
    access.quotations ? { key: 'rfqs', label: 'Quotation requests', icon: 'quote' as IconName, onPress: () => open('/vendor/rfqs') } : null,
    access.quotations ? { key: 'disputes', label: 'Disputes', icon: 'dispute' as IconName, onPress: () => open('/vendor/disputes') } : null,
    access.ads ? { key: 'ads', label: 'Advertising', icon: 'ads' as IconName, onPress: () => open('/vendor/campaigns') } : null,
    mayEarnings ? { key: 'earnings', label: 'Earnings', icon: 'bank' as IconName, onPress: () => open('/vendor/settlements') } : null,
    { key: 'alerts', label: 'Seller alerts', icon: 'bell' as IconName, onPress: () => open('/notifications?scope=vendor') },
  ]
    .filter((item): item is ActionItem => item !== null)
    .map((item) => ({ ...item, testID: `profile-seller-action-${item.key}` }));

  return (
    <View style={{ gap: spacing.lg }}>
      <WorkspaceCard variant="light" eyebrow="Seller workspace" title={seller.businessName} testID="profile-seller-card">
        <View style={styles.badgeRow}>
          <Badge label={sellerStatusLabel(seller.status)} tone={SELLER_STATUS_TONE[seller.status] ?? 'neutral'} testID="profile-seller-status" />
          {channels ? <Badge label={channels} /> : null}
        </View>

        {actions.length > 0 ? (
          <Pressable
            onPress={() => open('/vendor/onboarding')}
            accessibilityRole="button"
            accessibilityLabel={`Action required: ${actions[0].label}. Resolve`}
            testID="profile-seller-action-required"
            style={({ pressed }) => [styles.warningRow, pressed && { opacity: 0.85 }]}
          >
            <ProfileIcon name="warning" size={18} color={colors.warning} />
            <AppText variant="smallStrong" color={colors.warning} style={{ flex: 1 }} numberOfLines={2}>
              {actions[0].label}
              {actions.length > 1 ? ` · +${actions.length - 1} more` : ''}
            </AppText>
            <AppText variant="smallStrong" color={colors.warning}>
              Resolve
            </AppText>
          </Pressable>
        ) : null}

        {access.payments || mayEarnings ? (
          <View style={styles.balanceRow}>
            {access.payments ? (
              <View style={{ flex: 1, gap: 2 }} testID="profile-seller-balance">
                <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                  Available to pay out
                </AppText>
                {balance.isPending ? (
                  <Skeleton width={110} height={26} />
                ) : balance.isError ? (
                  <AppText variant="smallStrong" color={colors.muted}>
                    Unavailable right now
                  </AppText>
                ) : (
                  <AppText variant="title" style={{ fontVariant: ['tabular-nums'] }} testID="profile-seller-balance-amount">
                    {formatMoney(balance.data?.balance?.available ?? 0)}
                  </AppText>
                )}
              </View>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            {mayEarnings ? (
              <Button
                title="Earnings"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => open('/vendor/settlements')}
                testID="profile-seller-earnings"
              />
            ) : null}
          </View>
        ) : null}

        {primary && (access.catalog || access.inventory) ? (
          <View style={styles.stats}>
            {access.catalog ? (
              <>
                <StatTile label="Products" value={products.data} pending={products.isPending} failed={products.isError} onPress={() => open('/vendor/products')} testID="profile-seller-kpi-products" />
                <StatTile label="Live" value={live.data} pending={live.isPending} failed={live.isError} onPress={() => open('/vendor/products')} testID="profile-seller-kpi-live" />
              </>
            ) : null}
            {access.inventory ? (
              <StatTile
                label="Low stock"
                value={lowStockCount}
                emphasis="warning"
                pending={lowStock.isPending}
                failed={lowStock.isError}
                onPress={() => open('/vendor/inventory')}
                testID="profile-seller-kpi-low-stock"
              />
            ) : null}
          </View>
        ) : null}

        <View style={styles.buttonRow}>
          {access.catalog ? (
            <WorkspaceButton title="Add product" icon="add" variant="light" onPress={() => open('/vendor/product/new')} testID="profile-seller-add-product" />
          ) : null}
          <WorkspaceButton
            title="Seller console"
            kind={access.catalog ? 'outline' : 'solid'}
            variant="light"
            onPress={() => open('/vendor')}
            testID="profile-workspace-VENDOR"
          />
        </View>
      </WorkspaceCard>

      {primary ? (
        <View style={{ gap: spacing.sm }}>
          <SectionTitle title="Manage" />
          <ActionGrid items={manage} columns={4} testID="profile-seller-actions" />
        </View>
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * Business buyer — procurement
 * ========================================================================== */

const RFQ_COUNTS = [
  { view: 'action', label: 'Action required' },
  { view: 'waiting', label: 'Waiting' },
  { view: 'negotiating', label: 'Negotiating' },
  { view: 'accepted', label: 'Accepted' },
] as const;

export function ProcurementWorkspace({
  summary,
  primary,
  open,
}: {
  summary: { data?: Record<string, number> | undefined; isPending: boolean; isError: boolean };
  primary: boolean;
  open: Open;
}) {
  const action = summary.data?.action ?? 0;
  const title = summary.isPending
    ? 'Counting your requests…'
    : summary.isError
      ? 'Request counts unavailable'
      : action > 0
        ? `${action} ${action === 1 ? 'request needs' : 'requests need'} your action`
        : 'Nothing needs your action';

  const shortcuts: ActionItem[] = ([
    { key: 'rfqs', label: 'RFQs & quotations', icon: 'quote', onPress: () => open('/b2b/rfqs'), badge: action },
    { key: 'compare', label: 'Compare', icon: 'compare', onPress: () => open('/b2b/compare') },
    { key: 'quotations', label: 'Quotations', icon: 'quote', onPress: () => open('/b2b/quotations') },
    { key: 'orders', label: 'Wholesale orders', icon: 'truck', onPress: () => open('/b2b/orders') },
    { key: 'messages', label: 'Messages', icon: 'chat', onPress: () => open('/b2b/conversations') },
    { key: 'disputes', label: 'Disputes', icon: 'dispute', onPress: () => open('/b2b/disputes') },
  ] as ActionItem[]).map((item) => ({ ...item, testID: `profile-b2b-action-${item.key}` }));

  return (
    <View style={{ gap: spacing.lg }}>
      <WorkspaceCard
        variant="trade"
        eyebrow="Procurement"
        title={title}
        testID="profile-b2b-card"
        right={
          action > 0 ? (
            <Badge label={action > 99 ? '99+' : String(action)} tone="accent" testID="profile-workspace-B2B_BUYER-count" />
          ) : null
        }
      >
        <View style={styles.countGrid}>
          {RFQ_COUNTS.map(({ view, label }) => {
            const value = summary.data?.[view];
            const urgent = view === 'action' && (value ?? 0) > 0;
            return (
              <Pressable
                key={view}
                onPress={() => open(`/b2b/rfqs?view=${view}`)}
                accessibilityRole="button"
                accessibilityLabel={`${label}: ${value ?? 0}`}
                testID={`profile-b2b-count-${view}`}
                style={({ pressed }) => [styles.countCell, urgent && { backgroundColor: colors.accent }, pressed && { opacity: 0.85 }]}
              >
                <AppText variant="title" color={urgent ? colors.onAccent : colors.onPrimary} style={{ fontVariant: ['tabular-nums'] }}>
                  {summary.isPending ? '…' : summary.isError ? '—' : String(value ?? 0)}
                </AppText>
                <AppText variant="caption" color={urgent ? colors.onAccent : colors.tradeSurface} numberOfLines={2} style={{ textAlign: 'center' }}>
                  {label}
                </AppText>
              </Pressable>
            );
          })}
        </View>
        <View style={styles.buttonRow}>
          <WorkspaceButton title="Request a quote" variant="trade" onPress={() => open('/b2b/rfq/new')} testID="profile-b2b-request-quote" />
          <WorkspaceButton
            title="Wholesale home"
            kind="outline"
            variant="trade"
            onPress={() => open('/b2b')}
            testID="profile-workspace-B2B_BUYER"
            // The website's Procurement entry says how many wait on the buyer; so does this.
            accessibilityLabel={
              action > 0 ? `Wholesale, ${action} ${action === 1 ? 'request needs' : 'requests need'} your action` : 'Wholesale home'
            }
          />
        </View>
      </WorkspaceCard>

      {primary ? (
        <View style={{ gap: spacing.sm }}>
          <SectionTitle title="Wholesale" />
          <ActionGrid items={shortcuts} columns={3} tint="trade" testID="profile-b2b-actions" />
        </View>
      ) : null}
    </View>
  );
}

/* ========================================================================== *
 * Affiliate — earnings and the link
 * ========================================================================== */

export function AffiliateWorkspace({
  user,
  profile,
  primary,
  open,
}: {
  user: SessionUser;
  profile: AffiliateProfile;
  primary: boolean;
  open: Open;
}) {
  const dashboard = useAffiliateDashboard(true);
  const { copied, copy, share } = useReferralShare(profile);
  const stats = dashboard.data?.affiliate?.stats;
  const error = dashboard.error as ApiError | null;
  // A session restored without its permission list is not a refusal: offer the way in.
  const may = (permission: string) => user.permissions?.includes(permission) ?? true;
  const recent = (dashboard.data?.recentCommissions ?? []).slice(0, 3);

  const shortcuts: ActionItem[] = [
    may(AFFILIATE_PERMISSIONS.commissionRead)
      ? { key: 'commissions', label: 'Commissions', icon: 'percent' as IconName, onPress: () => open('/affiliate/commissions') }
      : null,
    may(AFFILIATE_PERMISSIONS.payoutRead)
      ? { key: 'payouts', label: 'Payouts', icon: 'wallet' as IconName, onPress: () => open('/affiliate/payouts') }
      : null,
    { key: 'alerts', label: 'Affiliate alerts', icon: 'bell' as IconName, onPress: () => open('/notifications?scope=affiliate') },
  ]
    .filter((item): item is ActionItem => item !== null)
    .map((item) => ({ ...item, testID: `profile-affiliate-action-${item.key}` }));

  return (
    <View style={{ gap: spacing.lg }}>
      <WorkspaceCard
        variant="light"
        eyebrow="Affiliate workspace"
        title={dashboard.isPending ? 'Counting your earnings…' : stats ? formatMoney(stats.payableAmount) : 'Earnings unavailable'}
        subtitle={
          stats
            ? `Cleared to pay${dashboard.data?.effectiveRateBasisPoints != null ? ` · ${formatRateBasisPoints(dashboard.data.effectiveRateBasisPoints)} commission` : ''}`
            : undefined
        }
        testID="profile-affiliate-card"
        right={<Badge label={affiliateLabel(profile.status)} tone={affiliateTone(profile.status)} testID="profile-affiliate-status" />}
      >
        {error ? (
          <AppText variant="small" color={colors.danger} testID="profile-affiliate-error">
            {error.message}
          </AppText>
        ) : null}

        {stats ? (
          <View style={styles.moneyRow}>
            {[
              { key: 'pending', label: 'Awaiting delivery', amount: stats.pendingAmount },
              { key: 'approved', label: 'Approved', amount: stats.approvedAmount },
              { key: 'paid', label: 'Paid', amount: stats.paidAmount },
            ].map((money, index) => (
              <View key={money.key} style={[styles.moneyCell, index < 2 && styles.moneyDivider]} testID={`profile-affiliate-${money.key}`}>
                <AppText variant="caption" color={colors.muted} numberOfLines={1}>
                  {money.label}
                </AppText>
                <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatMoney(money.amount)}
                </AppText>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.referral} testID="profile-affiliate-referral">
          <View style={styles.referralHead}>
            <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
              Referral code
            </AppText>
            <AppText variant="smallStrong" selectable style={{ letterSpacing: 1 }} testID="profile-referral-code">
              {profile.referralCode}
            </AppText>
          </View>
          {profile.referralUrl ? (
            <View style={styles.linkBox}>
              <AppText variant="caption" color={colors.inkSoft} numberOfLines={1} selectable testID="profile-referral-link">
                {profile.referralUrl}
              </AppText>
            </View>
          ) : null}
          <View style={styles.buttonRow}>
            <WorkspaceButton
              title={copied ? 'Copied' : profile.referralUrl ? 'Copy link' : 'Copy code'}
              icon="copy"
              variant="light"
              onPress={() => void copy()}
              testID="profile-copy-referral"
            />
            <WorkspaceButton title="Share" icon="share" kind="outline" variant="light" onPress={share} testID="profile-share-referral" />
          </View>
          <AppText variant="caption" color={colors.inkSoft} accessibilityLiveRegion="polite" testID="profile-referral-stats">
            {copied
              ? profile.referralUrl
                ? 'Your link is on the clipboard.'
                : 'Your code is on the clipboard.'
              : `${profile.clickCount} ${profile.clickCount === 1 ? 'visit' : 'visits'} · ${profile.stats.referrals} referred · ${profile.stats.conversions} converted`}
          </AppText>
        </View>

        <View style={{ flexDirection: 'row' }}>
          <WorkspaceButton title="Affiliate workspace" kind="outline" variant="light" onPress={() => open('/affiliate')} testID="profile-workspace-AFFILIATE" />
        </View>
      </WorkspaceCard>

      {primary ? (
        <>
          <ActionGrid items={shortcuts} columns={3} tint="accent" testID="profile-affiliate-actions" />
          {recent.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <SectionTitle
                title="Recent commissions"
                actionLabel={may(AFFILIATE_PERMISSIONS.commissionRead) ? 'All' : undefined}
                onAction={() => open('/affiliate/commissions')}
                testID="profile-affiliate-commissions-all"
              />
              <ListGroup>
                {recent.map((commission, index) => (
                  <Pressable
                    key={commission.id}
                    onPress={() => open(`/affiliate/commission/${commission.id}`)}
                    accessibilityRole="button"
                    accessibilityLabel={`Commission on ${commission.orderNumber ?? 'an order'}, ${formatMoney(commission.netAmount)}, ${commissionLabel(commission.status)}`}
                    testID={`profile-commission-${commission.id}`}
                    style={({ pressed }) => [styles.commissionRow, index < recent.length - 1 && styles.groupDivider, pressed && { backgroundColor: colors.surfaceMuted }]}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <AppText variant="smallStrong" numberOfLines={1}>
                        {commission.orderNumber ?? '—'}
                      </AppText>
                      <AppText variant="caption" color={colors.muted}>
                        {formatMoney(commission.netAmount)}
                      </AppText>
                    </View>
                    <Badge label={commissionLabel(commission.status)} tone={commissionTone(commission.status)} />
                  </Pressable>
                ))}
              </ListGroup>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** A plain list row reused by the Profile screen's own groups. */
export { ListRow };

const styles = StyleSheet.create({
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  raised: { backgroundColor: colors.primaryDeepRaised, borderRadius: radius.md, overflow: 'hidden' },
  queueRow: { minHeight: 48, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  queueDivider: { borderBottomWidth: 1, borderBottomColor: colors.primaryDeepLine },
  countPill: {
    minWidth: 26,
    height: 22,
    paddingHorizontal: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countPillText: { fontSize: 12, lineHeight: 14, letterSpacing: 0 },
  inlineAction: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  groupHead: { minHeight: 52, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  groupHeadOpen: { backgroundColor: colors.surfaceMuted },
  groupDivider: { borderBottomWidth: 1, borderBottomColor: colors.border },
  sectionGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  sectionCell: {
    width: '50%',
    minHeight: 48,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: colors.surfaceSunken,
  },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  warningRow: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    backgroundColor: colors.warningSurface,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  balanceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  buttonRow: { flexDirection: 'row', gap: spacing.sm },
  countGrid: { flexDirection: 'row', gap: 6 },
  countCell: {
    flex: 1,
    minHeight: 68,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: radius.md,
    backgroundColor: colors.tradeRaised,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  moneyRow: { flexDirection: 'row', borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.surfaceSunken },
  moneyCell: { flex: 1, paddingVertical: spacing.sm, paddingHorizontal: 6, gap: 2 },
  moneyDivider: { borderRightWidth: 1, borderRightColor: colors.surfaceSunken },
  referral: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  referralHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.sm },
  linkBox: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    justifyContent: 'center',
  },
  commissionRow: { minHeight: 56, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
