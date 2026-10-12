import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  QueryError,
  SkeletonRows,
} from '../../src/components/admin';
import { useAuth } from '../../src/auth/AuthProvider';
import { useAdminDashboard } from '../../src/features/admin/core/useAdminCore';
import type { AdminSummary } from '../../src/features/admin/core/types';
import {
  ADMIN_GROUPS,
  ADMIN_SECTIONS,
  PERMISSIONS,
  can,
} from '../../src/features/admin/permissions';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  Row,
  colors,
  radius,
  roleLabel,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  THE PLATFORM CONSOLE — `pages/admin/AdminDashboard.jsx`
 * ==========================================================================
 *
 * A command centre, read top to bottom:
 *
 *   What needs me?         the six review queues, then the health checks
 *   What is the platform?  the headline totals
 *   Where do I go?         quick actions, and every console screen
 *   What is happening?     orders, catalogue, trade, people, growth
 *   Where is the money?    the ledger, as the stages money moves through
 *
 * EVERY FIGURE IS ONE THE SUMMARY ALREADY RETURNS. One request,
 * `GET /admin/dashboard`. Nothing is invented: no chart, growth rate or
 * forecast, because the endpoint reports none. The health checks and the
 * proportion bars are the endpoint's own counts restated.
 *
 * SELLER AND AFFILIATE MONEY ARE NEVER ADDED TOGETHER — separate ledgers,
 * separate payouts; a combined "total owed" would be a number with no
 * operation behind it.
 *
 * LINKS FOLLOW THE CONSOLE'S OWN GATES. A link appears only where the account
 * holds the permission that screen's endpoints require (`permissions.ts`), so
 * this page never offers a destination that answers 403.
 */

type Tone = 'warning' | 'danger' | 'success' | 'brand';
type Go = (to: string) => void;

function toneColor(tone: Tone | undefined, count: number): string {
  if (count === 0) return colors.muted;
  if (tone === 'danger') return colors.danger;
  if (tone === 'warning') return colors.warning;
  return colors.ink;
}

