import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Redirect, Stack, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../src/api/client';
import { orderStatusTone } from '../../src/features/orders/orderDisplay';
import { useLowStock } from '../../src/features/vendor/sellerInventory';
import {
  PRODUCT_STATUS_TONE,
  useRecentSellerProducts,
  useSellerProductCount,
} from '../../src/features/vendor/sellerProducts';
import {
  CHANNEL_LABEL,
  SELLER_STATUS_TONE,
  SELLER_TYPES,
  sellerStatusLabel,
  useMySeller,
  useSellerAccess,
  useSellerDashboard,
  useSellerRfqSummary,
  useSellerUnreadCount,
  type SellerAccess,
  type SellerProfile,
} from '../../src/features/vendor/sellerProfile';
import { useSellerBalance, useVendorOrders } from '../../src/features/vendor/useVendor';
import { useFeatureOn } from '../../src/features/platform/usePlatformFeatures';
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
  Row,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  SELLER WORKSPACE — `pages/vendor/VendorOnboarding.jsx` (the approved
 *  seller's home) and `pages/vendor/VendorDashboard.jsx`, on one screen
 * ==========================================================================
 *
 * What is waiting, what the catalogue looks like, and the way into every part
 * of the seller's work.
 *
 * WHERE EACH NUMBER COMES FROM. Every figure here is a COUNT or an AMOUNT the
 * server computed, read from a query one of the seller's own screens already
 * makes — so no tile can disagree with the screen it opens:
 *
 *   product counts   the catalogue list's own pagination total, per status
 *   low stock        the inventory list, filtered by the server
 *   orders           the order book's totals, retail and wholesale
 *   payout balance   the settlement ledger's balance
 *
 * There are no sales charts, conversion rates or ratings. The platform does not
 * record the data behind them, and a tile with nothing real under it would be a
 * lie with a design.
 *
 * WHO GETS WHICH QUERIES. Each of those endpoints refuses a seller who is not
 * APPROVED and checks its own permission. A section is therefore MOUNTED only
 * when both hold, so an account never issues a request that can only come back
 * 403. That is a courtesy, not a control — the server decides every time.
 *
 * NOT A SELLER YET, OR NOT APPROVED YET: the onboarding task IS the page, as on
 * the website, so this screen hands over to `/vendor/onboarding`.
 */
export default function VendorHome() {
  const me = useMySeller();

  if (me.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Seller workspace' }} />
        <Loading label="Loading your seller account…" />
      </>
    );
  }

  if (me.isError) {
    const error = me.error as ApiError;
    return (
      <>
        <Stack.Screen options={{ title: 'Seller workspace' }} />
        <ErrorState
          title="Could not load your seller account"
          message={error.message}
          onRetry={error.isRetryable ? () => void me.refetch() : undefined}
          testID="seller-home-error"
        />
      </>
    );
  }

  const seller = me.data.seller;

  if (!me.data.isSeller || !seller || !seller.canSell) {
    return <Redirect href={'/vendor/onboarding' as never} />;
  }

  return <Workspace seller={seller} />;
}

/* ========================================================================== *
 * The approved seller's home
 * ========================================================================== */

