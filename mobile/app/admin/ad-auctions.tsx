import React, { useState } from 'react';
import { View } from 'react-native';
import { AdminGate, AdminScroll, Field, FieldGrid, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { AUCTION_STATUS_FILTERS, auctionLabel, auctionTone } from '../../src/features/admin/ads/display';
import {
  useAuctionBids,
  useAwardAuction,
  useCancelAuction,
  useCloseAuction,
  useRunAuctionHousekeeping,
  useSpaceAuctions,
  type AdminAuction,
} from '../../src/features/admin/ads/useSpaces';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import { dateOnly, dateTime, fieldErrorsOf, messageOf } from '../../src/features/admin/finance/shared';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  PLACEMENT AUCTIONS — `pages/admin/AdminSpaceAuctions.jsx`
 * ==========================================================================
 *
 * One sponsored space, one month, one winner. An administrator watches the
 * bidding, sees WHO bid, and can close or award early.
 *
 * THIS IS THE ONE SURFACE THAT SHOWS BIDDER IDENTITY
 * --------------------------------------------------
 * The vendor side publishes the leading AMOUNT and nothing else — not the
 * bidder, not the list. That asymmetry is enforced by the server rendering two
 * different objects, so nothing on this screen could leak into a vendor
 * response even if it were drawn there by mistake.
 *
 * NOTHING HERE DECIDES AN OUTCOME
 * -------------------------------
 * Close and award call the same service path the scheduler calls, so a manual
 * intervention cannot produce a result the automatic sweep could not. There is
 * no bid action, because an auction the house can enter is not an auction.
 *
 * The console has no way to reopen a cancelled auction, so cancelling asks first.
 */

function AuctionDetail({ auction }: { auction: AdminAuction }) {
  const bids = useAuctionBids(auction.id);
  const close = useCloseAuction();
  const award = useAwardAuction();
  const cancel = useCancelAuction();

  const [reason, setReason] = useState('');
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  const busy = close.isPending || award.isPending || cancel.isPending;
  const failure = close.error ?? award.error ?? cancel.error;
  const reasonError = fieldErrorsOf(cancel.error).reason;
  const rows = bids.data?.items ?? [];

  return (
    <View style={{ gap: spacing.md, marginTop: spacing.sm }} testID={`auction-detail-${auction.id}`}>
      {failure && !reasonError ? (
        <Alert tone="danger" testID={`auction-failure-${auction.id}`}>
          {messageOf(failure)}
        </Alert>
      ) : null}

      <FieldGrid>
        <Field label="Reserve" value={formatMoney(auction.reservePrice)} />
        <Field label="Bidding closes" value={dateTime(auction.bidsCloseAt)} />
        <Field label="Runs" value={`${dateOnly(auction.periodStart)} — ${dateOnly(auction.periodEnd)}`} />
        <Field
          label="Payment due"
          value={auction.paymentDeadlineAt ? dateTime(auction.paymentDeadlineAt) : null}
        />
        <Field
          label="Settled"
          value={auction.winnerSettledAt ? dateTime(auction.winnerSettledAt) : 'Not yet'}
        />
        <Field label="Winning amount" value={auction.winnerId ? formatMoney(auction.winningAmount) : null} />
      </FieldGrid>
      <View style={{ gap: 2 }}>
        <AppText variant="caption" color={colors.muted}>
          Winner
        </AppText>
        <Mono testID={`auction-winner-${auction.id}`}>{auction.winnerId ?? '—'}</Mono>
      </View>

      <View style={{ gap: spacing.sm }}>
        <AppText variant="smallStrong" accessibilityRole="header">
          Bid history
        </AppText>

        {bids.isPending ? <Loading /> : null}

        {!bids.isPending && bids.isError ? <Alert tone="danger">{messageOf(bids.error)}</Alert> : null}

        {!bids.isPending && !bids.isError && rows.length === 0 ? (
          <AppText variant="small" color={colors.muted}>
            No bids were placed.
          </AppText>
        ) : null}

        {!bids.isPending && !bids.isError
          ? rows.map((row) => (
              <View key={row.id} testID={`bid-${row.id}`} style={{ gap: 2 }}>
                <Row justify="space-between" gap={spacing.sm}>
                  <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                    {formatMoney(row.amount)}
                  </AppText>
                  <Badge label={row.status} tone={row.status === 'WON' ? 'success' : 'neutral'} />
                </Row>
                <Mono>{row.sellerId ?? '—'}</Mono>
                <AppText variant="caption" color={colors.muted}>
                  {dateTime(row.placedAt)}
                </AppText>
              </View>
            ))
          : null}
      </View>

      {auction.status === 'OPEN' ? (
        <Button
          title="Close bidding"
          variant="secondary"
          disabled={busy}
          loading={close.isPending}
          onPress={() => close.mutate({ auctionId: auction.id })}
          testID={`auction-close-${auction.id}`}
        />
      ) : null}

      {auction.status === 'CLOSED' ? (
        <Button
          title="Award"
          disabled={busy}
          loading={award.isPending}
          onPress={() => award.mutate({ auctionId: auction.id })}
          testID={`auction-award-${auction.id}`}
        />
      ) : null}

      {!['CANCELLED', 'UNSOLD'].includes(auction.status) ? (
        <View>
          <Input
            label="Reason"
            value={reason}
            onChangeText={setReason}
            maxLength={500}
            error={reasonError}
            hint="Recorded against the cancellation."
            testID={`auction-reason-${auction.id}`}
          />
          <Button
            title="Cancel auction"
            variant="danger"
            disabled={busy}
            loading={cancel.isPending}
            onPress={() => setConfirmingCancel(true)}
            testID={`auction-cancel-${auction.id}`}
          />
        </View>
      ) : null}

      <ConfirmDialog
        open={confirmingCancel}
        title="Cancel this auction?"
        message={`${auction.space?.name ?? 'This space'} · ${auction.period}. There is no way to reopen a cancelled auction from the console.`}
        confirmLabel="Cancel auction"
        cancelLabel="Keep it"
        destructive
        loading={cancel.isPending}
        onCancel={() => setConfirmingCancel(false)}
        onConfirm={() =>
          cancel.mutate(
            { auctionId: auction.id, reason: reason.trim() || undefined },
            { onSettled: () => setConfirmingCancel(false) },
          )
        }
        testID={`auction-cancel-confirm-${auction.id}`}
      />
    </View>
  );
}

function Auctions() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const auctions = useSpaceAuctions({ page, limit: 20, ...(status && { status }) });
  const housekeeping = useRunAuctionHousekeeping();

  const items = auctions.data?.items ?? [];

  return (
    <AdminScroll refreshing={auctions.isRefetching} onRefresh={() => void auctions.refetch()} testID="admin-ad-auctions">
      <PageHeader
        title="Placement auctions"
        description="One sponsored space, one month, one winner. Bidding is open on amount and closed on identity — vendors never see who they are bidding against."
      />

      <Button
        title="Run housekeeping"
        variant="secondary"
        loading={housekeeping.isPending}
        onPress={() => housekeeping.mutate()}
        testID="auctions-housekeeping"
      />

      {housekeeping.isError ? (
        <Alert tone="danger" testID="auctions-housekeeping-error">
          {messageOf(housekeeping.error)}
        </Alert>
      ) : null}
      {housekeeping.isSuccess ? (
        <Alert tone="success" testID="auctions-housekeeping-done">
          {`Generated ${housekeeping.data?.generated?.created ?? 0} · opened ${
            housekeeping.data?.opened?.opened ?? 0
          } · closed ${housekeeping.data?.closed?.closed ?? 0} · awarded ${housekeeping.data?.awarded?.awarded ?? 0}`}
        </Alert>
      ) : null}

      <Select
        label="Filter by status"
        value={status}
        options={AUCTION_STATUS_FILTERS}
        onChange={(next) => {
          setStatus(next);
          setPage(1);
          setSelectedId(null);
        }}
        testID="auctions-status"
      />

      {auctions.isPending ? <Loading /> : null}

      {/* Guarded before anything reads `data`: a failure is not an empty list. */}
      {!auctions.isPending && auctions.isError ? (
        <QueryError
          title="Could not load auctions"
          error={auctions.error}
          onRetry={() => void auctions.refetch()}
          testID="auctions-error"
        />
      ) : null}

      {!auctions.isPending && !auctions.isError && items.length === 0 ? (
        <EmptyState
          title="No auctions yet"
          description="Auctions are generated three months ahead for every active space. Run housekeeping to create them."
        />
      ) : null}

      {!auctions.isPending && !auctions.isError
        ? items.map((auction) => {
            const open = selectedId === auction.id;
            return (
              <Card key={auction.id} testID={`auction-${auction.id}`} style={{ gap: spacing.sm }}>
                <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                  <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
                    {auction.space?.name ?? 'Space'}
                  </AppText>
                  <Badge label={auctionLabel(auction.status)} tone={auctionTone(auction.status)} />
                  <Badge label={auction.period} />
                </Row>
                {auction.space?.key ? <Mono>{auction.space.key}</Mono> : null}

                <FieldGrid>
                  <Field
                    label="Highest bid"
                    value={auction.highestBid ? formatMoney(auction.highestBid.amount) : null}
                  />
                  <Field label="Bids" value={auction.bidCount} />
                </FieldGrid>

                <Button
                  title={open ? 'Hide details' : 'Details and actions'}
                  variant="ghost"
                  size="sm"
                  onPress={() => setSelectedId(open ? null : auction.id)}
                  testID={`auction-toggle-${auction.id}`}
                />

                {open ? (
                  <>
                    <Divider />
                    <AuctionDetail auction={auction} />
                  </>
                ) : null}
              </Card>
            );
          })
        : null}

      {!auctions.isPending && !auctions.isError ? (
        <Pager
          pagination={auctions.data?.pagination}
          onPage={(next) => {
            setPage(next);
            setSelectedId(null);
          }}
          testID="auctions-pager"
        />
      ) : null}
    </AdminScroll>
  );
}

export default function AdminAdAuctionsScreen() {
  return (
    <AdminGate title="Placement auctions" permission={ADMIN_PERMISSIONS.SPONSORSHIP_MODERATE}>
      <Auctions />
    </AdminGate>
  );
}
