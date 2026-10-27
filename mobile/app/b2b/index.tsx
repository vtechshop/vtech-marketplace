import React, { useMemo } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  useConversations,
  useDisputes,
  useRfqPage,
  useRfqSummary,
  useWholesaleCategories,
  useWholesaleProducts,
} from '../../src/features/b2b/useB2B';
import { B2B_PERMISSIONS, groupWholesaleCategories, hasPermission } from '../../src/features/b2b/display';
import { useAuth } from '../../src/auth/AuthProvider';
import { BecomeBusinessBuyer } from '../../src/components/b2b/BecomeBusinessBuyer';
import { LoadError, Overline } from '../../src/components/b2b/bits';
import { RfqRowCard } from '../../src/components/b2b/RfqRowCard';
import { WholesaleProductCard } from '../../src/components/b2b/WholesaleProductCard';
import { HomeBanners } from '../../src/components/HomeBanners';
import { useStorefrontBanners } from '../../src/features/banners/useBanners';
import {
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  Loading,
  Row,
  SectionHeader,
  Skeleton,
  colors,
  radius,
  spacing,
} from '../../src/ui';
import type { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  WHOLESALE HOME
 * ==========================================================================
 *
 * The wholesale side's home — the phone's `/b2b`: the way into a request for
 * quotation, where the buyer's requests stand, the categories and listings the
 * wholesale catalogue actually holds, and the buyer's most recent requests.
 *
 * WHO IS LOOKING, AND WHAT THEY MAY ASK FOR. This screen is open to every
 * signed-in account, but the procurement endpoints belong to
 * `b2b:quote:request`. So the privileged queries are switched OFF for a
 * browse-only visitor rather than fired and allowed to 403, and that visitor is
 * told plainly what the missing half is — and given the way to get it.
 *
 * Every number here is the server's: the counts are `rfqs/summary`, counted
 * over the same rows the filtered list shows. Nothing is added up on the phone.
 */

/** The sequence every wholesale purchase follows here. Numbered because it IS an order. */
const FLOW = [
  { title: 'Find a product', text: 'Wholesale price, MOQ, tiers and lead time.' },
  { title: 'Request a quote', text: 'Your quantity, target price and delivery.' },
  { title: 'Supplier quotes', text: 'A priced quotation for your request.' },
  { title: 'Review', text: 'Compare offers, ask questions.' },
  { title: 'Negotiate', text: 'Counter, accept or decline.' },
  { title: 'B2B order', text: 'The agreed terms become an order.' },
];

/** Where the buyer's requests stand — each a way into the list, filtered. */
const COUNTS = [
  { view: 'action', label: 'Action required' },
  { view: 'waiting', label: 'Waiting on suppliers' },
  { view: 'negotiating', label: 'Negotiating' },
  { view: 'accepted', label: 'Accepted' },
];

/** The page's edge and the grid's gap — the retail Home grid's. */
const PAGE_PADDING = spacing.lg;
const GRID_GAP = spacing.md;

export default function B2BHome() {
  const router = useRouter();
  // Two columns, as on the retail grid: the cell's width from the screen's.
  const { width } = useWindowDimensions();
  const cardWidth = Math.floor((width - PAGE_PADDING * 2 - GRID_GAP) / 2);
  const { user } = useAuth();
  const canTransact = hasPermission(user, B2B_PERMISSIONS.quoteRequest);

  const summary = useRfqSummary(canTransact);
  const rfqs = useRfqPage(3, canTransact);
  const conversations = useConversations(canTransact);
  const disputes = useDisputes(canTransact);

  // The administrator's Wholesale Home banners — the website's B2B list, from the same endpoint.
  const banners = useStorefrontBanners('B2B');

  const products = useWholesaleProducts({ page: 1, limit: 60 });
  const categories = useWholesaleCategories();

  const listings = useMemo(() => products.data?.items ?? [], [products.data]);
  // Counted only when every listing was counted — a count of one page is not a count.
  const complete = Boolean(products.data?.pagination) && (products.data?.pagination?.totalPages ?? 2) <= 1;
  const groups = useMemo(
    () => groupWholesaleCategories(listings, categories.data),
    [listings, categories.data],
  );

  const refreshing = products.isRefetching || rfqs.isRefetching || summary.isRefetching;
  const refresh = () => {
    void banners.refetch();
    void products.refetch();
    if (canTransact) {
      void rfqs.refetch();
      void summary.refetch();
      void conversations.refetch();
      void disputes.refetch();
    }
  };

  const unread = (conversations.data?.pages[0]?.items ?? []).some(
    (conversation) => conversation.unreadCount > 0,
  );
  const openDispute = (disputes.data?.pages[0]?.items ?? []).some((dispute) => dispute.isLive);

  return (
    <ScrollView
      contentContainerStyle={{ padding: PAGE_PADDING, gap: spacing.xl, paddingBottom: spacing.xxxl }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />}
      testID="b2b-home"
    >
      <Stack.Screen options={{ title: 'Wholesale' }} />

      {/* ----------------------------------------------------------------- banners */}
      {/*
        The administrator's Wholesale Home banners first — the website's
        Wholesale Home opens with them too. Edge to edge of the page's padding,
        like the retail Home's; nothing at all (no gap) when there are none.
      */}
      {banners.isPending || (banners.data?.length ?? 0) > 0 ? (
        <View style={{ marginHorizontal: -PAGE_PADDING }} testID="b2b-banners">
          <HomeBanners query={banners} inset={PAGE_PADDING} channel="B2B" />
        </View>
      ) : null}

      {/*
        THE ORDER OF THIS SCREEN: the ways in, then the products — the first
        thing a buyer came for — then their procurement (the counts and the
        RFQs, Compare, Quotations, Orders, Messages and Disputes rows), their
        recent requests, the categories, how wholesale buying works, and the
        bulk-purchase note. Every section is the one this screen always had;
        only where it sits has changed.
      */}
      {/* ------------------------------------------------------------------ ways in */}
      {/*
        First, the two ways in — the catalogue, and (for an account that can
        raise one) a request for quotation. One slim row, so the listings below
        are on the first screen.
      */}
      {/* The ways in and the listings are one group: no wide gap between them. */}
      <View style={{ gap: spacing.lg }}>
        <Row gap={spacing.sm}>
          <View style={{ flex: 1 }}>
            <Button
              title={canTransact ? 'Browse catalogue' : 'Browse the wholesale catalogue'}
              variant={canTransact ? 'secondary' : 'primary'}
              size="sm"
              onPress={() => router.push('/b2b/products' as never)}
              testID="b2b-browse-catalogue"
            />
          </View>
          {/* Offered only to an account that can actually raise one. */}
          {canTransact ? (
            <View style={{ flex: 1 }}>
              <Button
                title="Request a quote"
                size="sm"
                onPress={() => router.push('/b2b/rfq/new' as never)}
                testID="b2b-request-quote"
              />
            </View>
          ) : null}
        </Row>

        {/* ------------------------------------------------------------------ listings */}
        <View style={{ gap: spacing.sm }}>
          <SectionHeader
            title="Wholesale listings"
            description="The newest wholesale listings, with their published terms."
            actionLabel="View all listings"
            onAction={() => router.push('/b2b/products' as never)}
            testID="b2b-all-listings"
          />
          {products.isPending ? (
            <View style={styles.grid} accessibilityLabel="Loading wholesale listings…">
              {[0, 1, 2, 3].map((key) => (
                <View key={key} style={{ width: cardWidth }}>
                  <Skeleton height={Math.round(cardWidth * 1.55)} rounded={radius.lg} />
                </View>
              ))}
            </View>
          ) : null}
          {products.isError ? (
            <LoadError error={products.error as ApiError} onRetry={() => void products.refetch()} />
          ) : null}
          {products.isSuccess && listings.length === 0 ? (
            <EmptyState
              title="No wholesale listings yet"
              description="Suppliers have not published anything for wholesale."
            />
          ) : null}
          {/* The newest six, two to a row — the retail grid's shape. */}
          {listings.length > 0 ? (
            <View style={styles.grid} testID="b2b-listings-grid">
              {listings.slice(0, 6).map((product) => (
                <View key={product.id} style={{ width: cardWidth }} testID={`b2b-listing-cell-${product.id}`}>
                  <WholesaleProductCard product={product} layout="grid" />
                </View>
              ))}
            </View>
          ) : null}
        </View>
      </View>

      {/* ------------------------------------------------- procurement, or how to get it */}
      {canTransact ? (
        <Card testID="b2b-procurement">
          <Overline color={colors.trade}>Your procurement</Overline>
          <View style={styles.counts}>
            {COUNTS.map(({ view, label }) => {
              const value = summary.data?.[view];
              const urgent = view === 'action' && (value ?? 0) > 0;
              return (
                <Pressable
                  key={view}
                  onPress={() => router.push({ pathname: '/b2b/rfqs', params: { view } })}
                  accessibilityRole="button"
                  accessibilityLabel={`${label}: ${value ?? 0}`}
                  testID={`b2b-count-${view}`}
                  style={({ pressed }) => [
                    styles.count,
                    urgent && { backgroundColor: colors.primary, borderColor: colors.primary },
                    pressed && { opacity: 0.85 },
                  ]}
                >
                  <AppText
                    variant="title"
                    color={urgent ? colors.onPrimary : colors.ink}
                    style={{ fontVariant: ['tabular-nums'] }}
                  >
                    {summary.isPending ? '…' : summary.isError ? '—' : String(value ?? 0)}
                  </AppText>
                  <AppText variant="caption" color={urgent ? colors.onPrimary : colors.muted}>
                    {label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>

          <View style={{ marginTop: spacing.md }}>
            <NavRow
              label="RFQs & quotations"
              hint="Every request and its negotiation"
              onPress={() => router.push('/b2b/rfqs')}
              testID="b2b-requests-for-quote"
            />
            <NavRow
              label="Compare"
              hint="Quotations for one request, side by side"
              onPress={() => router.push('/b2b/compare' as never)}
              testID="b2b-compare"
            />
            <NavRow
              label="Quotations"
              hint="What suppliers have answered"
              onPress={() => router.push('/b2b/quotations')}
              testID="b2b-quotations"
            />
            <NavRow
              label="Wholesale orders"
              hint="Track your wholesale orders"
              onPress={() => router.push('/b2b/orders')}
              testID="b2b-wholesale-orders"
            />
            <NavRow
              label="Messages"
              hint="Clarifications with your suppliers"
              badge={unread ? 'New' : undefined}
              onPress={() => router.push('/b2b/conversations')}
              testID="b2b-messages"
            />
            <NavRow
              label="Disputes"
              hint="Complaints you have raised about a wholesale order"
              badge={openDispute ? 'Open' : undefined}
              onPress={() => router.push('/b2b/disputes')}
              testID="b2b-disputes"
            />
          </View>
        </Card>
      ) : (
        /*
          The browse-only panel. A retail customer, a seller or an affiliate
          sees the wholesale marketplace and is told plainly what the missing
          half is, rather than being shown four counters reading "—".
        */
        <Card testID="b2b-browse-only">
          <Overline color={colors.trade}>Buying wholesale</Overline>
          <AppText variant="small" color={colors.inkSoft} style={{ marginVertical: spacing.sm }}>
            You can browse every wholesale listing here. Requesting quotes, negotiating and placing wholesale
            orders need a business buyer account.
          </AppText>
          <BecomeBusinessBuyer />
        </Card>
      )}

      {/* ------------------------------------------------------------------ recent requests */}
      {canTransact ? (
        <View style={{ gap: spacing.md }}>
          <SectionHeader
            title="Your recent requests"
            actionLabel="All requests"
            onAction={() => router.push('/b2b/rfqs')}
            testID="b2b-all-requests"
          />
          {rfqs.isPending ? <Loading label="Loading your requests…" /> : null}
          {rfqs.isError ? (
            <LoadError error={rfqs.error as ApiError} onRetry={() => void rfqs.refetch()} />
          ) : null}
          {rfqs.data?.items.length === 0 ? (
            <View style={styles.dashed}>
              <AppText variant="small" color={colors.muted}>
                No requests yet. Find a product in the catalogue and request a quote — the supplier’s answer
                will appear here.
              </AppText>
            </View>
          ) : null}
          {rfqs.data?.items.map((row) => <RfqRowCard key={row.id} row={row} />)}
        </View>
      ) : null}

      {/* ------------------------------------------------------------------ categories */}
      {groups.length > 0 ? (
        <View style={{ gap: spacing.md }}>
          <SectionHeader
            title="Wholesale categories"
            description="Where the wholesale listings are filed, grouped under their parent category."
          />
          {groups.map((group) => (
            <Card key={group.id ?? 'top'}>
              <Overline color={colors.trade}>{group.name}</Overline>
              {group.children.map((child) => (
                <Pressable
                  key={child.id}
                  onPress={() => router.push({ pathname: '/b2b/products', params: { category: child.id } } as never)}
                  accessibilityRole="link"
                  accessibilityLabel={
                    complete ? `${child.name}, ${child.count} ${child.count === 1 ? 'listing' : 'listings'}` : child.name
                  }
                  testID={`b2b-category-${child.id}`}
                  style={styles.category}
                >
                  <AppText variant="smallStrong" style={{ flex: 1 }}>
                    {child.name}
                  </AppText>
                  {complete ? (
                    <Badge label={`${child.count} ${child.count === 1 ? 'listing' : 'listings'}`} />
                  ) : null}
                </Pressable>
              ))}
            </Card>
          ))}
        </View>
      ) : null}

      {/* ---------------------------------------------------- how wholesale works: the intro */}
      <View style={styles.hero}>
        <Overline color={colors.tradeBorder}>B2B wholesale · Procurement</Overline>
        <AppText variant="display" color={colors.onPrimary} accessibilityRole="header">
          Source in bulk, at prices you negotiate
        </AppText>
        <AppText variant="small" color={colors.tradeSurface}>
          Compare suppliers’ published wholesale terms — MOQ, volume tiers, lead time — then send a request
          for quotation and agree the price before you order.
        </AppText>
      </View>

      {/* ------------------------------------------------------------------ how it works */}
      <View style={{ gap: spacing.sm }} accessibilityLabel="How wholesale buying works">
        {FLOW.map((step, index) => (
          <Row key={step.title} gap={spacing.md} align="flex-start" style={styles.step}>
            <View style={styles.stepNumber}>
              <AppText variant="caption" color={colors.onPrimary} style={{ fontWeight: '700' }}>
                {index + 1}
              </AppText>
            </View>
            <View style={{ flex: 1 }}>
              <AppText variant="smallStrong">{step.title}</AppText>
              <AppText variant="caption" color={colors.muted}>
                {step.text}
              </AppText>
            </View>
          </Row>
        ))}
      </View>

      {/* ------------------------------------------------------------------ bulk purchase */}
      {canTransact ? (
        <Card>
          <Overline color={colors.trade}>Bulk purchase</Overline>
          <AppText variant="heading" style={{ marginTop: spacing.xs }}>
            Buying several products from one supplier? Put them in one request.
          </AppText>
          <AppText variant="small" color={colors.muted} style={{ marginVertical: spacing.sm }}>
            An RFQ can carry several lines from the same supplier, each with its own quantity and target
            price. The supplier answers with one quotation you can negotiate line by line.
          </AppText>
          <Button
            title="Start an RFQ"
            onPress={() => router.push('/b2b/rfq/new' as never)}
            testID="b2b-start-rfq"
          />
        </Card>
      ) : null}
    </ScrollView>
  );
}

function NavRow({
  label,
  hint,
  badge,
  onPress,
  testID,
}: {
  label: string;
  hint: string;
  badge?: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={`${label}. ${hint}`}
      testID={testID}
      style={({ pressed }) => [styles.navRow, pressed && { backgroundColor: colors.surfaceMuted }]}
    >
      <View style={{ flex: 1 }}>
        <AppText variant="bodyStrong">{label}</AppText>
        <AppText variant="caption" color={colors.muted}>
          {hint}
        </AppText>
      </View>
      {badge ? <Badge label={badge} tone="brand" /> : null}
      <AppText variant="body" color={colors.muted}>
        ›
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Two columns: each cell is half the row less the gap; rows wrap.
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GRID_GAP, rowGap: GRID_GAP },
  hero: {
    backgroundColor: colors.trade,
    borderRadius: radius.xl,
    padding: spacing.xl,
    gap: spacing.sm,
  },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  count: {
    flexBasis: '47%',
    flexGrow: 1,
    minHeight: 72,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    justifyContent: 'center',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 56,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  step: {
    borderWidth: 1,
    borderColor: colors.tradeBorder,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    padding: spacing.md,
  },
  stepNumber: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.trade,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dashed: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.tradeBorder,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    padding: spacing.lg,
  },
  category: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
