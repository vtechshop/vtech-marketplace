import React, { useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import { BidForm } from '../../src/components/ads/BidForm';
import { Fact, Facts, Pager } from '../../src/components/ads/parts';
import {
  auctionStatus,
  bidStatus,
  dateTimeLabel,
  monthLabel,
  outcomeOf,
  standingOf,
} from '../../src/features/spaces/bookingDisplay';
import {
  useFlatCategories,
  useMyAdBids,
  useVendorAuctions,
  type VendorAuction,
} from '../../src/features/spaces/useSpaces';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  PLACEMENT AUCTIONS — `pages/vendor/VendorAdAuctions.jsx`
 * ==========================================================================
 *
 * Bidding in the monthly sponsored-space auctions.
 *
 * WHAT THIS SCREEN SHOWS is only what the seller's auction API returns: the
 * space, the month, the bidding window, the reserve, the highest bid's AMOUNT,
 * how many bids there are, and this seller's own standing and outcome. It never
 * shows who else is bidding — the API does not send it, and nothing here asks.
 *
 * WHAT IT LEAVES TO THE SERVER is the rules. The form sends the amount and, if
 * the server refuses it — below the reserve, not enough above the leader, the
 * window closed, the account not in good standing — shows the server's own
 * reason. A form that pre-judged a bid would sooner or later disagree with the
 * rule it was imitating.
 *
 * Winning is paid for under Sponsored placements, not here; a won auction
 * links there with its amount and deadline.
 */

const VIEWS = [
  { key: 'open', label: 'Open for bidding', status: 'OPEN' as string | undefined },
  { key: 'all', label: 'Recent results', status: undefined },
  // Only this seller's own bids — `?tab=bids` opens it directly.
  { key: 'bids', label: 'My bids', status: undefined },
];

function AuctionCard({
  auction,
  categoryName,
  myHighest,
}: {
  auction: VendorAuction;
  categoryName: string | undefined;
  /** This seller's own highest bid here, from their own bid history. */
  myHighest: number | null;
}) {
  const router = useRouter();

  const status = auctionStatus(auction.status);
  const standing = standingOf(auction, myHighest);
  const outcome = outcomeOf(auction, myHighest);
  const where =
    auction.space?.placement === 'CATEGORY'
      ? `Category page${categoryName ? ` — ${categoryName}` : ''}`
      : auction.space?.placement === 'HOME'
        ? 'Home page'
        : null;
  const name = auction.space?.name ?? 'Sponsored space';
  const open = () => router.push(`/vendor/ad-auction/${auction.id}` as never);

  return (
    <Card testID={`auction-${auction.id}`} style={{ gap: spacing.md }}>
      <Pressable
        onPress={open}
        accessibilityRole="link"
        accessibilityLabel={`Open ${name}, ${monthLabel(auction.period)}`}
        testID={`auction-open-${auction.id}`}
        style={{ gap: spacing.xs }}
      >
        <AppText variant="bodyStrong" color={colors.primaryDeep}>
          {name}
        </AppText>
        <Row style={{ flexWrap: 'wrap' }}>
          <Badge label={status.label} tone={status.tone} testID={`auction-status-${auction.id}`} />
          {standing ? (
            <Badge label={standing.label} tone={standing.tone} testID={`auction-standing-${auction.id}`} />
          ) : null}
        </Row>
        <AppText variant="small" color={colors.muted}>
          {monthLabel(auction.period)}
          {where ? ` · ${where}` : ''}
        </AppText>
      </Pressable>

      <Facts>
        <Fact label="Reserve" value={auction.reservePrice > 0 ? formatMoney(auction.reservePrice) : 'None'} />
        <Fact
          label="Highest bid"
          value={auction.highestBidAmount != null ? formatMoney(auction.highestBidAmount) : 'No bids yet'}
          testID={`auction-highest-${auction.id}`}
        />
        <Fact label="Bids" value={String(auction.bidCount ?? 0)} />
        <Fact
          label={auction.status === 'OPEN' ? 'Bidding closes' : 'Bidding closed'}
          value={dateTimeLabel(auction.bidsCloseAt)}
        />
        {myHighest != null ? (
          <Fact label="Your highest bid" value={formatMoney(myHighest)} testID={`auction-mine-${auction.id}`} />
        ) : null}
      </Facts>

      {outcome ? (
        <Alert tone="info" title={outcome.title}>
          {outcome.body}
        </Alert>
      ) : null}

      {auction.youWon ? (
        <Alert tone="success" title={`You won ${monthLabel(auction.period)}`} testID={`auction-won-${auction.id}`}>
          <AppText variant="small" color={colors.inkSoft}>
            Winning bid {formatMoney(auction.winningAmount ?? 0)}
            {auction.paymentDeadlineAt ? ` — pay by ${dateTimeLabel(auction.paymentDeadlineAt)}` : ''}.
          </AppText>
          <View style={{ marginTop: spacing.sm }}>
            <Button
              title="Pay for this placement"
              size="sm"
              fullWidth={false}
              onPress={() => router.push('/vendor/ad-bookings' as never)}
              testID={`auction-pay-${auction.id}`}
            />
          </View>
        </Alert>
      ) : null}

      {/* `isBiddable` is the server's answer; the bid route decides again anyway. */}
      {auction.isBiddable ? <BidForm auction={auction} testID={`bid-${auction.id}`} /> : null}
    </Card>
  );
}

function MyBids() {
  const [page, setPage] = useState(1);
  const bids = useMyAdBids({ page, limit: 50 });
  const items = bids.data?.items ?? [];
  const error = bids.error as ApiError | null;

  return (
    <Card testID="my-bids">
      <AppText variant="heading" accessibilityRole="header">
        Your bids
      </AppText>
      <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
        Every bid you have placed, newest first.
      </AppText>

      {bids.isPending ? (
        <AppText variant="small" color={colors.muted}>
          Loading your bids…
        </AppText>
      ) : bids.isError ? (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="small" color={colors.muted}>
            {error?.message ?? 'Your bids could not be loaded just now.'}
          </AppText>
          {error?.isRetryable ? (
            <Button
              title="Try again"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => void bids.refetch()}
            />
          ) : null}
        </View>
      ) : items.length === 0 ? (
        <AppText variant="small" color={colors.muted} testID="my-bids-empty">
          You have not placed a bid yet.
        </AppText>
      ) : (
        items.map((bid, index) => {
          const state = bidStatus(bid.status);
          return (
            <View key={bid.id} testID={`my-bid-${bid.id}`}>
              {index > 0 ? <Divider /> : null}
              <Row justify="space-between" align="flex-start">
                <View style={{ flex: 1 }}>
                  <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                    {formatMoney(bid.amount)}
                  </AppText>
                  <AppText variant="caption" color={colors.muted}>
                    {monthLabel(bid.period)} · {dateTimeLabel(bid.placedAt)}
                  </AppText>
                </View>
                <Badge label={state.label} tone={state.tone} />
              </Row>
            </View>
          );
        })
      )}

      <Pager pagination={bids.data?.pagination} onPage={setPage} busy={bids.isFetching} testID="my-bids-pager" />
    </Card>
  );
}

