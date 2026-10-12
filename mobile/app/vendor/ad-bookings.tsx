import React, { useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, View } from 'react-native';
import * as Linking from 'expo-linking';
import { Stack } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../src/api/client';
import { AdContentEditor } from '../../src/components/ads/AdContentEditor';
import { Pager } from '../../src/components/ads/parts';
import {
  awaitsPayment,
  dateTimeLabel,
  isReleased,
  monthLabel,
  paymentBadge,
  paymentWindow,
  placementBadge,
  remainingLabel,
} from '../../src/features/spaces/bookingDisplay';
import {
  bookingKeys,
  useBookingPayments,
  useMyAdBookings,
  usePayBooking,
  useVendorAuction,
  type Booking,
} from '../../src/features/spaces/useSpaces';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  PageHeader,
  Row,
  colors,
  radius,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  SPONSORED PLACEMENTS — `pages/vendor/VendorAdBookings.jsx`
 * ==========================================================================
 *
 * The placements this seller won, paying for them, and what runs in them.
 *
 * WHAT THIS SCREEN DOES NOT DO
 * ----------------------------
 * It never sends an amount. The price is the winning bid, the server reads it
 * from the booking, and there is no field here — or in the request schema
 * behind it — through which a different figure could travel.
 *
 * It also never declares a payment successful. Pressing Pay opens an attempt at
 * the gateway; what settles it is a signature-verified webhook the server
 * receives directly. The app READS the outcome ("Refresh status"). Coming back
 * from a checkout page that said "it worked" is not evidence, and is not
 * treated as any.
 *
 * Choosing what to SHOW opens once the placement is paid for. The booking
 * carries `canAssignContent` and the reason it is false, so this screen states
 * the position rather than working it out — and the editor it reveals is a
 * courtesy, since every content route refuses an unpaid booking server-side.
 *
 * WHAT EACH PLACEMENT SAYS is two things, kept apart: where the PAYMENT stands
 * and where the PLACEMENT stands. "Pay now" is offered only while the booking
 * still asks for payment and its window is open. The deadline is the auction's
 * own `paymentDeadlineAt`, read for the rows that are still payable — it is
 * never estimated here. Hiding the button protects nothing: the payment
 * endpoint refuses a released placement itself.
 */

/** Only ever a web address. A payment link is never allowed to be anything else. */
const isWebUrl = (url: string | null | undefined): url is string =>
  typeof url === 'string' && /^https?:\/\//i.test(url);

function Axis({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Row gap={spacing.xs}>
      <AppText variant="caption" color={colors.muted}>
        {label}
      </AppText>
      {children}
    </Row>
  );
}

function Payments({ bookingId }: { bookingId: string }) {
  const queryClient = useQueryClient();
  const payments = useBookingPayments(bookingId);
  const error = payments.error as ApiError | null;
  const list = payments.data ?? [];

  return (
    <View
      testID={`booking-payments-${bookingId}`}
      style={{
        marginTop: spacing.md,
        padding: spacing.md,
        borderRadius: radius.md,
        backgroundColor: colors.surfaceMuted,
        gap: spacing.sm,
      }}
    >
      {payments.isPending ? (
        <AppText variant="small" color={colors.muted}>
          Loading…
        </AppText>
      ) : payments.isError ? (
        <Alert tone="danger">{error?.message ?? 'The payments could not be loaded.'}</Alert>
      ) : list.length === 0 ? (
        <AppText variant="small" color={colors.muted}>
          No payment attempts yet.
        </AppText>
      ) : (
        list.map((payment, index) => (
          <View key={payment.id} testID={`booking-payment-${payment.id}`}>
            {index > 0 ? <Divider /> : null}
            <Row justify="space-between" align="flex-start">
              <View style={{ flex: 1 }}>
                <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                  {formatMoney(payment.amount)}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {dateTimeLabel(payment.createdAt)}
                </AppText>
              </View>
              <Badge label={payment.status} tone={payment.status === 'PAID' ? 'success' : 'neutral'} />
            </Row>
            {payment.failure?.message ? (
              <AppText variant="caption" color={colors.danger} style={{ marginTop: spacing.xs }}>
                {payment.failure.message}
              </AppText>
            ) : null}
          </View>
        ))
      )}

      {/*
        The outcome arrives at the SERVER, not here. Reading it again is how
        this screen learns about it; nothing it could send would settle anything.
        The placement is read again with its attempts, since a settled payment
        moves both.
      */}
      <Button
        title="Refresh status"
        variant="secondary"
        size="sm"
        fullWidth={false}
        disabled={payments.isFetching}
        loading={payments.isFetching && !payments.isPending}
        onPress={() => void queryClient.invalidateQueries({ queryKey: bookingKeys.all })}
        testID={`booking-refresh-${bookingId}`}
      />
    </View>
  );
}