function Workspace({ seller }: { seller: SellerProfile }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const access = useSellerAccess(seller);
  const [refreshing, setRefreshing] = useState(false);

  const go = (href: string) => router.push(href as never);

  const refresh = async () => {
    setRefreshing(true);
    try {
      // Everything the seller wing has on screen, re-read from the server.
      await queryClient.refetchQueries({ queryKey: ['vendor'], type: 'active' });
    } finally {
      setRefreshing(false);
    }
  };

  const typeLabel = SELLER_TYPES.find((type) => type.value === seller.sellerType)?.label;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
    >
      <Stack.Screen options={{ title: 'Seller workspace' }} />

      {/* Who this is, and where the account stands. */}
      <Card style={styles.hero} testID="seller-home-header">
        <AppText variant="overline" color={colors.accentSurface}>
          SELLER WORKSPACE
        </AppText>
        <AppText variant="title" color={colors.onPrimary} style={{ marginTop: spacing.xs }}>
          {seller.businessName}
        </AppText>
        <Row style={{ flexWrap: 'wrap', marginTop: spacing.sm }} gap={spacing.xs}>
          <Badge
            label={sellerStatusLabel(seller.status)}
            tone={SELLER_STATUS_TONE[seller.status] ?? 'neutral'}
            testID="seller-home-status"
          />
          {typeLabel ? <Badge label={typeLabel} /> : null}
          {seller.sellingChannels.map((channel) => (
            <Badge key={channel} label={CHANNEL_LABEL[channel] ?? channel} tone="brand" />
          ))}
        </Row>
        {seller.address?.city ? (
          <AppText variant="caption" color={colors.onPrimary} style={styles.heroSoft}>
            {seller.address.city}
            {seller.address.state ? `, ${seller.address.state}` : ''}
          </AppText>
        ) : null}
        <AppText variant="small" color={colors.onPrimary} style={styles.heroSoft}>
          Manage your products, keep stock in step with orders, and answer quotation requests.
        </AppText>
        <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
          {access.catalog ? (
            <Button
              title="Add product"
              variant="secondary"
              onPress={() => go('/vendor/product/new')}
              testID="hub-add-product"
            />
          ) : null}
          <Button
            title="Account settings"
            variant="secondary"
            onPress={() => go('/vendor/onboarding')}
            testID="hub-account-settings"
          />
        </View>
      </Card>

      {access.payments ? <PayoutBalance onPress={() => go('/vendor/settlements')} /> : null}

      <SetupProgress onResolve={() => go('/vendor/onboarding')} />

      <Snapshot access={access} go={go} />

      <Attention access={access} go={go} />

      <Hub access={access} go={go} />

      {access.orders ? <RecentOrders go={go} /> : null}
      {access.catalog ? <CatalogueOverview go={go} /> : null}
      {access.inventory ? <InventoryAlerts go={go} /> : null}
    </ScrollView>
  );
}

type Go = (href: string) => void;

/* -------------------------------------------------------------------------- */

/**
 * The balance that is available to pay out — the same number as the earnings
 * screen, from the same request. No trend, no percentage: the platform records
 * neither, so neither is drawn.
 */