export default function VendorAdAuctions() {
  const router = useRouter();
  const { tab } = useLocalSearchParams<{ tab?: string }>();

  // `/vendor/ad-auctions?tab=bids` opens on the seller's own bids.
  const requested = Array.isArray(tab) ? tab[0] : tab;
  const [view, setView] = useState(VIEWS.some((entry) => entry.key === requested) ? requested! : 'open');
  const [page, setPage] = useState(1);

  const status = VIEWS.find((entry) => entry.key === view)?.status;
  const auctions = useVendorAuctions({ page, limit: 20, ...(status ? { status } : {}) });
  // The first page of this seller's own bids: where "your highest bid" comes from.
  const myBids = useMyAdBids();
  const categories = useFlatCategories();

  const categoryName = (id: string | null | undefined) =>
    id ? categories.data?.find((category) => category.id === id)?.name : undefined;

  // Your own highest bid per auction, from your own bid history — the list
  // endpoint reports whether you lead, not the figure you last offered.
  const myHighest = new Map<string, number>();
  for (const bid of myBids.data?.items ?? []) {
    if (bid.auctionId && (myHighest.get(bid.auctionId) ?? 0) < bid.amount) {
      myHighest.set(bid.auctionId, bid.amount);
    }
  }

  const showAuctions = view !== 'bids';
  const error = auctions.error as ApiError | null;
  const items = showAuctions && !auctions.isError ? (auctions.data?.items ?? []) : [];

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'Placement auctions' }} />
      <FlatList
        data={items}
        keyExtractor={(auction) => auction.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        refreshing={(auctions.isRefetching && !auctions.isPlaceholderData) || myBids.isRefetching}
        onRefresh={() => {
          void auctions.refetch();
          void myBids.refetch();
        }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <PageHeader
              title="Placement auctions"
              description="Bid for a sponsored space for one month. The highest bid when bidding closes wins the month; you then pay for it under Sponsored placements."
            />
            <Pressable
              onPress={() => router.push('/vendor/ad-bookings' as never)}
              hitSlop={12}
              accessibilityRole="link"
              accessibilityLabel="Your placements"
              testID="auctions-to-bookings"
            >
              <AppText variant="smallStrong" color={colors.primary}>
                Your placements →
              </AppText>
            </Pressable>

            <Row style={{ flexWrap: 'wrap' }}>
              {VIEWS.map((entry) => (
                <Chip
                  key={entry.key}
                  label={entry.label}
                  selected={view === entry.key}
                  onPress={() => {
                    setView(entry.key);
                    setPage(1);
                  }}
                  testID={`auctions-tab-${entry.key}`}
                />
              ))}
            </Row>
          </View>
        }
        ListEmptyComponent={
          !showAuctions ? null : auctions.isPending ? (
            <Loading label="Loading auctions…" />
          ) : auctions.isError ? (
            <ErrorState
              title="Could not load the auctions"
              message={error?.message}
              onRetry={error?.isRetryable ? () => void auctions.refetch() : undefined}
              testID="auctions-error"
            />
          ) : (
            <EmptyState
              title={view === 'open' ? 'No auctions are open right now' : 'No auctions to show yet'}
              description={
                view === 'open'
                  ? 'Monthly auctions open ahead of each month. Check back soon.'
                  : 'Auctions appear here once bidding has opened.'
              }
            />
          )
        }
        renderItem={({ item }) => (
          <AuctionCard
            auction={item}
            categoryName={categoryName(item.space?.categoryId)}
            myHighest={myHighest.get(item.id) ?? null}
          />
        )}
        ListFooterComponent={
          <View style={{ gap: spacing.md }}>
            {showAuctions && !auctions.isError ? (
              <Pager
                pagination={auctions.data?.pagination}
                onPage={setPage}
                busy={auctions.isFetching}
                testID="auctions-pager"
              />
            ) : null}
            <MyBids />
          </View>
        }
      />
    </KeyboardAvoidingView>
  );
}
