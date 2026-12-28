import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { AdminGate, AdminScroll, errorMessage } from '../../src/components/admin';
import { ConsoleSections, consoleGroups } from '../../src/components/admin/console';
import { ActionGrid, ProfileIcon, type ActionItem, type IconName } from '../../src/components/profile';
import { ApiError } from '../../src/api/client';
import { useAuth } from '../../src/auth/AuthProvider';
import { useAdminDashboard } from '../../src/features/admin/core/useAdminCore';
import type { AdminSummary } from '../../src/features/admin/core/types';
import { adminOverview } from '../../src/features/admin/core/overview';
import { ADMIN_SECTIONS, PERMISSIONS, can } from '../../src/features/admin/permissions';
import { usePlatformFeatures } from '../../src/features/platform/usePlatformFeatures';
import { formatMoney } from '../../src/lib/money';
import { accountTypeLabel } from '../../src/lib/accountType';
import {
  AppText,
  Card,
  Chip,
  Row,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  THE PLATFORM CONSOLE — `pages/admin/AdminDashboard.jsx`
 * ==========================================================================
 *
 * A control centre, read top to bottom, most urgent first:
 *
 *   Who, and what needs me?  the overview band: the operator, how many queues
 *                            wait, health, failed payouts, when it was counted
 *   What needs me?           the six review queues, 2×3; then health, one line
 *                            that opens to the four checks
 *   What is the platform?    the six headline totals, 3×2
 *   Where do I go?           quick actions, 4×2, with what waits behind each
 *   What is happening?       orders, catalogue, trade, people, growth — one
 *                            hub at a time, chosen from a row of chips
 *   Where is the money?      three headline amounts; each ledger's stages on tap
 *   Everything else          every console screen, in the website's groups
 *
 * The figures are drawn only once they have arrived: while loading, each
 * section is an outline; if the first load fails, nothing is drawn with a
 * stand-in number, and the console's screens are still listed below.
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


/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

function SectionHeading({ title, hint, hintTestID }: { title: string; hint?: string; hintTestID?: string }) {
  return (
    <Row justify="space-between" align="flex-end" gap={spacing.md}>
      <AppText variant="heading" accessibilityRole="header">
        {title}
      </AppText>
      {hint ? (
        <AppText variant="caption" color={colors.muted} style={{ flexShrink: 1, textAlign: 'right' }} testID={hintTestID}>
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

/** Amounts in the order money moves, then any outside the flow. Its title is the row that opens it. */
function MoneyFlow({
  to,
  linkLabel,
  go,
  steps,
  after = [],
}: {
  to: string | null;
  linkLabel: string;
  go: Go;
  steps: [label: string, amount: number | undefined, hint?: string][];
  after?: [label: string, amount: number | undefined, danger?: boolean][];
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      {to ? (
        <Row justify="flex-end">
          <Pressable onPress={() => go(to)} hitSlop={10} accessibilityRole="link" accessibilityLabel={linkLabel}>
            <AppText variant="smallStrong" color={colors.primary}>
              {linkLabel} →
            </AppText>
          </Pressable>
        </Row>
      ) : null}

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

type Overview = ReturnType<typeof adminOverview>;
type Queue = Overview['queues'][number];

/** "09:41" — the time the server counted at. */
function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function queueLabel(queue: Queue): string {
  const waiting = queue.count > 0;
  const locked = waiting && !queue.to ? '. You cannot open this queue' : '';
  return `${queue.label}: ${queue.count}, ${waiting ? 'waiting' : 'clear'}. ${queue.description}${locked}`;
}

/** The review queues (seven, with business buyers): a two-column grid while anything waits, one calm line when nothing does. */
function AttentionGrid({ queues, waiting, go }: { queues: Queue[]; waiting: Queue[]; go: Go }) {
  const clear = waiting.length === 0;

  return (
    <View style={{ gap: spacing.sm }} testID="admin-attention">
      <SectionHeading
        title="Needs attention"
        hint={clear ? 'All clear' : `${waiting.length} of ${queues.length} queues waiting`}
        hintTestID="admin-attention-status"
      />

      {clear ? (
        <View style={[styles.card, { gap: spacing.md }]} testID="admin-attention-clear">
          <Row gap={spacing.md}>
            <View style={[styles.mark, { backgroundColor: colors.successSurface }]}>
              <AppText variant="smallStrong" color={colors.success}>
                ✓
              </AppText>
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="bodyStrong">Nothing needs you right now</AppText>
              <AppText variant="caption" color={colors.muted}>
                {`All ${queues.length} queues are at zero.`}
              </AppText>
            </View>
          </Row>
          <View style={styles.zeroChips}>
            {queues.map((queue) => {
              const body = (
                <>
                  <AppText variant="caption" color={colors.inkSoft} style={{ fontWeight: '500' }}>
                    {queue.short}
                  </AppText>
                  <AppText variant="caption" color={colors.muted} style={[styles.figure, { fontWeight: '700' }]}>
                    0
                  </AppText>
                </>
              );
              return queue.to ? (
                <Pressable
                  key={queue.key}
                  onPress={() => go(queue.to!)}
                  accessibilityRole="link"
                  accessibilityLabel={queueLabel(queue)}
                  testID={`admin-queue-${queue.key}`}
                  style={({ pressed }) => [styles.zeroChip, pressed && { backgroundColor: colors.surfaceSunken }]}
                >
                  {body}
                </Pressable>
              ) : (
                <View key={queue.key} style={styles.zeroChip} accessible accessibilityLabel={queueLabel(queue)} testID={`admin-queue-${queue.key}`}>
                  {body}
                </View>
              );
            })}
          </View>
        </View>
      ) : (
        <View style={styles.grid}>
          {queues.map((queue) => {
            const isWaiting = queue.count > 0;
            const sub = !isWaiting ? 'Clear' : queue.to ? queue.description : 'No access';
            const body = (
              <>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <AppText variant="smallStrong" color={isWaiting ? colors.ink : colors.inkSoft} numberOfLines={2}>
                    {queue.label}
                  </AppText>
                  <AppText variant="caption" color={isWaiting && queue.to ? colors.warning : colors.muted} numberOfLines={2}>
                    {sub}
                  </AppText>
                </View>
                <AppText
                  variant="title"
                  color={isWaiting ? colors.warning : colors.borderStrong}
                  style={styles.figure}
                  testID={`admin-queue-${queue.key}-count`}
                >
                  {String(queue.count)}
                </AppText>
              </>
            );
            const tile = [styles.queue, isWaiting && styles.queueWaiting];

            return queue.to ? (
              <Pressable
                key={queue.key}
                onPress={() => go(queue.to!)}
                accessibilityRole="link"
                accessibilityLabel={queueLabel(queue)}
                testID={`admin-queue-${queue.key}`}
                style={({ pressed }) => [...tile, pressed && { opacity: 0.85 }]}
              >
                {body}
              </Pressable>
            ) : (
              <View key={queue.key} style={tile} accessible accessibilityLabel={queueLabel(queue)} testID={`admin-queue-${queue.key}`}>
                {body}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** One line — the four checks as dots, and the published share — that opens to the checks, flagged ones first. */
function HealthCard({
  checks,
  flagged,
  catalogue,
  go,
}: {
  checks: Overview['checks'];
  flagged: number;
  catalogue: AdminSummary['catalogue'];
  go: Go;
}) {
  // Open from the start when something is flagged: that is when it is worth reading.
  const [open, setOpen] = useState(flagged > 0);
  const clearCount = checks.length - flagged;
  const ordered = [...checks].sort((a, b) => Number(b.issues > 0) - Number(a.issues > 0));
  const products = catalogue.products ?? 0;
  const published = catalogue.publishedProducts ?? 0;
  const share = products > 0 ? `${published} of ${products} products published` : 'No products yet';

  return (
    <View style={[styles.card, { padding: 0 }]} testID="admin-health">
      <Pressable
        onPress={() => setOpen((was) => !was)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Platform health, ${clearCount} of ${checks.length} checks clear. ${share}`}
        testID="admin-health-toggle"
        style={({ pressed }) => [styles.healthHead, pressed && { backgroundColor: colors.surfaceMuted }]}
      >
        <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {checks.map((check) => (
            <View
              key={check.key}
              style={[styles.healthDot, { backgroundColor: check.issues > 0 ? colors.accent : colors.success }]}
            />
          ))}
        </View>
        <View style={{ flex: 1 }}>
          <AppText variant="smallStrong" testID="admin-health-summary">
            {`Platform health · ${clearCount} of ${checks.length} clear`}
          </AppText>
          <AppText variant="caption" color={colors.muted} testID="admin-health-published">
            {share}
          </AppText>
        </View>
        <ProfileIcon name={open ? 'collapse' : 'expand'} size={18} color={colors.muted} />
      </Pressable>

      {open ? (
        <View style={{ paddingHorizontal: spacing.md, paddingBottom: spacing.md, gap: spacing.md }} testID="admin-health-checks">
          <View>
            {ordered.map((check) => {
              const ok = check.issues === 0;
              return (
                <LinkRow
                  key={check.key}
                  to={check.to}
                  go={go}
                  testID={`admin-health-${check.key}`}
                  accessibilityLabel={`${check.label}: ${ok ? check.okText : check.issueText}`}
                >
                  <View style={[styles.healthDot, { backgroundColor: ok ? colors.success : colors.accent }]} />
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
          <ShareBar label="Catalogue published" part={published} whole={products} noun="products" />
        </View>
      ) : null}
    </View>
  );
}

/** Six headline totals, 3×2. A tile is a link only where the account may open the screen behind it. */
function KpiGrid({ kpis, go }: { kpis: Overview['kpis']; go: Go }) {
  return (
    <View style={{ gap: spacing.sm }} testID="admin-kpis">
      <SectionHeading title="Snapshot" hint="Totals to date" />
      <View style={styles.grid}>
        {kpis.map((item) => {
          const label = `${item.label}: ${item.value ?? 0}, ${item.detail}`;
          const body = (
            <>
              <AppText variant="overline" color={colors.muted} numberOfLines={1} style={{ textTransform: 'uppercase' }}>
                {item.label}
              </AppText>
              <AppText
                variant="title"
                color={(item.value ?? 0) > 0 ? colors.ink : colors.muted}
                style={styles.figure}
                testID={`admin-kpi-${item.key}-value`}
              >
                {String(item.value ?? 0)}
              </AppText>
              <AppText variant="caption" color={colors.muted} numberOfLines={2}>
                {item.detail}
              </AppText>
            </>
          );

          return item.to ? (
            <Pressable
              key={item.key}
              onPress={() => go(item.to!)}
              accessibilityRole="link"
              accessibilityLabel={label}
              style={({ pressed }) => [styles.kpi, styles.kpiLinked, pressed && { backgroundColor: colors.brandSurface }]}
              testID={`admin-kpi-${item.key}`}
            >
              {body}
            </Pressable>
          ) : (
            <View key={item.key} style={styles.kpi} accessible accessibilityLabel={label} testID={`admin-kpi-${item.key}`}>
              {body}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const ACTION_ICONS: Record<string, IconName> = {
  sellers: 'seller',
  products: 'tag',
  orders: 'orders',
  disputes: 'dispute',
  ads: 'ads',
  inventory: 'inventory',
  settlements: 'bank',
  payouts: 'wallet',
};

const HUBS = [
  { key: 'orders', label: 'Orders' },
  { key: 'catalogue', label: 'Catalogue' },
  { key: 'procurement', label: 'Procurement' },
  { key: 'people', label: 'People' },
  { key: 'growth', label: 'Growth' },
] as const;
type Hub = (typeof HUBS)[number]['key'];

/** Orders, catalogue, trade, people, growth — one at a time, chosen from a row of chips. */
function OperationsHub({ summary, reach, go }: { summary: AdminSummary; reach: (to: string) => string | null; go: Go }) {
  const { people, catalogue, commerce, procurement, growth } = summary;
  const [hub, setHub] = useState<Hub>('orders');
  const link = (to: string, label: string) => (reach(to) ? { to, label } : null);

  return (
    <View style={{ gap: spacing.sm }} testID="admin-ops">
      <SectionHeading title="Operations" hint="Live counts across the marketplace" />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.hubTabs}
        testID="admin-ops-tabs"
      >
        {HUBS.map((entry) => (
          <Chip
            key={entry.key}
            compact
            label={entry.label}
            selected={hub === entry.key}
            onPress={() => setHub(entry.key)}
            testID={`admin-ops-tab-${entry.key}`}
          />
        ))}
      </ScrollView>

      {hub === 'orders' ? (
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
      ) : null}

      {hub === 'catalogue' ? (
        <OpsPanel
          title="Catalogue & inventory"
          links={[link('/admin/inventory', 'Inventory'), link('/admin/products', 'View products')]}
          go={go}
          testID="admin-panel-catalogue"
        >
          <ShareBar label="Published" part={catalogue.publishedProducts ?? 0} whole={catalogue.products ?? 0} noun="products" />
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
      ) : null}

      {hub === 'procurement' ? (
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
      ) : null}

      {hub === 'people' ? (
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
      ) : null}

      {hub === 'growth' ? (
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
      ) : null}
    </View>
  );
}

type Finance = NonNullable<AdminSummary['finance']>;

/** The website's one sum on this page: payouts that failed, for the two kinds of payee. A count, not a balance. */
function payoutsFailed(finance: Finance): number {
  return (finance.payouts?.SELLER?.failed ?? 0) + (finance.payouts?.AFFILIATE?.failed ?? 0);
}

/** Three headline amounts, then each ledger's stages behind a tap. */
function MoneyCentre({ finance, reach, go }: { finance: Finance; reach: (to: string) => string | null; go: Go }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const failed = payoutsFailed(finance);

  const flows = [
    {
      key: 'seller',
      label: 'Seller settlements',
      sub: 'On hold · Payable · Paying out · Paid',
      danger: false,
      body: (
        <MoneyFlow
          to={reach('/admin/settlements')}
          linkLabel="Settlement"
          go={go}
          steps={[
            ['On hold', finance.seller.held, 'Inside the replacement window or hold period'],
            ['Payable', finance.seller.payable, 'Claimable now'],
            ['Paying out', finance.seller.processing],
            ['Paid', finance.seller.paid],
          ]}
        />
      ),
    },
    {
      key: 'affiliate',
      label: 'Affiliate commissions',
      sub: 'Approved · Payable · Paid · Reversed',
      danger: false,
      body: (
        <MoneyFlow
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
      ),
    },
    {
      key: 'platform',
      label: 'Platform',
      sub: failed > 0 ? `${failed} ${failed === 1 ? 'payout' : 'payouts'} failed` : 'Gross settled · Fees earned · Reversed',
      danger: failed > 0,
      body: (
        <MoneyFlow
          to={reach('/admin/reconciliation')}
          linkLabel="Reconciliation"
          go={go}
          steps={[
            ['Gross settled', finance.platform.grossSettled],
            ['Fees earned', finance.platform.feesEarned, 'Net of refunds'],
          ]}
          after={[
            ['Reversed', finance.platform.reversed],
            ['Payouts failed', failed, failed > 0],
          ]}
        />
      ),
    },
  ];

  return (
    <View style={{ gap: spacing.sm }} testID="admin-money-centre">
      <SectionHeading title="Money centre" hint="Settlement ledger" />
      <View style={[styles.card, { padding: 0 }]} testID="admin-money">
        <View style={styles.moneyFigures}>
          {(
            [
              ['seller-payable', 'Seller payable', 'Seller payable', finance.seller.payable, 'Claimable by sellers now'],
              ['affiliate-payable', 'Affiliate payable', 'Affiliate payable', finance.affiliate.payable, 'Claimable by affiliates now'],
              ['platform-fees', 'Platform fees', 'Platform fees earned', finance.platform.feesEarned, 'Net of refunds'],
            ] as const
          ).map(([key, short, label, amount, hint], index) => (
            <View
              key={key}
              style={[styles.moneyFigure, index > 0 && styles.moneyDivider]}
              accessible
              accessibilityLabel={`${label}: ${formatMoney(amount ?? 0)}. ${hint}`}
            >
              <AppText variant="caption" color={colors.inkSoft} numberOfLines={1} style={{ fontWeight: '600' }}>
                {short}
              </AppText>
              <AppText
                variant="heading"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                style={styles.figure}
                testID={`admin-money-${key}`}
              >
                {formatMoney(amount ?? 0)}
              </AppText>
            </View>
          ))}
        </View>

        {flows.map((flow) => {
          const expanded = Boolean(open[flow.key]);
          return (
            <View key={flow.key} style={styles.flow}>
              <Pressable
                onPress={() => setOpen((was) => ({ ...was, [flow.key]: !was[flow.key] }))}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={`${flow.label}. ${flow.sub}`}
                testID={`admin-money-flow-${flow.key}`}
                style={({ pressed }) => [styles.flowHead, pressed && { backgroundColor: colors.surfaceMuted }]}
              >
                <View style={{ flex: 1 }}>
                  <AppText variant="smallStrong">{flow.label}</AppText>
                  <AppText variant="caption" color={flow.danger ? colors.danger : colors.muted}>
                    {flow.sub}
                  </AppText>
                </View>
                <ProfileIcon name={expanded ? 'collapse' : 'expand'} size={18} color={colors.muted} />
              </Pressable>
              {expanded ? (
                <View style={styles.flowBody} testID={`admin-money-flow-${flow.key}-body`}>
                  {flow.body}
                </View>
              ) : null}
            </View>
          );
        })}

        <AppText variant="caption" color={colors.muted} style={styles.moneyNote}>
          Every money figure here is the settlement ledger, aggregated by the same query the settlement
          screen runs — not an approximation of it. Seller and affiliate balances are separate and are
          never combined.
        </AppText>
      </View>
    </View>
  );
}

function Summary({
  summary,
  overview,
  reach,
  go,
}: {
  summary: AdminSummary;
  overview: Overview;
  reach: (to: string) => string | null;
  go: Go;
}) {
  const { queues, waiting, checks, flagged, kpis, quickActions } = overview;

  const actions: ActionItem[] = quickActions.map((action) => ({
    key: action.key,
    label: action.label,
    icon: ACTION_ICONS[action.key] ?? 'grid',
    badge: action.waiting > 0 ? action.waiting : null,
    onPress: () => go(action.to),
    testID: `admin-action-${action.to.replace('/admin/', '')}`,
  }));

  return (
    <>
      <AttentionGrid queues={queues} waiting={waiting} go={go} />
      <HealthCard checks={checks} flagged={flagged} catalogue={summary.catalogue} go={go} />
      <KpiGrid kpis={kpis} go={go} />

      {actions.length > 0 ? (
        <View style={{ gap: spacing.sm }} testID="admin-actions">
          <SectionHeading title="Quick actions" />
          <ActionGrid items={actions} columns={4} />
        </View>
      ) : null}

      <OperationsHub summary={summary} reach={reach} go={go} />

      {summary.finance ? <MoneyCentre finance={summary.finance} reach={reach} go={go} /> : null}
    </>
  );
}

/* ========================================================================== *
 * The top of the page — who, what needs them, and how fresh the counts are
 * ========================================================================== */

function OverviewBand({
  name,
  role,
  dashboard,
  overview,
}: {
  name: string;
  role: string | null;
  dashboard: ReturnType<typeof useAdminDashboard>;
  overview: Overview | null;
}) {
  const summary = dashboard.data;
  const failedFirst = dashboard.isError && !summary;
  const retryable = dashboard.error instanceof ApiError ? dashboard.error.isRetryable : true;

  let headline = 'Counts unavailable';
  let sub: string | null = null;
  if (summary && overview) {
    const { waiting } = overview;
    const items = waiting.reduce((sum, queue) => sum + queue.count, 0);
    const open = waiting.filter((queue) => queue.to).length;
    headline =
      waiting.length === 0
        ? 'All queues clear'
        : `${waiting.length} ${waiting.length === 1 ? 'queue needs' : 'queues need'} you`;
    const what =
      waiting.length === 0
        ? 'Nothing waiting'
        : open < waiting.length
          ? `You can open ${open} of them`
          : `${items} ${items === 1 ? 'item' : 'items'} waiting`;
    sub = `${what} · counted live ${clock(summary.generatedAt)}`;
  }

  return (
    <View style={styles.band} testID="admin-overview">
      <Row justify="space-between" gap={spacing.sm}>
        <AppText variant="overline" color={colors.brandBorder} style={{ textTransform: 'uppercase', flex: 1 }}>
          Admin workspace
        </AppText>
        {name ? (
          <View style={styles.bandTag}>
            <AppText variant="caption" color={colors.brandSurfaceStrong} numberOfLines={1} testID="admin-operator">
              {`${name}${role ? ` · ${role}` : ''}`}
            </AppText>
          </View>
        ) : null}
      </Row>

      <Row align="flex-end" gap={spacing.md}>
        <View style={{ flex: 1, gap: 2 }}>
          {dashboard.isPending ? (
            <View style={{ gap: spacing.sm }} testID="admin-skeleton-overview">
              <Skeleton width="70%" height={28} style={{ backgroundColor: colors.primaryDeepRaised }} />
              <Skeleton width="50%" height={14} style={{ backgroundColor: colors.primaryDeepRaised }} />
            </View>
          ) : (
            <AppText variant="display" color={colors.onPrimary} accessibilityRole="header" testID="admin-headline">
              {headline}
            </AppText>
          )}
          {sub ? (
            <AppText variant="caption" color={colors.brandSurfaceStrong} testID="admin-counted-at">
              {sub}
            </AppText>
          ) : null}
        </View>
        {summary ? (
          <Pressable
            onPress={() => dashboard.refetch()}
            disabled={dashboard.isRefetching}
            accessibilityRole="button"
            accessibilityLabel="Refresh the counts"
            accessibilityState={{ busy: dashboard.isRefetching, disabled: dashboard.isRefetching }}
            testID="admin-refresh"
            style={({ pressed }) => [styles.bandButton, pressed && { backgroundColor: colors.primaryDeepLine }]}
          >
            {dashboard.isRefetching ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <ProfileIcon name="refresh" size={20} color={colors.onPrimary} />
            )}
          </Pressable>
        ) : null}
      </Row>

      {summary && overview ? (
        <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
          <View
            style={styles.bandChip}
            accessible
            accessibilityLabel={`Health: ${overview.checks.length - overview.flagged} of ${overview.checks.length} checks clear`}
            testID="admin-health-chip"
          >
            <View style={[styles.healthDot, { backgroundColor: overview.flagged > 0 ? colors.accent : colors.success }]} />
            <AppText variant="caption" color={colors.onPrimary} style={{ fontWeight: '600' }}>
              {`Health ${overview.checks.length - overview.flagged}/${overview.checks.length} clear`}
            </AppText>
          </View>
          {summary.finance ? (
            <View
              style={[styles.bandChip, payoutsFailed(summary.finance) > 0 && styles.bandChipDanger]}
              accessible
              accessibilityLabel={`Payouts failed: ${payoutsFailed(summary.finance)}`}
              testID="admin-payouts-failed-chip"
            >
              <AppText variant="caption" color={colors.onPrimary} style={{ fontWeight: '600' }}>
                {`Payouts failed ${payoutsFailed(summary.finance)}`}
              </AppText>
            </View>
          ) : null}
        </Row>
      ) : null}

      {failedFirst ? (
        <View style={styles.bandAlert} accessibilityRole="alert" testID="admin-dashboard-error">
          <AppText variant="smallStrong" color={colors.onPrimary}>
            Could not load the console
          </AppText>
          <AppText variant="caption" color={colors.brandSurfaceStrong}>
            {errorMessage(dashboard.error)}
          </AppText>
          {retryable ? (
            <Pressable
              onPress={() => dashboard.refetch()}
              disabled={dashboard.isRefetching}
              accessibilityRole="button"
              accessibilityState={{ busy: dashboard.isRefetching }}
              testID="admin-dashboard-retry"
              style={({ pressed }) => [styles.bandRetry, pressed && { opacity: 0.85 }]}
            >
              {dashboard.isRefetching ? (
                <ActivityIndicator color={colors.primaryDeep} />
              ) : (
                <AppText variant="smallStrong" color={colors.primaryDeep}>
                  Try again
                </AppText>
              )}
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Each section's outline while the counts are on their way. Says nothing about the queues. */
function ConsoleSkeleton() {
  const tiles = (count: number, height: number, basis: `${number}%`) =>
    Array.from({ length: count }, (_, index) => (
      <Skeleton key={index} height={height} rounded={radius.lg} style={{ flexBasis: basis, flexGrow: 1, width: undefined }} />
    ));

  return (
    <View style={{ gap: spacing.lg }} accessible accessibilityLabel="Loading the console" testID="admin-loading">
      <View style={{ gap: spacing.sm }} testID="admin-skeleton-attention">
        <Skeleton width="45%" height={20} />
        <View style={styles.grid}>{tiles(6, 72, '48%')}</View>
      </View>
      <Skeleton height={56} rounded={radius.lg} />
      <View style={{ gap: spacing.sm }} testID="admin-skeleton-kpis">
        <Skeleton width="30%" height={20} />
        <View style={styles.grid}>{tiles(6, 80, '31%')}</View>
      </View>
      <View style={{ gap: spacing.sm }} testID="admin-skeleton-actions">
        <Skeleton width="35%" height={20} />
        <View style={styles.grid}>{tiles(8, 80, '23%')}</View>
      </View>
      <View style={{ gap: spacing.sm }} testID="admin-skeleton-money">
        <Skeleton width="40%" height={20} />
        <Skeleton height={140} rounded={radius.lg} />
      </View>
    </View>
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

  // The operator's one account type (`lib/accountType.ts`) — "Admin" for an administrator.
  const role = user ? accountTypeLabel(user) : null;
  const name = user?.fullName ?? [user?.firstName, user?.lastName].filter(Boolean).join(' ');

  const summary = dashboard.data;
  // One reading of the summary, shared with the admin's Profile (`features/admin/core/overview.ts`).
  const overview = summary ? adminOverview(summary, reach) : null;
  const { data: features } = usePlatformFeatures();
  const groups = consoleGroups(user, features);

  return (
    <AdminScroll
      refreshing={dashboard.isRefetching}
      onRefresh={() => dashboard.refetch()}
      testID="admin-dashboard"
    >
      <OverviewBand name={name} role={role} dashboard={dashboard} overview={overview} />

      {/* A refresh that failed keeps the figures it has, and says how old they are. */}
      {dashboard.isError && summary ? (
        <View style={styles.stale} accessibilityRole="alert" testID="admin-refresh-error">
          <AppText variant="caption" color={colors.warning} style={{ flex: 1 }}>
            {`Couldn't refresh — showing the counts from ${clock(summary.generatedAt)}.`}
          </AppText>
          <Pressable
            onPress={() => dashboard.refetch()}
            disabled={dashboard.isRefetching}
            accessibilityRole="button"
            accessibilityLabel="Retry the refresh"
            testID="admin-refresh-error-retry"
            style={({ pressed }) => [styles.staleRetry, pressed && { backgroundColor: colors.warningSurface }]}
          >
            <AppText variant="smallStrong" color={colors.warning}>
              Retry
            </AppText>
          </Pressable>
        </View>
      ) : null}

      {/*
        The loading state claims nothing. "All queues clear" is only said once
        the counts have actually arrived.
      */}
      {dashboard.isPending ? <ConsoleSkeleton /> : null}

      {dashboard.isError && !summary ? (
        <View style={styles.missing} testID="admin-figures-missing">
          <AppText variant="smallStrong">No figures until the counts load</AppText>
          <AppText variant="caption" color={colors.muted}>
            Queues, health, snapshot, operations and money are not drawn with stand-in numbers. Every
            screen below still works.
          </AppText>
        </View>
      ) : null}

      {summary && overview ? <Summary summary={summary} overview={overview} reach={reach} go={go} /> : null}

      {/*
        Every console screen, under the headings the website's console
        navigation files them under. Shown whether or not the figures loaded:
        a failed count is no reason to strand an administrator on this page.
      */}
      {groups.length > 0 ? (
        <View style={{ gap: spacing.sm }} testID="admin-hub">
          <SectionHeading title="Console" hint="Every screen you can open" />
          <ConsoleSections groups={groups} initiallyOpen="marketplace" onSelect={(section) => go(section.to)} testID="admin-hub" />
        </View>
      ) : null}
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
  card: {
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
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
  dot: {
    width: 10,
    height: 10,
    marginTop: 5,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },

  // The overview band: full width, on the deep brand ground.
  band: {
    marginHorizontal: -spacing.lg,
    marginTop: -spacing.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.sm,
    backgroundColor: colors.primaryDeep,
  },
  bandTag: {
    flexShrink: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.primaryDeepLine,
    backgroundColor: colors.primaryDeepRaised,
  },
  bandButton: {
    width: 44,
    height: 44,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.primaryDeepLine,
    backgroundColor: colors.primaryDeepRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bandChip: {
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.primaryDeepLine,
    backgroundColor: colors.primaryDeepRaised,
  },
  bandChipDanger: { borderColor: colors.danger, backgroundColor: colors.danger },
  bandAlert: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.primaryDeepLine,
    backgroundColor: colors.primaryDeepRaised,
  },
  bandRetry: {
    alignSelf: 'flex-start',
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  stale: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    backgroundColor: colors.warningSurface,
  },
  staleRetry: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  missing: {
    gap: 4,
    padding: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },

  // Tiles laid out in columns: queues 2, figures 3.
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  queue: {
    flexBasis: '48%',
    flexGrow: 1,
    minHeight: 72,
    padding: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  queueWaiting: { borderColor: colors.warningBorder, backgroundColor: colors.warningSurface },
  mark: { width: 32, height: 32, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  zeroChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  zeroChip: {
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceMuted,
  },
  healthHead: {
    minHeight: 56,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  dots: { flexDirection: 'row', gap: 4 },
  healthDot: { width: 10, height: 10, borderRadius: radius.pill },
  kpi: {
    flexBasis: '31%',
    flexGrow: 1,
    minHeight: 80,
    padding: spacing.sm + 2,
    gap: 1,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  kpiLinked: { borderColor: colors.brandBorder },
  hubTabs: { gap: spacing.sm, paddingVertical: 7 },
  moneyFigures: { flexDirection: 'row', backgroundColor: colors.brandSurface },
  moneyFigure: { flex: 1, minWidth: 0, gap: 2, padding: spacing.md },
  moneyDivider: { borderLeftWidth: 1, borderLeftColor: colors.brandBorder },
  flow: { borderTopWidth: 1, borderTopColor: colors.border },
  flowHead: {
    minHeight: 56,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  flowBody: { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  moneyNote: { padding: spacing.md, borderTopWidth: 1, borderTopColor: colors.border },
});