function PayoutBalance({ onPress }: { onPress: () => void }) {
  const query = useSellerBalance();

  return (
    <Card onPress={onPress} accessibilityLabel="Payout balance. View earnings" testID="hub-balance">
      <Row justify="space-between">
        <AppText variant="overline" color={colors.muted}>
          PAYOUT BALANCE
        </AppText>
        <Chevron />
      </Row>
      {query.isPending ? (
        <Skeleton width={140} height={30} style={{ marginVertical: spacing.xs }} />
      ) : query.isError ? (
        <AppText variant="smallStrong" color={colors.muted}>
          Unavailable right now
        </AppText>
      ) : (
        <AppText variant="display" testID="hub-balance-amount" style={styles.figure}>
          {formatMoney(query.data?.balance?.available ?? 0)}
        </AppText>
      )}
      <AppText variant="caption" color={colors.muted}>
        Available from settled sales
      </AppText>
      <AppText variant="smallStrong" color={colors.primary} style={{ marginTop: spacing.xs }}>
        View earnings
      </AppText>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * `GET /vendor/dashboard`: what the seller must do next, and how far setup has
 * got. Derived from real state on the server; nothing is worked out here.
 *
 * Quiet when it cannot be read — the rest of the workspace does not depend on it.
 */
function SetupProgress({ onResolve }: { onResolve: () => void }) {
  const query = useSellerDashboard();

  if (query.isPending) {
    return (
      <Card>
        <Skeleton width={120} height={18} />
        <Skeleton height={8} style={{ marginTop: spacing.md }} />
      </Card>
    );
  }

  if (query.isError || !query.data) {
    const error = query.error as ApiError | null;
    return (
      <Alert tone="warning" title="Setup progress is unavailable right now" testID="hub-setup-error">
        <AppText variant="small" color={colors.inkSoft}>
          {error?.message ?? 'It could not be loaded.'}
        </AppText>
        {error?.isRetryable ? (
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Try again"
              variant="secondary"
              size="sm"
              fullWidth={false}
              loading={query.isFetching}
              onPress={() => void query.refetch()}
            />
          </View>
        ) : null}
      </Alert>
    );
  }

  const { onboarding, actionRequired } = query.data;
  const steps = [
    { done: onboarding.profileComplete, label: 'Business profile' },
    { done: onboarding.channelsChosen, label: 'Selling channels chosen' },
    { done: onboarding.documentsUploaded, label: 'Documents uploaded' },
    { done: onboarding.verified, label: 'Verified by our team' },
  ];
  const doneCount = steps.filter((step) => step.done).length;

  return (
    <>
      {actionRequired.length > 0 ? (
        <Card style={{ borderColor: colors.warningBorder }} testID="hub-action-required">
          <AppText variant="heading" accessibilityRole="header">
            Action required
          </AppText>
          {actionRequired.map((action) => (
            <View key={action.key}>
              <Divider />
              <Row justify="space-between" align="flex-start">
                <AppText variant="smallStrong" style={{ flex: 1 }}>
                  {action.label}
                </AppText>
                {/* Every one of these is done on the account screen: channels, documents, submission. */}
                <Button
                  title="Resolve"
                  variant="secondary"
                  size="sm"
                  fullWidth={false}
                  onPress={onResolve}
                  testID={`hub-resolve-${action.key}`}
                />
              </Row>
            </View>
          ))}
        </Card>
      ) : null}

      <Card testID="hub-setup">
        <AppText variant="heading" accessibilityRole="header">
          Setup
        </AppText>
        <AppText variant="caption" color={colors.muted}>
          Where you are in getting ready to sell.
        </AppText>
        <View
          style={styles.track}
          accessibilityRole="progressbar"
          accessibilityLabel={`${doneCount} of ${steps.length} setup steps complete`}
        >
          <View style={[styles.trackFill, { width: `${(doneCount / steps.length) * 100}%` }]} />
        </View>
        <View style={{ gap: spacing.sm }}>
          {steps.map((step) => (
            <View
              key={step.label}
              style={[styles.step, step.done && styles.stepDone]}
              accessible
              accessibilityLabel={`${step.label}, ${step.done ? 'complete' : 'not complete'}`}
            >
              <View style={[styles.stepMark, step.done && { backgroundColor: colors.success }]}>
                <AppText variant="caption" color={step.done ? colors.onPrimary : colors.muted}>
                  {step.done ? '✓' : '•'}
                </AppText>
              </View>
              <AppText
                variant={step.done ? 'smallStrong' : 'small'}
                color={step.done ? colors.ink : colors.muted}
                style={{ flex: 1 }}
              >
                {step.label}
              </AppText>
            </View>
          ))}
        </View>
      </Card>
    </>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * One tile per figure the platform actually records. A tile whose query the
 * account may not make is not rendered at all, rather than drawn as a zero.
 */
function Snapshot({ access, go }: { access: SellerAccess; go: Go }) {
  if (!access.catalog && !access.inventory && !access.orders) return null;

  return (
    <View style={styles.grid} accessibilityLabel="Business snapshot">
      {access.catalog ? (
        <>
          <ProductCountTile label="Products" hint="In your catalogue" go={go} testID="tile-products" />
          <ProductCountTile
            label="Live"
            hint="Published on the storefront"
            status="PUBLISHED"
            go={go}
            testID="tile-live"
          />
          <ProductCountTile
            label="Under review"
            hint="Waiting on our team"
            status="PENDING_REVIEW"
            go={go}
            testID="tile-under-review"
          />
        </>
      ) : null}
      {access.inventory ? <LowStockTile go={go} /> : null}
      {access.orders ? <OrdersTile go={go} /> : null}
    </View>
  );
}

function ProductCountTile({
  label,
  hint,
  status,
  go,
  testID,
}: {
  label: string;
  hint: string;
  status?: string;
  go: Go;
  testID: string;
}) {
  const query = useSellerProductCount(status);
  return (
    <MetricTile
      label={label}
      hint={hint}
      value={String(query.data ?? 0)}
      pending={query.isPending}
      failed={query.isError}
      onPress={() => go('/vendor/products')}
      testID={testID}
    />
  );
}

function LowStockTile({ go }: { go: Go }) {
  const query = useLowStock();
  const count = query.data?.total ?? 0;
  return (
    <MetricTile
      label="Low stock"
      hint="At or under threshold"
      value={String(count)}
      warning={count > 0}
      pending={query.isPending}
      failed={query.isError}
      onPress={() => go('/vendor/inventory')}
      testID="tile-low-stock"
    />
  );
}

function OrdersTile({ go }: { go: Go }) {
  const retail = useVendorOrders('B2C');
  const wholesale = useVendorOrders('B2B');
  // The server's own totals. A page's length stops at twenty and counts nothing beyond it.
  const retailTotal = retail.data?.pages[0]?.total ?? 0;
  const wholesaleTotal = wholesale.data?.pages[0]?.total ?? 0;

  return (
    <MetricTile
      label="Orders"
      hint={`${retailTotal} retail · ${wholesaleTotal} wholesale`}
      value={String(retailTotal + wholesaleTotal)}
      pending={retail.isPending || wholesale.isPending}
      failed={retail.isError || wholesale.isError}
      onPress={() => go('/vendor/orders')}
      testID="tile-orders"
    />
  );
}

function MetricTile({
  label,
  hint,
  value,
  pending,
  failed,
  warning = false,
  onPress,
  testID,
}: {
  label: string;
  hint: string;
  value: string;
  pending: boolean;
  failed: boolean;
  warning?: boolean;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={pending || failed ? label : `${label}, ${value}. ${hint}`}
      testID={testID}
      style={({ pressed }) => [styles.tile, pressed && { opacity: 0.9 }]}
    >
      <AppText variant="smallStrong" color={colors.inkSoft} numberOfLines={1}>
        {label}
      </AppText>
      {pending ? (
        <Skeleton width={56} height={26} style={{ marginVertical: spacing.xs }} />
      ) : failed ? (
        <AppText variant="smallStrong" color={colors.muted}>
          Unavailable right now
        </AppText>
      ) : (
        <AppText
          variant="title"
          color={warning ? colors.warning : colors.ink}
          style={styles.figure}
          testID={`${testID}-value`}
        >
          {value}
        </AppText>
      )}
      <AppText variant="caption" color={colors.muted}>
        {hint}
      </AppText>
    </Pressable>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * What wants the seller's attention, from real counts only. A row appears only
 * when its number is above zero, so an empty panel genuinely means nothing is
 * waiting — not that nothing was checked.
 */
function Attention({ access, go }: { access: SellerAccess; go: Go }) {
  const unread = useSellerUnreadCount();
  const rejected = useSellerProductCount('REJECTED', access.catalog);
  const drafts = useSellerProductCount('DRAFT', access.catalog);
  const lowStock = useLowStock(access.inventory);

  const rows = [
    { key: 'unread', label: 'Unread seller notifications', count: unread.data ?? 0, href: '/notifications?scope=vendor' },
    { key: 'rejected', label: 'Rejected products to fix', count: rejected.data ?? 0, href: '/vendor/products' },
    { key: 'drafts', label: 'Drafts not yet submitted', count: drafts.data ?? 0, href: '/vendor/products' },
    {
      key: 'low-stock',
      label: 'Products running low',
      count: lowStock.data?.total ?? 0,
      href: '/vendor/inventory',
    },
  ].filter((row) => row.count > 0);

  return (
    <Card testID="hub-attention">
      <AppText variant="heading" accessibilityRole="header" style={{ marginBottom: spacing.xs }}>
        Needs attention
      </AppText>
      {rows.length === 0 ? (
        <AppText variant="small" color={colors.muted}>
          Nothing needs your attention right now.
        </AppText>
      ) : (
        rows.map((row) => (
          <LinkRow
            key={row.key}
            label={row.label}
            count={row.count}
            countTone="warning"
            onPress={() => go(row.href)}
            testID={`attention-${row.key}`}
          />
        ))
      )}
    </Card>
  );
}

/* -------------------------------------------------------------------------- */

/**
 * The ways into every part of the seller's work — `VendorDashboard`'s cards.
 *
 * An area is listed only for an account the server would let into it. Hiding a
 * row is a convenience; each of those screens, and every request behind them,
 * is checked again by the server.
 */
function Hub({ access, go }: { access: SellerAccess; go: Go }) {
  // Requests waiting on this supplier: the count beside "Quotation requests".
  const summary = useSellerRfqSummary(access.quotations);
  // SaaS S3. Store settings only while the platform's `stores` switch is on.
  const storesOn = useFeatureOn('stores');

  const areas: {
    title: string;
    description: string;
    show: boolean;
    links: { label: string; href: string; testID: string; count?: number }[];
  }[] = [
    {
      title: 'Catalogue',
      description: 'List products and submit them for review.',
      show: access.catalog,
      links: [
        { label: 'Your products', href: '/vendor/products', testID: 'hub-products' },
        { label: 'Add a product', href: '/vendor/product/new', testID: 'hub-product-new' },
      ],
    },
    {
      title: 'Stock',
      description: 'What you hold, what live orders are holding, and what is still sellable.',
      show: access.inventory,
      links: [{ label: 'Inventory', href: '/vendor/inventory', testID: 'hub-inventory' }],
    },
    {
      title: 'Retail',
      description: 'Orders placed from the storefront by shoppers, and their replacement requests.',
      show: access.orders || access.replacements,
      links: [
        ...(access.orders
          ? [{ label: 'Retail orders', href: '/vendor/orders?channel=B2C', testID: 'hub-retail-orders' }]
          : []),
        ...(access.replacements
          ? [{ label: 'Replacements', href: '/vendor/replacements', testID: 'hub-replacements' }]
          : []),
      ],
    },
    {
      title: 'Wholesale',
      description: 'Quotation requests from business buyers, and the quotes you have sent.',
      show: access.quotations,
      links: [
        {
          label: 'Quotation requests',
          href: '/vendor/rfqs',
          testID: 'hub-rfqs',
          count: summary.data?.action ?? 0,
        },
        ...(access.orders
          ? [{ label: 'Wholesale orders', href: '/vendor/orders?channel=B2B', testID: 'hub-wholesale-orders' }]
          : []),
        { label: 'Disputes', href: '/vendor/disputes', testID: 'hub-disputes' },
      ],
    },
    {
      title: 'Advertising',
      description: 'Pay for placement on the storefront for products you already list.',
      show: access.ads,
      links: [
        { label: 'Sponsored ads', href: '/vendor/campaigns', testID: 'hub-campaigns' },
        { label: 'Sponsored placements', href: '/vendor/ad-bookings', testID: 'hub-ad-bookings' },
        { label: 'Placement auctions', href: '/vendor/ad-auctions', testID: 'hub-ad-auctions' },
        { label: 'My bids', href: '/vendor/ad-auctions?tab=bids', testID: 'hub-ad-bids' },
      ],
    },
    {
      title: 'Earnings',
      description: 'What your orders have earned, what is still on hold, and your payouts.',
      show: access.payments,
      // The figures live on the earnings screen, read from the ledger. None are repeated here.
      links: [
        { label: 'Earnings and payouts', href: '/vendor/settlements', testID: 'hub-settlements' },
        { label: 'Payouts', href: '/vendor/payouts', testID: 'hub-payouts' },
      ],
    },
    {
      title: 'Account',
      description: 'Selling channels, verification documents and your review history.',
      show: true,
      links: [
        { label: 'Selling channels', href: '/vendor/onboarding', testID: 'hub-channels' },
        { label: 'Documents', href: '/vendor/onboarding', testID: 'hub-documents' },
        { label: 'Billing & invoice details', href: '/vendor/billing', testID: 'hub-billing' },
      ],
    },
    {
      title: 'Store',
      description: 'Your own store page: its name, address, contact details, logo and banner.',
      show: storesOn && access.store,
      links: [{ label: 'Store settings', href: '/vendor/store', testID: 'hub-store' }],
    },
  ];

  return (
    <>
      {areas
        .filter((area) => area.show)
        .map((area) => (
          <Card key={area.title} testID={`hub-area-${area.title.toLowerCase()}`}>
            <AppText variant="heading" accessibilityRole="header">
              {area.title}
            </AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.xs }}>
              {area.description}
            </AppText>
            {area.links.map((link) => (
              <LinkRow
                key={link.testID}
                label={link.label}
                count={link.count}
                onPress={() => go(link.href)}
                testID={link.testID}
              />
            ))}
          </Card>
        ))}
    </>
  );
}

/* -------------------------------------------------------------------------- */

function RecentOrders({ go }: { go: Go }) {
  const retail = useVendorOrders('B2C');
  const wholesale = useVendorOrders('B2B');

  const pending = retail.isPending || wholesale.isPending;
  const failed = retail.isError || wholesale.isError;

  // Both lists are newest-first already; merged, the five newest overall.
  const orders = [...(retail.data?.pages[0]?.items ?? []), ...(wholesale.data?.pages[0]?.items ?? [])]
    .sort((a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime())
    .slice(0, 5);

  // How the orders divide by channel — the two totals those same requests returned.
  const retailTotal = retail.data?.pages[0]?.total ?? 0;
  const wholesaleTotal = wholesale.data?.pages[0]?.total ?? 0;

  return (
    <Card testID="hub-recent-orders">
      <PanelTitle
        title="Recent orders"
        actionLabel={orders.length > 0 ? 'All orders' : undefined}
        onAction={() => go('/vendor/orders')}
      />

      {pending ? (
        <RowSkeletons count={3} />
      ) : failed ? (
        <QuietRetry
          message="Your orders could not be loaded just now."
          fetching={retail.isFetching || wholesale.isFetching}
          onRetry={() => {
            void retail.refetch();
            void wholesale.refetch();
          }}
        />
      ) : orders.length === 0 ? (
        <InlineEmpty
          title="No orders yet"
          description="Retail and wholesale orders for your products will appear here."
          actionLabel="Manage products"
          onAction={() => go('/vendor/products')}
        />
      ) : (
        <>
          <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.xs }}>
            Retail <AppText variant="smallStrong">{retailTotal}</AppText> · Wholesale{' '}
            <AppText variant="smallStrong">{wholesaleTotal}</AppText> · All orders{' '}
            <AppText variant="smallStrong">{retailTotal + wholesaleTotal}</AppText>
          </AppText>
          {orders.map((order) => (
            <Pressable
              key={order.id}
              onPress={() => go(`/vendor/order/${order.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`Order ${order.orderNumber}, ${formatMoney(order.totals?.grandTotal)}`}
              testID={`hub-order-${order.id}`}
              style={({ pressed }) => [styles.listRow, pressed && { opacity: 0.85 }]}
            >
              <Thumb uri={order.items?.[0]?.image} size={48} />
              <View style={{ flex: 1, gap: 2 }}>
                <Row style={{ flexWrap: 'wrap' }} gap={spacing.xs}>
                  <AppText variant="smallStrong">{order.orderNumber}</AppText>
                  <Badge label={order.status} tone={orderStatusTone(order.status)} />
                  {order.disputeId ? <Badge label="Disputed" tone="danger" /> : null}
                </Row>
                <AppText variant="caption" color={colors.inkSoft} numberOfLines={1}>
                  {(order.items ?? []).map((item) => `${item.name} × ${item.quantity}`).join(', ')}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {order.channel === 'B2C' ? 'Retail' : 'Wholesale'} · Placed{' '}
                  {new Date(order.placedAt).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </AppText>
              </View>
              <AppText variant="smallStrong" style={styles.figure}>
                {formatMoney(order.totals?.grandTotal)}
              </AppText>
            </Pressable>
          ))}
        </>
      )}
    </Card>
  );
}

/* -------------------------------------------------------------------------- */

const CATALOGUE_STATUSES = [
  { status: 'PUBLISHED', label: 'Live' },
  { status: 'PENDING_REVIEW', label: 'Under review' },
  { status: 'DRAFT', label: 'Draft' },
  { status: 'REJECTED', label: 'Rejected' },
  { status: 'ARCHIVED', label: 'Archived' },
];

function CatalogueOverview({ go }: { go: Go }) {
  const recent = useRecentSellerProducts();
  const products = recent.data ?? [];

  return (
    <Card testID="hub-catalogue">
      <PanelTitle title="Catalogue" actionLabel="Manage products" onAction={() => go('/vendor/products')} />

      <View style={styles.statusGrid}>
        {CATALOGUE_STATUSES.map((entry) => (
          <StatusCount key={entry.status} status={entry.status} label={entry.label} />
        ))}
      </View>

      {recent.isPending ? (
        <RowSkeletons count={3} />
      ) : recent.isError ? (
        <QuietRetry
          message="Your products could not be loaded just now."
          fetching={recent.isFetching}
          onRetry={() => void recent.refetch()}
        />
      ) : products.length === 0 ? (
        <InlineEmpty
          title="No products yet"
          description="List your first product and submit it for review."
          actionLabel="Add product"
          onAction={() => go('/vendor/product/new')}
        />
      ) : (
        <>
          <AppText variant="overline" color={colors.muted} style={{ marginTop: spacing.md }}>
            RECENTLY UPDATED
          </AppText>
          {products.map((product) => (
            <Pressable
              key={product.id}
              onPress={() => go(`/vendor/product/${product.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`${product.name}, ${product.status}`}
              testID={`hub-product-${product.id}`}
              style={({ pressed }) => [styles.listRow, pressed && { opacity: 0.85 }]}
            >
              <Thumb uri={product.media?.[0]?.url} size={44} />
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="smallStrong" numberOfLines={1}>
                  {product.name}
                </AppText>
                <AppText variant="caption" color={colors.muted} numberOfLines={1}>
                  SKU {product.sku}
                  {(product.channels ?? []).map((channel) => ` · ${CHANNEL_LABEL[channel] ?? channel}`).join('')}
                </AppText>
              </View>
              <Badge label={product.status} tone={PRODUCT_STATUS_TONE[product.status] ?? 'neutral'} />
            </Pressable>
          ))}
        </>
      )}
    </Card>
  );
}

function StatusCount({ status, label }: { status: string; label: string }) {
  const query = useSellerProductCount(status);

  return (
    <View style={styles.statusCell} testID={`catalogue-count-${status}`}>
      <AppText variant="caption" color={colors.muted} numberOfLines={1}>
        {label}
      </AppText>
      {query.isPending ? (
        <Skeleton width={28} height={20} />
      ) : (
        <AppText variant="bodyStrong" style={styles.figure}>
          {query.isError ? '—' : String(query.data ?? 0)}
        </AppText>
      )}
    </View>
  );
}

/* -------------------------------------------------------------------------- */

function InventoryAlerts({ go }: { go: Go }) {
  const query = useLowStock();
  const rows = query.data?.items ?? [];
  const total = query.data?.total ?? 0;

  return (
    <Card testID="hub-inventory-alerts">
      <PanelTitle title="Inventory alerts" actionLabel="Inventory" onAction={() => go('/vendor/inventory')} />

      {query.isPending ? (
        <RowSkeletons count={2} />
      ) : query.isError ? (
        <QuietRetry
          message="Stock levels could not be loaded just now."
          fetching={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : rows.length === 0 ? (
        <AppText variant="small" color={colors.muted}>
          No tracked product is at or under its low-stock threshold.
        </AppText>
      ) : (
        <>
          {rows.map((row) => (
            <View key={row.id} style={styles.listRow} testID={`hub-low-stock-${row.productId}`}>
              <Thumb uri={row.product?.image} size={40} />
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="smallStrong" numberOfLines={1}>
                  {row.product?.name ?? 'Product'}
                </AppText>
                {/* The server's figure, displayed. */}
                <AppText variant="caption" color={colors.muted} style={styles.figure}>
                  {row.totals?.available ?? 0} available
                </AppText>
              </View>
              {row.isOutOfStock ? (
                <Badge label="Out of stock" tone="danger" />
              ) : (
                <Badge label="Low" tone="warning" />
              )}
            </View>
          ))}
          {total > rows.length ? (
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              Showing {rows.length} of {total}.
            </AppText>
          ) : null}
        </>
      )}
    </Card>
  );
}

/* ========================================================================== *
 * Small pieces
 * ========================================================================== */

function Chevron() {
  return (
    <AppText variant="heading" color={colors.muted} accessibilityElementsHidden importantForAccessibility="no">
      ›
    </AppText>
  );
}

function LinkRow({
  label,
  count,
  countTone = 'info',
  onPress,
  testID,
}: {
  label: string;
  count?: number;
  countTone?: 'info' | 'warning';
  onPress: () => void;
  testID: string;
}) {
  const waiting = (count ?? 0) > 0;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={waiting ? `${label}, ${count}` : label}
      testID={testID}
      style={({ pressed }) => [styles.linkRow, pressed && { opacity: 0.85 }]}
    >
      <AppText variant="bodyStrong" style={{ flex: 1 }}>
        {label}
      </AppText>
      {waiting ? <Badge label={String(count)} tone={countTone} /> : null}
      <Chevron />
    </Pressable>
  );
}

function PanelTitle({
  title,
  actionLabel,
  onAction,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <Row justify="space-between" style={{ marginBottom: spacing.sm }}>
      <AppText variant="heading" accessibilityRole="header" style={{ flex: 1 }}>
        {title}
      </AppText>
      {actionLabel && onAction ? (
        <Pressable
          onPress={onAction}
          hitSlop={12}
          accessibilityRole="link"
          accessibilityLabel={`${actionLabel}: ${title}`}
        >
          <AppText variant="smallStrong" color={colors.primary}>
            {actionLabel} →
          </AppText>
        </Pressable>
      ) : null}
    </Row>
  );
}

function Thumb({ uri, size }: { uri?: string | null; size: number }) {
  const box = { width: size, height: size, borderRadius: radius.md, backgroundColor: colors.surfaceSunken };

  return uri ? (
    <Image
      source={{ uri }}
      style={box}
      contentFit="cover"
      transition={150}
      cachePolicy="memory-disk"
      accessibilityIgnoresInvertColors
    />
  ) : (
    <View style={box} />
  );
}

function InlineEmpty({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      <View>
        <AppText variant="smallStrong">{title}</AppText>
        <AppText variant="small" color={colors.muted}>
          {description}
        </AppText>
      </View>
      <Button title={actionLabel} variant="secondary" size="sm" fullWidth={false} onPress={onAction} />
    </View>
  );
}

function QuietRetry({
  message,
  fetching,
  onRetry,
}: {
  message: string;
  fetching: boolean;
  onRetry: () => void;
}) {
  return (
    <View style={{ gap: spacing.sm }}>
      <AppText variant="small" color={colors.muted}>
        {message}
      </AppText>
      <Button
        title="Try again"
        variant="secondary"
        size="sm"
        fullWidth={false}
        loading={fetching}
        onPress={onRetry}
      />
    </View>
  );
}

function RowSkeletons({ count }: { count: number }) {
  return (
    <View style={{ gap: spacing.md }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Array.from({ length: count }, (_, row) => (
        <Row key={row} gap={spacing.md}>
          <Skeleton width={40} height={40} rounded={radius.md} />
          <View style={{ flex: 1, gap: spacing.sm }}>
            <Skeleton width={160} height={14} />
            <Skeleton width={96} height={12} />
          </View>
        </Row>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: colors.primaryDeep, borderColor: colors.primaryDeep },
  heroSoft: { marginTop: spacing.sm, opacity: 0.85 },
  figure: { fontVariant: ['tabular-nums'] },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: 2,
  },
  track: {
    height: 8,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSunken,
    overflow: 'hidden',
    marginVertical: spacing.md,
  },
  trackFill: { height: '100%', borderRadius: radius.pill, backgroundColor: colors.primary },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    minHeight: 44,
  },
  stepDone: { borderColor: colors.successBorder, backgroundColor: colors.successSurface },
  stepMark: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSunken,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 48,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingVertical: spacing.sm,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingVertical: spacing.md,
  },
  statusGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  statusCell: {
    flexGrow: 1,
    flexBasis: '30%',
    backgroundColor: colors.surfaceMuted,
    borderRadius: radius.md,
    padding: spacing.sm,
    gap: 2,
  },
});