function BookingCard({ booking }: { booking: Booking }) {
  const [open, setOpen] = useState(false);
  /**
   * Only ever reachable for a PAID booking — and that is a courtesy, not the
   * control. Every content route refuses an unpaid booking server-side.
   */
  const [editing, setEditing] = useState(false);
  const pay = usePayBooking();

  const placement = placementBadge(booking);
  const payment = paymentBadge(booking);
  const released = isReleased(booking);
  const due = awaitsPayment(booking);

  // The deadline lives on the auction. Asked for only while payment is due —
  // a paid, ended or cancelled placement has no deadline worth a request.
  const auction = useVendorAuction(due ? booking.auctionId : null);
  const payWindow = due ? paymentWindow(auction.data) : { state: 'unknown' as const, deadline: null };
  const payable = due && payWindow.state !== 'closed';

  const handlePay = () => {
    pay.mutate(
      { bookingId: booking.id },
      {
        onSuccess: (result) => {
          /**
           * A hosted checkout is where the money is actually taken. Sending the
           * seller there is all this screen can do — the outcome comes back to
           * the SERVER as a signed webhook, never through the phone.
           */
          const url = result?.payment?.redirectUrl;
          if (isWebUrl(url)) void Linking.openURL(url).catch(() => {});
          // The attempts, and the way to read the outcome, for when they return.
          setOpen(true);
        },
      },
    );
  };

  const payError = pay.error as ApiError | null;

  return (
    <Card testID={`booking-${booking.id}`}>
      <Row justify="space-between" align="flex-start">
        <View style={{ flex: 1, paddingRight: spacing.md }}>
          <AppText variant="bodyStrong">{booking.space?.name ?? 'Placement'}</AppText>
          {booking.space?.key ? (
            <AppText variant="caption" color={colors.muted}>
              {booking.space.key}
            </AppText>
          ) : null}
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <AppText variant="overline" color={colors.muted}>
            WINNING BID
          </AppText>
          <AppText
            variant="bodyStrong"
            style={{ fontVariant: ['tabular-nums'] }}
            testID={`booking-amount-${booking.id}`}
          >
            {formatMoney(booking.winningAmount)}
          </AppText>
        </View>
      </Row>

      {/* The two axes, each named, so neither is mistaken for the other. */}
      <Row gap={spacing.lg} style={{ flexWrap: 'wrap', marginTop: spacing.md }}>
        <Axis label="Placement">
          <Badge label={placement.label} tone={placement.tone} testID={`booking-placement-${booking.id}`} />
        </Axis>
        <Axis label="Payment">
          <Badge label={payment.label} tone={payment.tone} testID={`booking-payment-status-${booking.id}`} />
        </Axis>
        <Axis label="Runs">
          <AppText variant="caption">{monthLabel(booking.period)}</AppText>
        </Axis>
      </Row>

      {due && payWindow.state === 'open' && payWindow.deadline ? (
        <AppText variant="small" style={{ marginTop: spacing.md }} testID={`booking-deadline-${booking.id}`}>
          Pay by <AppText variant="smallStrong">{dateTimeLabel(payWindow.deadline)}</AppText> to keep this placement{' '}
          <AppText variant="small" color={colors.muted}>
            ({remainingLabel(payWindow.deadline)} left)
          </AppText>
          .
        </AppText>
      ) : null}
      {due && payWindow.state === 'closed' && payWindow.deadline ? (
        <AppText variant="small" color={colors.danger} style={{ marginTop: spacing.md }}>
          The payment window closed on {dateTimeLabel(payWindow.deadline)}. This placement can no longer be paid for.
        </AppText>
      ) : null}

      {booking.displayStatus === 'CANCELLED' ? (
        <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.md }}>
          This placement was cancelled and can no longer be paid for.
        </AppText>
      ) : null}
      {booking.displayStatus === 'ENDED' ? (
        <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.md }}>
          This placement has ended.
        </AppText>
      ) : null}
      {!released && !booking.canAssignContent && booking.contentBlockedReason ? (
        <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.sm }}>
          {booking.contentBlockedReason}
        </AppText>
      ) : null}
      {booking.canAssignContent && booking.approvalStatus ? (
        <AppText variant="small" color={colors.muted} style={{ marginTop: spacing.sm }}>
          Paid. Choose the product and copy for this placement below.
        </AppText>
      ) : null}

      <View style={{ gap: spacing.sm, marginTop: spacing.md }}>
        {payable ? (
          <Button title="Pay now" loading={pay.isPending} onPress={handlePay} testID={`booking-pay-${booking.id}`} />
        ) : null}

        {booking.canAssignContent ? (
          <Button
            title={editing ? 'Close' : 'Add product / ad content'}
            variant="secondary"
            onPress={() => setEditing((current) => !current)}
            testID={`booking-content-${booking.id}`}
          />
        ) : null}

        <Button
          title={open ? 'Hide' : 'Payments'}
          variant="secondary"
          onPress={() => setOpen((current) => !current)}
          testID={`booking-payments-toggle-${booking.id}`}
        />
      </View>

      {payError ? (
        <View style={{ marginTop: spacing.sm }}>
          <Alert tone="danger" testID={`booking-pay-error-${booking.id}`}>
            {payError.message}
          </Alert>
        </View>
      ) : null}

      {editing && booking.canAssignContent ? <AdContentEditor booking={booking} /> : null}

      {open ? <Payments bookingId={booking.id} /> : null}
    </Card>
  );
}

