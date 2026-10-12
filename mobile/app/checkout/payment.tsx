import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import * as Linking from 'expo-linking';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  PAYMENT_IN_FLIGHT,
  newIdempotencyKey,
  useCancelPayment,
  useConfirmCashOnDelivery,
  useInitiatePayment,
  useOrder,
  useOrderPayments,
  usePaymentOptions,
  usePaymentStatus,
} from '../../src/features/commerce/useCommerce';
import { formatMoney } from '../../src/lib/money';
import { formatDay } from '../../src/features/orders/orderDisplay';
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
  SummaryRow,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import type { PaymentDTO } from '../../src/api/types';

/**
 * ==========================================================================
 *  PAYMENT  (Phase P14)
 * ==========================================================================
 *
 * THE SERVER DECIDES WHETHER A PAYMENT SUCCEEDED. THIS SCREEN NEVER DOES.
 *
 * Four rules, and every one of them exists because breaking it is how a
 * marketplace gives away goods:
 *
 *   1. THE APP SENDS NO AMOUNT. It sends an order id and the method chosen.
 *      The server prices the order and the payment is for that.
 *
 *   2. THE APP NEVER DECLARES SUCCESS. It asks the server what happened. There
 *      is no code path here that marks an order paid.
 *
 *   3. THE SERVER SAYS HOW AN ORDER MAY BE PAID. Which online methods the
 *      provider takes, and whether cash on delivery is allowed for this order,
 *      come from `payment-options`. Nothing is offered that the server did not.
 *
 *   4. ONE ATTEMPT AT A TIME. An attempt already in flight is RESUMED — found
 *      through the order's own payments — rather than a second one being opened
 *      beside it. A fresh attempt is made only when the buyer asks for one.
 *
 * ---------------------------------------------------------------------------
 * THE GATEWAY'S OWN PAGE
 * ---------------------------------------------------------------------------
 * Some providers take the payment on a page of their own, and say so by
 * returning a `redirectUrl`. The website sends the browser there; a phone has
 * no page to navigate, so the link is opened in the device's browser instead,
 * and this screen carries on asking the server for the verdict. The gateway
 * confirms to the SERVER, not to the app — which is why coming back needs no
 * hand-over from the browser, and why nothing the browser could say is trusted.
 *
 * It is reachable for ANY order that is still waiting to be paid for — straight
 * from checkout, or later from the order — retail or wholesale.
 */

const PAYABLE_ORDER_STATUSES = ['PENDING', 'PAYMENT_PENDING'];

/**
 * The website's names for the ways to pay, and the line under each
 * (`pages/Payment.jsx` `METHODS`). WHICH of them are offered is the server's
 * list, never this one — a method with no entry here is still shown, under the
 * name the server gave it.
 */
const METHODS: Record<string, { label: string; hint: string }> = {
  UPI: { label: 'UPI / GPay', hint: 'Pay from any UPI app on your phone.' },
  CARD: { label: 'Credit / Debit Card', hint: 'Visa, Mastercard, RuPay and others.' },
  COD: { label: 'Cash on Delivery', hint: 'Pay in cash when your order is delivered.' },
};

const methodLabel = (method: string | null | undefined) =>
  (method && METHODS[method]?.label) ?? method ?? '—';

/**
 * How an attempt ended, in the website's words (`features/payments/paymentStatus.js`).
 *
 * A refusal, a cancellation the buyer chose and an attempt that simply timed
 * out are three different stories. Telling somebody their payment "failed" when
 * the window merely closed sends them to check their bank.
 */
const isExpired = (payment: PaymentDTO) =>
  payment.status === 'FAILED' && payment.failure?.code === 'EXPIRED';

function failureHeading(payment: PaymentDTO): string {
  if (payment.status === 'CANCELLED') return 'Payment cancelled';
  if (payment.failure?.code === 'EXPIRED') return 'This payment attempt expired';
  return 'Payment failed';
}

function failureGuidance(payment: PaymentDTO): string {
  if (payment.status === 'CANCELLED') {
    return 'You cancelled this attempt. Your order is still waiting and nothing has been charged.';
  }
  if (payment.failure?.code === 'EXPIRED') {
    return 'Payment attempts are held open for a limited time. Nothing was charged, and your order is still waiting — start a new attempt when you are ready.';
  }
  return 'Nothing has been charged and your order is still waiting.';
}