/** "2 out of stock · 1 suspended", skipping zeros. Only the endpoint's counts. */
function joinCounts(parts: [number | undefined, string, string?][]): string {
  return parts
    .filter(([count]) => (count ?? 0) > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : (many ?? one)}`)
    .join(' · ');
}

/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

function SectionHeading({ title, hint }: { title: string; hint?: string }) {
  return (
    <Row justify="space-between" align="flex-end">
      <AppText
        variant="overline"
        color={colors.inkSoft}
        accessibilityRole="header"
        style={{ textTransform: 'uppercase' }}
      >
        {title}
      </AppText>
      {hint ? (
        <AppText variant="caption" color={colors.muted}>
          {hint}
        </AppText>
      ) : null}
    </Row>
  );
}

/** A row that is a link when the account may open its destination, and plain text when it may not. */
function LinkRow({
  to,
  go,
  children,
  accessibilityLabel,
  testID,
}: {
  to: string | null;
  go: Go;
  children: React.ReactNode;
  accessibilityLabel: string;
  testID?: string;
}) {
  if (!to) {
    return (
      <View style={styles.linkRow} testID={testID} accessible accessibilityLabel={accessibilityLabel}>
        {children}
      </View>
    );
  }

  return (
    <Pressable
      testID={testID}
      onPress={() => go(to)}
      accessibilityRole="link"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.linkRow, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      {children}
      <AppText variant="bodyStrong" color={colors.muted}>
        ›
      </AppText>
    </Pressable>
  );
}

/** Two real counts drawn as a share — or, with nothing to divide, a sentence saying so. */
function ShareBar({
  label,
  part,
  whole,
  noun,
  rest,
}: {
  label: string;
  part: number;
  whole: number;
  noun: string;
  rest?: string;
}) {
  const share = whole > 0 ? Math.round((part / whole) * 100) : 0;

  return (
    <View style={{ gap: 6 }}>
      <Row justify="space-between" align="flex-end">
        <AppText variant="caption" color={colors.inkSoft} style={{ fontWeight: '600' }}>
          {label}
        </AppText>
        <AppText variant="caption" color={colors.muted} style={{ flexShrink: 1, textAlign: 'right' }}>
          {whole > 0 ? `${part} of ${whole} ${noun}${rest ? ` · ${rest}` : ''}` : `No ${noun} yet`}
        </AppText>
      </Row>
      <View style={styles.barTrack} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={[styles.barFill, { width: `${share}%` }]} />
      </View>
    </View>
  );
}

/** Counts that are stages of one flow, in order. */
function Stages({
  label,
  stages,
}: {
  label: string;
  stages: { label: string; value: number | undefined; tone?: Tone }[];
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
        {label}
      </AppText>
      <View style={styles.stages}>
        {stages.map((stage, index) => {
          const value = stage.value ?? 0;
          const lit = value > 0;
          const tint =
            lit && stage.tone === 'warning'
              ? colors.warningSurface
              : lit && stage.tone === 'brand'
                ? colors.brandSurface
                : lit && stage.tone === 'success'
                  ? colors.successSurface
                  : colors.surface;

          return (
            <View
              key={stage.label}
              style={[styles.stage, index > 0 && styles.stageDivider, { backgroundColor: tint }]}
              accessible
              accessibilityLabel={`${stage.label}: ${value}`}
            >
              <AppText variant="title" color={lit ? colors.ink : colors.muted} style={styles.figure}>
                {String(value)}
              </AppText>
              <AppText variant="caption" color={colors.inkSoft}>
                {stage.label}
              </AppText>
            </View>
          );
        })}
      </View>
    </View>
  );
}

type CountRow = [label: string, value: number | undefined, tone?: Tone];

/** Label/value rows under a small heading. A non-zero problem count takes its tone; a zero stays muted. */
function RowGroup({ title, rows }: { title: string; rows: CountRow[] }) {
  return (
    <View>
      <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase', marginBottom: 2 }}>
        {title}
      </AppText>
      {rows.map(([label, value, tone]) => {
        const count = value ?? 0;
        return (
          <Row key={label} justify="space-between" style={styles.countRow}>
            <AppText variant="small" color={colors.inkSoft} style={{ flex: 1 }}>
              {label}
            </AppText>
            <AppText variant="smallStrong" color={toneColor(tone, count)} style={styles.figure}>
              {String(count)}
            </AppText>
          </Row>
        );
      })}
    </View>
  );
}

function OpsPanel({
  title,
  aside,
  links,
  go,
  children,
  testID,
}: {
  title: string;
  aside?: string;
  links: ({ to: string; label: string } | null)[];
  go: Go;
  children: React.ReactNode;
  testID: string;
}) {
  const shown = links.filter((link): link is { to: string; label: string } => Boolean(link));

  return (
    <Card style={{ gap: spacing.md }} testID={testID}>
      <Row justify="space-between" align="flex-start">
        <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </AppText>
        {aside ? (
          <AppText variant="small" color={colors.muted}>
            {aside}
          </AppText>
        ) : null}
      </Row>
      {children}
      {shown.length > 0 ? (
        <Row gap={spacing.lg} style={{ flexWrap: 'wrap' }}>
          {shown.map((link) => (
            <Pressable
              key={link.to}
              onPress={() => go(link.to)}
              hitSlop={10}
              accessibilityRole="link"
              accessibilityLabel={link.label}
              testID={`${testID}-link-${link.to.replace('/admin/', '')}`}
            >
              <AppText variant="smallStrong" color={colors.primary}>
                {link.label} →
              </AppText>
            </Pressable>
          ))}
        </Row>
      ) : null}
    </Card>
  );
}

/** Amounts in the order money moves, then any outside the flow. */
function MoneyFlow({
  title,
  to,
  linkLabel,
  go,
  steps,
  after = [],
}: {
  title: string;
  to: string | null;
  linkLabel: string;
  go: Go;
  steps: [label: string, amount: number | undefined, hint?: string][];
  after?: [label: string, amount: number | undefined, danger?: boolean][];
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      <Row justify="space-between">
        <AppText variant="smallStrong" accessibilityRole="header" style={{ flex: 1 }}>
          {title}
        </AppText>
        {to ? (
          <Pressable onPress={() => go(to)} hitSlop={10} accessibilityRole="link" accessibilityLabel={linkLabel}>
            <AppText variant="smallStrong" color={colors.primary}>
              {linkLabel} →
            </AppText>
          </Pressable>
        ) : null}
      </Row>

      {steps.map(([label, amount, hint]) => (
        <Row key={label} justify="space-between" align="flex-start" gap={spacing.md}>
          <View
            style={[styles.dot, (amount ?? 0) > 0 && { backgroundColor: colors.primary, borderColor: colors.primary }]}
          />
          <View style={{ flex: 1 }}>
            <AppText variant="small" color={colors.inkSoft}>
              {label}
            </AppText>
            {hint ? (
              <AppText variant="caption" color={colors.muted}>
                {hint}
              </AppText>
            ) : null}
          </View>
          <AppText
            variant="smallStrong"
            color={(amount ?? 0) > 0 ? colors.ink : colors.muted}
            style={styles.figure}
          >
            {formatMoney(amount ?? 0)}
          </AppText>
        </Row>
      ))}

      {after.map(([label, amount, danger]) => (
        <Row key={label} justify="space-between" style={styles.countRow}>
          <AppText variant="small" color={colors.inkSoft} style={{ flex: 1 }}>
            {label}
          </AppText>
          <AppText
            variant="smallStrong"
            color={danger ? colors.danger : (amount ?? 0) > 0 ? colors.ink : colors.muted}
            style={styles.figure}
          >
            {formatMoney(amount ?? 0)}
          </AppText>
        </Row>
      ))}
    </View>
  );
}

/* ========================================================================== *
 * The figures
 * ========================================================================== */

function Summary({ summary, reach, go }: { summary: AdminSummary; reach: (to: string) => string | null; go: Go }) {
  const { people, catalogue, commerce, procurement, growth, finance, actionRequired } = summary;

  /**
   * The queues. `to` may be null on purpose: a queue this account cannot open
   * still belongs here — the number is the point — but it is not a link.
   */
  const queues = [
    { key: 'sellers', label: 'Seller applications', count: actionRequired.sellers, to: reach('/admin/sellers'), description: 'Awaiting verification review' },
    { key: 'products', label: 'Products', count: actionRequired.products, to: reach('/admin/products'), description: 'Submitted and awaiting approval' },
    { key: 'disputes', label: 'Disputes', count: actionRequired.disputes, to: reach('/admin/disputes'), description: 'Open cases with no decision yet' },
    { key: 'campaigns', label: 'Sponsored campaigns', count: actionRequired.campaigns, to: reach('/admin/ads'), description: 'Submitted for moderation' },
    { key: 'affiliates', label: 'Affiliate applications', count: actionRequired.affiliates, to: reach('/admin/affiliates'), description: 'Awaiting a decision' },
    { key: 'payouts', label: 'Payouts', count: actionRequired.payouts ?? 0, to: reach('/admin/reconciliation'), description: 'Outcome unknown — money is held' },
  ];
  const waiting = queues.filter((queue) => queue.count > 0);
  const clear = waiting.length === 0;

  const checks = [
    {
      key: 'catalogue',
      label: 'Catalogue',
      issues: (catalogue.outOfStockProducts ?? 0) + (catalogue.suspendedProducts ?? 0),
      issueText: joinCounts([
        [catalogue.outOfStockProducts, 'out of stock'],
        [catalogue.suspendedProducts, 'suspended'],
      ]),
      okText: 'Every listing in stock, none suspended',
      to: reach('/admin/inventory') ?? reach('/admin/products'),
    },
    {
      key: 'orders',
      label: 'Order exceptions',
      issues: (commerce.refundRequested ?? 0) + (commerce.failedPayments ?? 0),
      issueText: joinCounts([
        [commerce.refundRequested, 'refund requested', 'refunds requested'],
        [commerce.failedPayments, 'failed payment', 'failed payments'],
      ]),
      okText: 'No refund requests or failed payments',
      to: reach('/admin/orders'),
    },
    {
      key: 'accounts',
      label: 'Accounts',
      issues: (people.suspendedUsers ?? 0) + (people.suspendedSellers ?? 0),
      issueText: joinCounts([
        [people.suspendedUsers, 'suspended user', 'suspended users'],
        [people.suspendedSellers, 'suspended seller', 'suspended sellers'],
      ]),
      okText: 'No suspended users or sellers',
      to: reach('/admin/users'),
    },
    {
      key: 'disputes',
      label: 'Disputes',
      issues: (procurement.openDisputes ?? 0) + (procurement.disputesUnderReview ?? 0),
      issueText: joinCounts([
        [procurement.openDisputes, 'open'],
        [procurement.disputesUnderReview, 'under review'],
      ]),
      okText: 'No open or in-review disputes',
      to: reach('/admin/disputes'),
    },
  ];
  const flagged = checks.filter((check) => check.issues > 0).length;

  const kpis = [
    { key: 'users', label: 'Users', value: people.users, detail: `${people.activeUsers ?? 0} active`, to: reach('/admin/users') },
    { key: 'sellers', label: 'Sellers', value: people.sellers, detail: `${people.approvedSellers ?? 0} approved`, to: reach('/admin/sellers') },
    { key: 'products', label: 'Products', value: catalogue.products, detail: `${catalogue.publishedProducts ?? 0} published`, to: reach('/admin/products') },
    { key: 'orders', label: 'Orders', value: commerce.orders, detail: `${commerce.b2cOrders ?? 0} retail · ${commerce.b2bOrders ?? 0} wholesale`, to: reach('/admin/orders') },
    { key: 'affiliates', label: 'Affiliates', value: growth.affiliates, detail: `${growth.activeAffiliates ?? 0} active`, to: null },
    { key: 'campaigns', label: 'Campaigns', value: growth.campaigns, detail: `${growth.activeCampaigns ?? 0} running`, to: reach('/admin/ads') },
  ];

  const quickActions = [
    { to: reach('/admin/sellers'), label: 'Review sellers', waiting: actionRequired.sellers },
    { to: reach('/admin/products'), label: 'Review products', waiting: actionRequired.products },
    { to: reach('/admin/orders'), label: 'View orders', waiting: 0 },
    { to: reach('/admin/disputes'), label: 'Check disputes', waiting: actionRequired.disputes },
    { to: reach('/admin/ads'), label: 'Manage ads', waiting: actionRequired.campaigns },
    { to: reach('/admin/inventory'), label: 'Inventory', waiting: 0 },
    { to: reach('/admin/settlements'), label: 'Settlement', waiting: 0 },
    { to: reach('/admin/payouts'), label: 'Payouts', waiting: 0 },
  ].filter((action): action is { to: string; label: string; waiting: number } => Boolean(action.to));

  const link = (to: string, label: string) => (reach(to) ? { to, label } : null);

  return (
    <>
      {/* --- What needs me ------------------------------------------------- */}
      <Card style={{ gap: spacing.md, borderColor: clear ? colors.border : colors.warningBorder }} testID="admin-attention">
        <View style={{ gap: spacing.xs }}>
          <AppText variant="heading" accessibilityRole="header">
            Needs attention
          </AppText>
          <AppText variant="small" color={colors.muted}>
            Everything important that currently needs review.
          </AppText>
          <Badge
            tone={clear ? 'success' : 'warning'}
            label={
              clear
                ? 'All queues clear'
                : `${waiting.length} ${waiting.length === 1 ? 'queue has' : 'queues have'} work waiting`
            }
            testID="admin-attention-status"
          />
        </View>

        {clear ? (
          <AppText variant="small" color={colors.inkSoft}>
            <AppText variant="smallStrong">Everything is clear.</AppText> No seller applications, products,
            disputes, campaigns, affiliate applications or payouts currently require action.
          </AppText>
        ) : null}

        <View>
          {queues.map((queue) => {
            const isWaiting = queue.count > 0;
            return (
              <LinkRow
                key={queue.key}
                to={queue.to}
                go={go}
                testID={`admin-queue-${queue.key}`}
                accessibilityLabel={`${queue.label}: ${queue.count}, ${isWaiting ? 'waiting' : 'clear'}. ${queue.description}`}
              >
                <View style={{ flex: 1 }}>
                  <AppText variant="smallStrong">{queue.label}</AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {queue.description}
                  </AppText>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <AppText
                    variant="title"
                    color={isWaiting ? colors.ink : colors.muted}
                    style={styles.figure}
                    testID={`admin-queue-${queue.key}-count`}
                  >
                    {String(queue.count)}
                  </AppText>
                  <AppText variant="overline" color={isWaiting ? colors.warning : colors.success}>
                    {isWaiting ? 'Waiting' : 'Clear'}
                  </AppText>
                </View>
              </LinkRow>
            );
          })}
        </View>
      </Card>

      {/* --- Health: the endpoint's own problem counts. No score, no threshold. --- */}
      <Card style={{ gap: spacing.md }} testID="admin-health">
        <Row justify="space-between" align="flex-start">
          <View style={{ flex: 1 }}>
            <AppText variant="heading" accessibilityRole="header">
              Platform health
            </AppText>
            <AppText variant="small" color={colors.muted}>
              Problem counts across the marketplace.
            </AppText>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <AppText variant="title" style={styles.figure}>
              {`${checks.length - flagged}/${checks.length}`}
            </AppText>
            <AppText variant="overline" color={colors.muted}>
              checks clear
            </AppText>
          </View>
        </Row>

        <View>
          {checks.map((check) => {
            const ok = check.issues === 0;
            return (
              <LinkRow
                key={check.key}
                to={check.to}
                go={go}
                testID={`admin-health-${check.key}`}
                accessibilityLabel={`${check.label}: ${ok ? check.okText : check.issueText}`}
              >
                <View style={[styles.healthMark, { backgroundColor: ok ? colors.successSurface : colors.warningSurface }]}>
                  <AppText variant="smallStrong" color={ok ? colors.success : colors.warning}>
                    {ok ? '✓' : '!'}
                  </AppText>
                </View>
                <View style={{ flex: 1 }}>
                  <AppText variant="smallStrong">{check.label}</AppText>
                  <AppText variant="caption" color={ok ? colors.muted : colors.warning}>
                    {ok ? check.okText : check.issueText}
                  </AppText>
                </View>
              </LinkRow>
            );
          })}
        </View>

        <ShareBar
          label="Catalogue published"
          part={catalogue.publishedProducts ?? 0}
          whole={catalogue.products ?? 0}
          noun="products"
        />
      </Card>

      {/* --- The platform, in six numbers --------------------------------- */}
      <View style={{ gap: spacing.sm }}>
        <SectionHeading title="Platform snapshot" hint="Totals to date" />
        <View style={styles.kpiGrid}>
          {kpis.map((item) => {
            const body = (
              <>
                <AppText variant="overline" color={colors.brandBorder} style={{ textTransform: 'uppercase' }}>
                  {item.label}
                  {item.to ? '  ›' : ''}
                </AppText>
                <AppText variant="display" color={colors.onPrimary} style={styles.figure} testID={`admin-kpi-${item.key}-value`}>
                  {String(item.value ?? 0)}
                </AppText>
                <AppText variant="caption" color={colors.brandSurfaceStrong}>
                  {item.detail}
                </AppText>
              </>
            );

            return item.to ? (
              <Pressable
                key={item.key}
                onPress={() => go(item.to!)}
                accessibilityRole="link"
                accessibilityLabel={`${item.label}: ${item.value ?? 0}, ${item.detail}`}
                style={({ pressed }) => [styles.kpi, pressed && { opacity: 0.9 }]}
                testID={`admin-kpi-${item.key}`}
              >
                {body}
              </Pressable>
            ) : (
              <View
                key={item.key}
                style={styles.kpi}
                accessible
                accessibilityLabel={`${item.label}: ${item.value ?? 0}, ${item.detail}`}
                testID={`admin-kpi-${item.key}`}
              >
                {body}
              </View>
            );
          })}
        </View>
      </View>

      {/* --- Where to go --------------------------------------------------- */}
      {quickActions.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          <SectionHeading title="Quick actions" />
          <View style={styles.actionGrid}>
            {quickActions.map((action) => (
              <Pressable
                key={action.to}
                onPress={() => go(action.to)}
                accessibilityRole="link"
                accessibilityLabel={action.waiting > 0 ? `${action.label}, ${action.waiting} waiting` : action.label}
                style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.brandSurface }]}
                testID={`admin-action-${action.to.replace('/admin/', '')}`}
              >
                <AppText variant="smallStrong" style={{ flex: 1 }}>
                  {action.label}
                </AppText>
                {action.waiting > 0 ? <Badge tone="warning" label={String(action.waiting)} /> : null}
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {/* --- What is happening -------------------------------------------- */}
      <SectionHeading title="Operations" hint="Live counts across the marketplace" />

      <OpsPanel
        title="Orders"
        aside={`${commerce.orders ?? 0} total`}
        links={[link('/admin/orders', 'View orders')]}
        go={go}
        testID="admin-panel-orders"
      >
        <Stages
          label="Fulfilment pipeline"
          stages={[
            { label: 'Awaiting payment', value: commerce.awaitingPayment },
            { label: 'Awaiting dispatch', value: commerce.awaitingFulfilment, tone: 'warning' },
            { label: 'In transit', value: commerce.inTransit, tone: 'brand' },
          ]}
        />
        <ShareBar
          label="Retail share"
          part={commerce.b2cOrders ?? 0}
          whole={commerce.orders ?? 0}
          noun="orders"
          rest={`${commerce.b2bOrders ?? 0} wholesale`}
        />
        <RowGroup
          title="Exceptions"
          rows={[
            ['Refund requested', commerce.refundRequested, 'warning'],
            ['Failed payments', commerce.failedPayments, 'danger'],
            ['Refunded payments', commerce.refundedPayments],
            ['Cancelled', commerce.cancelledOrders],
          ]}
        />
        <RowGroup
          title="By channel"
          rows={[
            ['Total', commerce.orders],
            ['Retail', commerce.b2cOrders],
            ['Wholesale', commerce.b2bOrders],
            ['Payment verified', commerce.paidOrders],
          ]}
        />
      </OpsPanel>

      <OpsPanel
        title="Catalogue & inventory"
        links={[link('/admin/inventory', 'Inventory'), link('/admin/products', 'View products')]}
        go={go}
        testID="admin-panel-catalogue"
      >
        <ShareBar
          label="Published"
          part={catalogue.publishedProducts ?? 0}
          whole={catalogue.products ?? 0}
          noun="products"
        />
        <RowGroup
          title="Listings"
          rows={[
            ['Products', catalogue.products],
            ['Published', catalogue.publishedProducts],
            ['Suspended', catalogue.suspendedProducts, 'danger'],
          ]}
        />
        <RowGroup
          title="Stock"
          rows={[
            ['Low stock', catalogue.lowStockProducts, 'warning'],
            ['Out of stock', catalogue.outOfStockProducts, 'danger'],
          ]}
        />
      </OpsPanel>

      <OpsPanel
        title="Procurement & disputes"
        links={[link('/admin/disputes', 'Disputes'), link('/admin/b2b', 'View B2B')]}
        go={go}
        testID="admin-panel-procurement"
      >
        <Stages
          label="Dispute stages"
          stages={[
            { label: 'Open', value: procurement.openDisputes, tone: 'warning' },
            { label: 'Under review', value: procurement.disputesUnderReview },
            { label: 'Resolved', value: procurement.resolvedDisputes, tone: 'success' },
          ]}
        />
        <RowGroup
          title="Trade"
          rows={[
            ['Open RFQs', procurement.openRfqs],
            ['Live quotations', procurement.liveQuotations],
          ]}
        />
        <RowGroup
          title="Disputes"
          rows={[
            ['Open disputes', procurement.openDisputes, 'warning'],
            ['Under review', procurement.disputesUnderReview],
            ['Resolved', procurement.resolvedDisputes],
          ]}
        />
      </OpsPanel>

      <OpsPanel
        title="People"
        links={[link('/admin/sellers', 'Sellers'), link('/admin/users', 'View users')]}
        go={go}
        testID="admin-panel-people"
      >
        <RowGroup
          title="Accounts"
          rows={[
            ['Users', people.users],
            ['Active', people.activeUsers],
            ['Suspended', people.suspendedUsers, 'danger'],
          ]}
        />
        <RowGroup
          title="Sellers"
          rows={[
            ['Sellers', people.sellers],
            ['Approved sellers', people.approvedSellers],
            // Registered, but no documents sent yet — so NOT review work. The
            // queue counts only what a reviewer can act on.
            ['Awaiting documents', people.sellersAwaitingDocuments],
            ['Suspended sellers', people.suspendedSellers, 'danger'],
          ]}
        />
      </OpsPanel>

      <OpsPanel title="Growth" links={[link('/admin/ads', 'View ads')]} go={go} testID="admin-panel-growth">
        <RowGroup
          title="Affiliates"
          rows={[
            ['Affiliates', growth.affiliates],
            ['Active', growth.activeAffiliates],
            ['Pending commissions', growth.pendingCommissions],
            ['Payable commissions', growth.payableCommissions],
          ]}
        />
        <RowGroup
          title="Advertising"
          rows={[
            ['Campaigns', growth.campaigns],
            ['Running', growth.activeCampaigns],
          ]}
        />
      </OpsPanel>

      {/* --- Where the money is ------------------------------------------- */}
      {finance ? (
        <View style={{ gap: spacing.sm }}>
          <SectionHeading title="Money" hint="From the settlement ledger" />
          <Card style={{ gap: spacing.lg }} testID="admin-money">
            {(
              [
                ['seller-payable', 'Seller payable', finance.seller.payable, 'Claimable by sellers now'],
                ['affiliate-payable', 'Affiliate payable', finance.affiliate.payable, 'Claimable by affiliates now'],
                ['platform-fees', 'Platform fees earned', finance.platform.feesEarned, 'Net of refunds'],
              ] as const
            ).map(([key, label, amount, hint]) => (
              <View key={key} style={styles.hero} accessible accessibilityLabel={`${label}: ${formatMoney(amount ?? 0)}. ${hint}`}>
                <AppText variant="caption" color={colors.inkSoft} style={{ fontWeight: '600' }}>
                  {label}
                </AppText>
                <AppText variant="title" style={styles.figure} testID={`admin-money-${key}`}>
                  {formatMoney(amount ?? 0)}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {hint}
                </AppText>
              </View>
            ))}

            <MoneyFlow
              title="Seller settlements"
              to={reach('/admin/settlements')}
              linkLabel="Settlement"
              go={go}
              steps={[
                ['On hold', finance.seller.held, 'Inside the return window'],
                ['Payable', finance.seller.payable, 'Claimable now'],
                ['Paying out', finance.seller.processing],
                ['Paid', finance.seller.paid],
              ]}
            />
            <MoneyFlow
              title="Affiliate commissions"
              to={reach('/admin/payouts')}
              linkLabel="Payouts"
              go={go}
              steps={[
                ['Approved', finance.affiliate.approved],
                ['Payable', finance.affiliate.payable],
                ['Paid', finance.affiliate.paid],
              ]}
              after={[['Reversed', finance.affiliate.reversed]]}
            />
            <PlatformFlow finance={finance} to={reach('/admin/reconciliation')} go={go} />

            <AppText variant="caption" color={colors.muted}>
              Every money figure here is the settlement ledger, aggregated by the same query the
              settlement screen runs — not an approximation of it. Seller and affiliate balances are
              separate and are never combined.
            </AppText>
          </Card>
        </View>
      ) : null}
    </>
  );
}

function PlatformFlow({
  finance,
  to,
  go,
}: {
  finance: NonNullable<AdminSummary['finance']>;
  to: string | null;
  go: Go;
}) {
  // The website's one sum on this page: two counts of the same thing — payouts
  // that failed — for the two kinds of payee. Not a balance.
  const payoutsFailed = (finance.payouts?.SELLER?.failed ?? 0) + (finance.payouts?.AFFILIATE?.failed ?? 0);

  return (
    <MoneyFlow
      title="Platform"
      to={to}
      linkLabel="Reconciliation"
      go={go}
      steps={[
        ['Gross settled', finance.platform.grossSettled],
        ['Fees earned', finance.platform.feesEarned, 'Net of refunds'],
      ]}
      after={[
        ['Reversed', finance.platform.reversed],
        ['Payouts failed', payoutsFailed, payoutsFailed > 0],
      ]}
    />
  );
}

/* ========================================================================== *
 * The screen
 * ========================================================================== */

function Console() {
  const router = useRouter();
  const { user } = useAuth();
  const dashboard = useAdminDashboard();

  const go: Go = (to) => router.push(to as never);

  /** The route, if this account may open it; otherwise nothing to link to. */
  const reach = (to: string) => {
    const section = ADMIN_SECTIONS.find((entry) => entry.to === to);
    return section && can(user, section.permission) ? to : null;
  };

  const roles = user?.roles ?? [];
  const role = roles.includes('ADMIN') ? roleLabel('ADMIN') : roles[0] ? roleLabel(roles[0]) : null;
  const name = user?.fullName ?? [user?.firstName, user?.lastName].filter(Boolean).join(' ');

  return (
    <AdminScroll
      refreshing={dashboard.isRefetching}
      onRefresh={() => dashboard.refetch()}
      testID="admin-dashboard"
    >
      <View style={{ gap: spacing.sm }}>
        <AppText variant="overline" color={colors.primaryPressed} style={{ textTransform: 'uppercase' }}>
          Admin workspace
        </AppText>
        <AdminIntro title="Platform console" description="Marketplace operations at a glance." />
        {name ? (
          <AppText variant="caption" color={colors.muted} testID="admin-operator">
            <AppText variant="caption" style={{ fontWeight: '600' }}>
              {name}
            </AppText>
            {role ? ` · ${role}` : ''}
          </AppText>
        ) : null}
        {dashboard.data ? (
          <Row justify="space-between" gap={spacing.md}>
            <AppText variant="caption" color={colors.muted} style={{ flex: 1 }} testID="admin-counted-at">
              Counted live · last at {new Date(dashboard.data.generatedAt).toLocaleTimeString()}
            </AppText>
            <Button
              title="Refresh"
              variant="secondary"
              size="sm"
              fullWidth={false}
              loading={dashboard.isRefetching}
              onPress={() => dashboard.refetch()}
              testID="admin-refresh"
            />
          </Row>
        ) : null}
      </View>

      {/*
        The loading state claims nothing. "All queues clear" is only said once
        the counts have actually arrived.
      */}
      {dashboard.isPending ? <SkeletonRows rows={6} label="Loading the console…" /> : null}

      {dashboard.isError ? (
        <QueryError
          title="Could not load the console"
          error={dashboard.error}
          onRetry={() => dashboard.refetch()}
          testID="admin-dashboard-error"
        />
      ) : null}

      {dashboard.data ? <Summary summary={dashboard.data} reach={reach} go={go} /> : null}

      {/*
        Every console screen, under the headings the website's console
        navigation files them under. Shown whether or not the figures loaded:
        a failed count is no reason to strand an administrator on this page.
      */}
      <View style={{ gap: spacing.sm }} testID="admin-hub">
        <SectionHeading title="Console" hint="Every screen you can open" />
        {ADMIN_GROUPS.filter((group) => group.key !== 'overview').map((group) => {
          const sections = ADMIN_SECTIONS.filter(
            (section) => section.group === group.key && can(user, section.permission),
          );
          // A group whose links are all hidden simply does not appear.
          if (sections.length === 0) return null;

          return (
            <Card key={group.key} style={{ gap: spacing.xs }} testID={`admin-hub-${group.key}`}>
              <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                {group.label}
              </AppText>
              {sections.map((section) => (
                <LinkRow
                  key={section.to}
                  to={section.to}
                  go={go}
                  accessibilityLabel={section.label}
                  testID={`admin-nav-${section.to.replace('/admin/', '')}`}
                >
                  <AppText variant="bodyStrong" style={{ flex: 1 }}>
                    {section.label}
                  </AppText>
                </LinkRow>
              ))}
            </Card>
          );
        })}
      </View>
    </AdminScroll>
  );
}

export default function AdminDashboardScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Platform console' }} />
      <AdminGate permission={PERMISSIONS.ADMIN_PANEL_ACCESS}>
        <Console />
      </AdminGate>
    </>
  );
}

const styles = StyleSheet.create({
  figure: { fontVariant: ['tabular-nums'] },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 52,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  barTrack: { height: 6, borderRadius: radius.pill, backgroundColor: colors.surfaceSunken, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: radius.pill, backgroundColor: colors.primary },
  stages: {
    flexDirection: 'row',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  stage: { flex: 1, padding: spacing.md, gap: 2 },
  stageDivider: { borderLeftWidth: 1, borderLeftColor: colors.border },
  countRow: { paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border },
  healthMark: {
    width: 32,
    height: 32,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  kpi: {
    flexBasis: '47%',
    flexGrow: 1,
    gap: spacing.xs,
    padding: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.primaryDeep,
  },
  actionGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  action: {
    flexBasis: '47%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  dot: {
    width: 10,
    height: 10,
    marginTop: 5,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  hero: {
    gap: 2,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.brandSurface,
  },
});