export default function VendorAdBookings() {
  const [page, setPage] = useState(1);
  const bookings = useMyAdBookings({ page, limit: 20 });

  const error = bookings.error as ApiError | null;
  const items = bookings.isError ? [] : (bookings.data?.items ?? []);

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'Sponsored placements' }} />
      <FlatList
        data={items}
        keyExtractor={(booking) => booking.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1, paddingBottom: spacing.xxxl }}
        keyboardShouldPersistTaps="handled"
        refreshing={bookings.isRefetching && !bookings.isPlaceholderData}
        onRefresh={() => void bookings.refetch()}
        ListHeaderComponent={
          <PageHeader
            title="Sponsored placements"
            description="The placements you have won. Each runs for one month, in the space you bid on, once it is paid for and approved."
          />
        }
        ListEmptyComponent={
          bookings.isPending ? (
            <Loading label="Loading…" />
          ) : bookings.isError ? (
            <ErrorState
              title="Could not load your placements"
              message={error?.message}
              onRetry={error?.isRetryable ? () => void bookings.refetch() : undefined}
              testID="bookings-error"
            />
          ) : (
            <EmptyState
              title="You have not won a placement yet"
              description="Win a monthly auction and it will appear here, ready to pay for."
            />
          )
        }
        renderItem={({ item }) => <BookingCard booking={item} />}
        ListFooterComponent={
          bookings.isError ? null : (
            <Pager
              pagination={bookings.data?.pagination}
              onPage={setPage}
              busy={bookings.isFetching}
              testID="bookings-pager"
            />
          )
        }
      />
    </KeyboardAvoidingView>
  );
}