const clock = (date: Date, seconds = false) =>
  date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: seconds ? '2-digit' : undefined,
  });

/** Only ever a web address. A payment link is never allowed to be anything else. */
const isWebUrl = (url: string | null | undefined): url is string =>
  typeof url === 'string' && /^https:\/\/|^http:\/\//i.test(url);

export default function PaymentScreen() {
  const router = useRouter();
  const { orderId } = useLocalSearchParams<{ orderId: string }>();

  const order = useOrder(orderId);
  const item = order.data?.order ?? null;

  const payable = Boolean(item) && PAYABLE_ORDER_STATUSES.includes(item!.status);
  const isCod = item?.payment?.method === 'COD';
  const alreadyPaid = item?.paymentStatus === 'VERIFIED';

  const initiate = useInitiatePayment();
  const confirmCod = useConfirmCashOnDelivery();
  const cancel = useCancelPayment();

  /**
   * ONE key per attempt the buyer starts, made when this screen opens and
   * replaced only when they choose to try again. Every tap of Continue inside
   * one attempt sends the same key.
   */
  const idempotencyKey = useRef(newIdempotencyKey());

  // The attempt this screen opened, or — failing that — one already in flight.
  const [openedId, setOpenedId] = useState<string | null>(null);
  const attempts = useOrderPayments(orderId, payable);
  const inFlight = attempts.data?.find((attempt) => PAYMENT_IN_FLIGHT.includes(attempt.status));
  const paymentId = openedId ?? inFlight?.id ?? null;

  const status = usePaymentStatus(paymentId ?? undefined, Boolean(paymentId));
  const payment = status.data?.payment ?? null;
  const pending = Boolean(payment) && PAYMENT_IN_FLIGHT.includes(payment!.status);

  // Choosing happens only while there is something to pay and nothing in flight.
  const choosing = payable && !isCod && !paymentId && attempts.isFetched;
  const options = usePaymentOptions(orderId, choosing);
  const [method, setMethod] = useState<string | null>(null);

  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  // A check the buyer asked for, told apart from the background poll so the
  // button does not flicker every three seconds.
  const [checking, setChecking] = useState(false);

  // The gateway's page: opened once per link. The button below opens it again.
  const openedUrl = useRef<string | null>(null);
  const redirectUrl = pending && isWebUrl(payment?.redirectUrl) ? payment!.redirectUrl : null;
  useEffect(() => {
    if (redirectUrl && openedUrl.current !== redirectUrl) {
      openedUrl.current = redirectUrl;
      void Linking.openURL(redirectUrl).catch(() => {});
    }
  }, [redirectUrl]);

  // Paid, or settled some other way: the order has moved, so read it again.
  const settledStatus = payment && !pending ? payment.status : null;
  const refetchOrder = order.refetch;
  const queryClient = useQueryClient();
  const wholesale = item?.channel === 'B2B';
  useEffect(() => {
    if (!settledStatus) return;
    void refetchOrder();
    /**
     * A wholesale order's own screen keeps its own copy of the order, read
     * before the buyer came here to pay. Once this payment is confirmed that
     * copy still says "Payment Pending" and still offers "Pay now" — so it is
     * dropped, and the screen the buyer goes back to asks the server again.
     */
    if (settledStatus === 'PAID' && wholesale) {
      void queryClient.invalidateQueries({ queryKey: ['b2b'] });
    }
  }, [settledStatus, refetchOrder, wholesale, queryClient]);

  if (!orderId) {
    return <ErrorState title="No order to pay for" message="Start again from your cart." />;
  }

  if (order.isPending) return <Loading label="Loading your order…" />;

  if (order.isError || !item) {
    const error = order.error as ApiError | null;
    return (
      <ErrorState
        title={error?.status === 404 ? 'Order not found' : 'Could not load this order'}
        message={
          error?.status === 404
            ? 'This order does not exist, or it is not yours.'
            : error?.message
        }
        onRetry={error?.isRetryable ? () => void order.refetch() : undefined}
      />
    );
  }

  /** A wholesale order has a page of its own; it never opens the retail one. */
  const viewOrder = () =>
    router.replace(item.channel === 'B2B' ? `/b2b/order/${item.id}` : `/order/${item.id}`);

  const busy = initiate.isPending || confirmCod.isPending || cancel.isPending || checking;
  const actionError = (initiate.error ?? confirmCod.error ?? cancel.error) as ApiError | null;

  const start = () => {
    if (!method || busy) return;

    // Cash on delivery opens no gateway attempt: the server confirms the order.
    if (method === 'COD') {
      confirmCod.mutate(item.id, { onSuccess: () => void order.refetch() });
      return;
    }

    setCheckedAt(null);
    initiate.mutate(
      { orderId: item.id, method, idempotencyKey: idempotencyKey.current },
      { onSuccess: (result) => setOpenedId(result.payment.paymentId) },
    );
  };

  /** A fresh, DELIBERATE attempt. Never automatic. */
  const tryAgain = () => {
    idempotencyKey.current = newIdempotencyKey();
    openedUrl.current = null;
    setOpenedId(null);
    setMethod(null);
    setCheckedAt(null);
    initiate.reset();
    cancel.reset();
    void attempts.refetch();
  };

  /** Ask the server what this attempt's status is now. Changes nothing. */
  const checkStatus = async () => {
    setChecking(true);
    // `refetch` resolves with the query result, error included; it never rejects.
    await status.refetch();
    setChecking(false);
    setCheckedAt(new Date());
  };

  const header = (
    <Card>
      <Stack.Screen options={{ title: 'Payment' }} />
      <AppText variant="heading" accessibilityRole="header">
        Payment
      </AppText>
      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
        Order {item.orderNumber} · {formatMoney(item.totals.grandTotal)}
      </AppText>
    </Card>
  );

  const failure = actionError ? (
    <Alert tone="danger" testID="payment-error">
      {actionError.message}
    </Alert>
  ) : null;

  const toOrder = (
    <Button title="Back to the order" variant="secondary" onPress={viewOrder} testID="back-to-order" />
  );

  /* ---------------------------------------------------------------- settled */

  if (payment?.status === 'PAID' || (alreadyPaid && !isCod)) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Card>
          <Badge label="Paid" tone="success" />
          <AppText variant="title" style={{ marginTop: spacing.sm }}>
            Payment received
          </AppText>
          <AppText variant="body" color={colors.muted}>
            Order {item.orderNumber} is confirmed
            {payment?.reference ? ` (reference ${payment.reference})` : ''}.
          </AppText>
        </Card>
        <Button title="View your order" onPress={viewOrder} testID="view-order" />
        <Button title="Keep shopping" variant="secondary" onPress={() => router.replace('/(tabs)')} />
      </ScrollView>
    );
  }

  if (isCod) {
    const codCancelled = item.status === 'CANCELLED';
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        {codCancelled ? null : (
          <Alert
            tone={alreadyPaid ? 'success' : 'info'}
            title={alreadyPaid ? 'Payment received' : 'Order confirmed'}
            testID="cod-notice"
          >
            {alreadyPaid
              ? `The cash for order ${item.orderNumber} was collected on delivery.`
              : `Order ${item.orderNumber} is confirmed. You pay in cash when it is delivered.`}
          </Alert>
        )}
        <Card>
          <Badge
            label={codCancelled ? 'Cancelled' : alreadyPaid ? 'Paid' : 'Due on delivery'}
            tone={codCancelled ? 'neutral' : alreadyPaid ? 'success' : 'warning'}
          />
          <View style={{ marginTop: spacing.sm }}>
            <SummaryRow label="Payment method" value="Cash on Delivery" />
            <SummaryRow
              label="Payment status"
              value={
                alreadyPaid ? 'Paid' : codCancelled ? 'Not due — order cancelled' : 'Due on delivery'
              }
            />
            <SummaryRow
              label={alreadyPaid ? 'Amount paid' : 'Amount due on delivery'}
              value={formatMoney(item.totals.grandTotal)}
              strong
              testID="cod-amount"
            />
          </View>
          {/* No gateway controls: nothing the buyer does here can mark it paid. */}
          {!alreadyPaid && !codCancelled ? (
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              Please keep the amount ready. The payment is recorded when the cash is collected —
              nothing on this screen can mark it paid.
            </AppText>
          ) : null}
        </Card>
        <Button title="View your order" onPress={viewOrder} testID="view-order" />
      </ScrollView>
    );
  }

  if (payment && !pending) {
    // FAILED, CANCELLED or REFUNDED. The server's own words for why, when it has them.
    const refunded = payment.status === 'REFUNDED';
    const expired = isExpired(payment);
    // Three tones for three stories: a cancellation the buyer chose, a window
    // that simply closed, and a refusal.
    const tone = refunded || payment.status === 'CANCELLED' ? 'info' : expired ? 'warning' : 'danger';
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Badge
          label={expired ? 'Expired' : payment.status}
          tone={expired ? 'warning' : payment.status === 'FAILED' ? 'danger' : 'neutral'}
          testID="payment-status"
        />
        <Alert
          tone={tone}
          title={refunded ? 'This payment was refunded' : failureHeading(payment)}
          testID="payment-outcome"
        >
          <AppText variant="small" color={colors.inkSoft}>
            {refunded ? 'The amount has been returned to you.' : failureGuidance(payment)}
          </AppText>
          {/* The server's own words for why, when it has them. */}
          {payment.failure?.message ? (
            <AppText variant="caption" color={colors.muted}>
              {payment.failure.message}
            </AppText>
          ) : null}
        </Alert>
        {failure}
        {payable ? <Button title="Try again" onPress={tryAgain} testID="try-again" /> : null}
        {toOrder}
      </ScrollView>
    );
  }

  /* -------------------------------------------------------------- in flight */

  if (paymentId) {
    if (!payment) {
      return status.isError ? (
        <ErrorState
          title="Could not read this payment"
          message={(status.error as ApiError).message}
          onRetry={() => void status.refetch()}
        />
      ) : (
        <Loading label="Opening payment…" />
      );
    }

    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Card>
          <Row justify="space-between" align="flex-start">
            <AppText variant="heading" style={{ flex: 1 }}>
              Waiting for your payment to be confirmed…
            </AppText>
            <Badge label={payment.status} tone="warning" testID="payment-status" />
          </Row>
          <Divider />
          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Amount
            </AppText>
            <AppText variant="bodyStrong">{formatMoney(payment.amount)}</AppText>
          </Row>
          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Method
            </AppText>
            <AppText variant="caption">{methodLabel(payment.method)}</AppText>
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            {redirectUrl
              ? 'Finish paying on the payment page, then come back here. This screen updates on its own — confirmation comes from the payment provider, not from this app.'
              : 'You can safely leave this screen open. If you completed the payment elsewhere, this will update on its own — confirmation comes from the payment provider, not from this app.'}
          </AppText>
          {checkedAt ? (
            <AppText
              variant="caption"
              color={colors.muted}
              style={{ marginTop: spacing.xs }}
              accessibilityLiveRegion="polite"
              testID="payment-checked-at"
            >
              Checked at {clock(checkedAt, true)} — the payment provider has not confirmed this
              payment yet.
            </AppText>
          ) : null}
          {/* The attempt's own deadline, so "waiting" has an end in sight. */}
          {payment.expiresAt && !Number.isNaN(new Date(payment.expiresAt).getTime()) ? (
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
              This attempt is held until {clock(new Date(payment.expiresAt))}. If nothing has
              confirmed it by then it is closed, and you can start a new one.
            </AppText>
          ) : null}
        </Card>

        {failure}

        {redirectUrl ? (
          <Button
            title="Open the payment page"
            onPress={() => void Linking.openURL(redirectUrl).catch(() => {})}
            testID="open-payment-page"
          />
        ) : null}
        <Button
          title="Check payment status"
          variant="secondary"
          onPress={() => void checkStatus()}
          loading={checking}
          disabled={busy}
          testID="check-payment"
        />
        <Button
          title="Cancel payment"
          variant="ghost"
          onPress={() => cancel.mutate({ paymentId: payment.id, orderId: item.id })}
          loading={cancel.isPending}
          disabled={busy}
          testID="cancel-payment"
        />
        {redirectUrl ? null : (
          <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }}>
            No hosted checkout is configured for the {payment.provider} provider. Checking asks the
            server for this payment’s current status. Only the payment provider’s signed
            confirmation can change it.
          </AppText>
        )}
        {toOrder}
      </ScrollView>
    );
  }

  /* --------------------------------------------------------- nothing to pay */

  if (!payable) {
    const cancelled = item.status === 'CANCELLED';
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Badge label={item.status} testID="payment-order-status" />
        <Alert
          tone={cancelled ? 'warning' : 'info'}
          title={cancelled ? 'This order was cancelled' : 'This order is not waiting for payment'}
          testID="nothing-to-pay"
        >
          <AppText variant="small" color={colors.inkSoft}>
            {cancelled
              ? `Order ${item.orderNumber} was cancelled${
                  formatDay(item.cancelledAt) ? ` on ${formatDay(item.cancelledAt)}` : ''
                }, so there is nothing to pay.`
              : `Order ${item.orderNumber} cannot be paid for from here. Open the order to see where it stands.`}
          </AppText>
          {/* Shown only when the server recorded one. */}
          {cancelled && item.cancellationReason ? (
            <AppText variant="caption" color={colors.muted}>
              Reason: {item.cancellationReason}
            </AppText>
          ) : null}
        </Alert>
        <Button title="View your order" onPress={viewOrder} testID="view-order" />
      </ScrollView>
    );
  }

  /* ------------------------------------------------------------- how to pay */

  if (attempts.isPending || options.isPending) return <Loading label="Preparing payment…" />;

  if (attempts.isError || options.isError) {
    const error = (attempts.error ?? options.error) as ApiError;
    return (
      <ErrorState
        title="Could not load the payment methods"
        message={`Nothing has been charged. Try again in a moment — your order is still waiting. (${error.message})`}
        onRetry={() => {
          void attempts.refetch();
          void options.refetch();
        }}
      />
    );
  }

  const methods = options.data?.methods ?? [];
  const usable = methods.filter((entry) => entry.available);

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      {header}

      <Card>
        <AppText variant="small" color={colors.inkSoft}>
          You are about to pay{' '}
          <AppText variant="title" testID="payment-amount">
            {formatMoney(item.totals.grandTotal)}
          </AppText>
          .
        </AppText>
        <Divider />
        <AppText variant="smallStrong" accessibilityRole="header" style={{ marginBottom: spacing.sm }}>
          Payment method
        </AppText>

        {methods.length === 0 || usable.length === 0 ? (
          <Alert tone="warning" title="No payment method is available right now" testID="no-payment-method">
            Nothing has been charged, and your order is still waiting.
          </Alert>
        ) : null}

        {methods.map((entry) => {
          const selected = method === entry.method;
          return (
            <View key={entry.method} style={{ marginBottom: spacing.sm }}>
              <Card
                onPress={entry.available ? () => setMethod(entry.method) : undefined}
                accessibilityLabel={`Pay by ${methodLabel(entry.method)}`}
                accessibilityState={{ selected, disabled: !entry.available }}
                testID={`method-${entry.method}`}
                style={{
                  borderColor: selected ? colors.primary : colors.border,
                  borderWidth: selected ? 2 : 1,
                  opacity: entry.available ? 1 : 0.6,
                }}
              >
                <AppText variant="bodyStrong" color={selected ? colors.primaryDeep : colors.ink}>
                  {methodLabel(entry.method)}
                </AppText>
                {/* Why it is not offered, in the server's words; otherwise what it is. */}
                {!entry.available && entry.reason ? (
                  <AppText variant="caption" color={colors.muted}>
                    {entry.reason}
                  </AppText>
                ) : METHODS[entry.method]?.hint ? (
                  <AppText variant="caption" color={colors.muted}>
                    {METHODS[entry.method].hint}
                  </AppText>
                ) : null}
              </Card>
            </View>
          );
        })}

        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          The amount is taken from your order on the server. Nothing on this screen can change it.
        </AppText>
      </Card>

      {failure}

      <Button
        title="Continue"
        onPress={start}
        loading={initiate.isPending || confirmCod.isPending}
        // Disabled while a request is out: a double tap here is two attempts.
        disabled={!method || busy}
        testID="pay-continue"
      />
      {toOrder}
    </ScrollView>
  );
}
