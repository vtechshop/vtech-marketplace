import React from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ApiError } from '../../../src/api/client';
import { BidForm } from '../../../src/components/ads/BidForm';
import { Fact, Facts } from '../../../src/components/ads/parts';
import {
  AUCTION_DETAIL_TONES,
  PLACEMENT_LABELS,
  auctionStatus,
  dateTimeLabel,
  monthLabel,
} from '../../../src/features/spaces/bookingDisplay';
import { useVendorAuction } from '../../../src/features/spaces/useSpaces';
import { formatMoney } from '../../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  ONE AUCTION, AND THE BID FORM — `pages/vendor/VendorAdAuctionDetail.jsx`
 * ==========================================================================
 *
 * WHAT THIS SCREEN DECIDES: NOTHING. The reserve, the increment, the bidding
 * window and the seller's standing are all applied by the server when a bid is
 * placed (see `BidForm`). `minimumNextBid` is DISPLAYED, not computed.
 *
 * A seller may bid again whether or not they currently lead; the server
 * requires the new amount to clear the increment either way and says so plainly
 * when it is their own bid they are failing to beat.
 *
 * NO RIVAL IS EVER NAMED. The payload carries `highestBidAmount` and no bidder,
 * so there is nothing here to leak even by accident.
 */
export default function VendorAdAuctionDetail() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const auctionId = Array.isArray(id) ? id[0] : id;

  const query = useVendorAuction(auctionId);
  const backToAuctions = () => router.replace('/vendor/ad-auctions' as never);

  if (query.isPending) {
    return (
      <>
        <Stack.Screen options={{ title: 'Auction' }} />
        <Loading label="Loading auction…" />
      </>
    );
  }

  const auction = query.data;

  if (query.isError || !auction) {
    const error = query.error as ApiError | null;
    return (
      <>
        <Stack.Screen options={{ title: 'Auction' }} />
        <ErrorState
          title="Could not load this auction"
          message={error?.message}
          onRetry={error?.isRetryable ? () => void query.refetch() : undefined}
          testID="auction-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button title="Back to auctions" variant="secondary" onPress={backToAuctions} testID="auction-back" />
        </View>
      </>
    );
  }

  const minimum = auction.minimumNextBid ?? auction.reservePrice ?? null;
  const bidCount = auction.bidCount ?? 0;
  const name = auction.space?.name ?? 'Sponsored placement';
  const placement = auction.space?.placement;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: `Auction — ${auction.space?.name ?? 'placement'}` }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        <View style={{ gap: spacing.sm }}>
          <AppText variant="title" accessibilityRole="header" testID="auction-name">
            {name}
          </AppText>
          <Row style={{ flexWrap: 'wrap' }}>
            <Badge
              label={auctionStatus(auction.status).label}
              tone={AUCTION_DETAIL_TONES[auction.status] ?? 'neutral'}
              testID="auction-status"
            />
            {/* The same wording as the auctions list: this seller's own standing, never anybody else's. */}
            {auction.status === 'OPEN' && auction.youAreHighestBidder ? (
              <Badge label="You're leading" tone="success" testID="auction-standing" />
            ) : null}
            {auction.status === 'OPEN' && !auction.youAreHighestBidder && auction.yourHighestBid != null ? (
              <Badge label="You've been outbid" tone="warning" testID="auction-standing" />
            ) : null}
            {auction.status === 'AWARDED' && !auction.youWon && auction.yourHighestBid != null ? (
              <Badge label="You did not win" tone="neutral" testID="auction-standing" />
            ) : null}
          </Row>
        </View>

        <Card>
          <Facts>
            <Fact label="Placement" value={(placement && PLACEMENT_LABELS[placement]) ?? placement ?? '—'} />
            <Fact label="Month" value={monthLabel(auction.period)} testID="auction-month" />
            <Fact label="Bidding ends" value={dateTimeLabel(auction.bidsCloseAt)} />
            <Fact
              label="Highest bid"
              value={auction.highestBidAmount == null ? 'No bids yet' : formatMoney(auction.highestBidAmount)}
              testID="highest-bid"
            />
            <Fact
              label="Minimum next bid"
              value={minimum === null ? '—' : formatMoney(minimum)}
              testID="minimum-next-bid"
            />
            <Fact
              label="Your highest bid"
              value={auction.yourHighestBid != null ? formatMoney(auction.yourHighestBid) : 'None yet'}
              testID="your-highest-bid"
            />
          </Facts>

          {/* Depth, not identity. */}
          <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.lg }}>
            {bidCount} bid{bidCount === 1 ? '' : 's'} so far. Bidders are not named — you can see the leading amount,
            never who placed it.
          </AppText>
        </Card>

        {auction.youWon ? (
          <Alert tone="success" title="You won this placement" testID="auction-won">
            <AppText variant="small" color={colors.inkSoft}>
              {auction.winningAmount != null ? `Your winning bid was ${formatMoney(auction.winningAmount)}. ` : ''}
              {auction.paymentDeadlineAt ? `Pay by ${dateTimeLabel(auction.paymentDeadlineAt)} to keep it.` : ''}
            </AppText>
            <View style={{ marginTop: spacing.sm }}>
              <Button
                title="Go to payment"
                onPress={() => router.push('/vendor/ad-bookings' as never)}
                testID="auction-go-to-payment"
              />
            </View>
          </Alert>
        ) : null}

        <Card>
          <AppText variant="heading" accessibilityRole="header" style={{ marginBottom: spacing.md }}>
            Place a bid
          </AppText>

          {/* `isBiddable` is the server's answer, and the bid route decides again. */}
          {!auction.isBiddable ? (
            <Alert tone="info" testID="bidding-closed">
              {auction.status === 'OPEN'
                ? 'Bidding on this placement is not open right now.'
                : `This auction is ${String(auction.status).toLowerCase()} and is not accepting bids.`}
            </Alert>
          ) : (
            <BidForm auction={auction} testID="bid" />
          )}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
