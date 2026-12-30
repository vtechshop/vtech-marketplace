import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import * as Linking from 'expo-linking';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  PAYMENT_IN_FLIGHT,
  checkoutAsPayable,
  commerceKeys,
  newIdempotencyKey,
  useCancelPayment,
  useCheckout,
  useCheckoutPaymentOptions,
  useCheckoutPayments,
  useConfirmCashOnDelivery,
  useConfirmCheckoutCod,
  useInitiateCheckoutPayment,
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
  isAccessDenied,
  Row,
  SummaryRow,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import type { PaymentDTO } from '../../src/api/types';
import { CHECKOUT_STEP, CheckoutSteps } from '../../src/components/customer/CheckoutSteps';
import { RazorpayPaymentPanel, UNRESOLVED_PAYMENT_MESSAGE } from '../../src/components/customer/RazorpayPaymentPanel';
import { markAttemptFresh } from '../../src/features/payments/razorpayCheckout';
import {
  PAYMENT_RETRY_BLOCKED,
  heldAttempt,
  isRecoveryHeld,
  needsRecoveryCheck,
} from '../../src/features/payments/razorpayRetry';
import {
  useBoundedPoll,
  useRazorpayCheckout,
} from '../../src/features/payments/useRazorpayCheckout';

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
 *
 * ---------------------------------------------------------------------------
 * RAZORPAY: THE BUYER OPENS CHECKOUT; THE SERVER DECIDES
 * ---------------------------------------------------------------------------
 * A Razorpay attempt carries `payment.checkout`. "Pay now" opens native Checkout
 * for a brand-new attempt, only on a tap. Its success callback goes to the server
 * to verify; closing the window changes nothing. See
 * `features/payments/razorpayCheckout.ts`.
 *
 * WHILE AN ATTEMPT IS UNRESOLVED, NOTHING HERE OFFERS ANOTHER WAY TO PAY: no
 * reopen, no new attempt, no switch to cash on delivery. Only the server's record
 * can lift that (`features/payments/razorpayRetry.ts`).
 *
 * ---------------------------------------------------------------------------
 * A MULTI-SELLER CHECKOUT (`?checkoutId=`)
 * ---------------------------------------------------------------------------
 * One payment for one order per seller, paid on this same screen. The server
 * answers for a checkout in the same shapes — its attempts, its options, its
 * recovery decision; a payment is read, verified and cancelled by id exactly as
 * an order's — and the screen reads the checkout as one order
 * (`checkoutAsPayable`), so every rule above applies unchanged. The website's
 * `pages/Payment.jsx` does the same.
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
  // Closed by the server because another payment for the order went through.
  if (payment.failure?.code === 'SUPERSEDED') return 'This attempt was not needed';
  if (payment.status === 'CANCELLED') return 'Payment cancelled';
  if (payment.failure?.code === 'EXPIRED') return 'This payment attempt expired';
  return 'Payment failed';
}

/**
 * The website's words. An expired attempt does not promise "nothing was
 * charged": the gateway may take the money just after the window closed, and
 * the server then matches it to the order or refunds it in full.
 */
function failureGuidance(payment: PaymentDTO): string {
  if (payment.failure?.code === 'SUPERSEDED') {
    return 'Another payment for this order went through, so this attempt was closed. If you are charged for this one as well, it is refunded in full automatically.';
  }
  if (payment.status === 'CANCELLED') {
    return 'You cancelled this attempt. Your order is still waiting and nothing has been charged.';
  }
  if (payment.failure?.code === 'EXPIRED') {
    return 'Payment attempts are held open for a limited time, and this one closed before the payment was confirmed. Your order is still waiting — start a new attempt when you are ready. If your bank shows this payment as taken, it is matched to your order automatically, or refunded in full.';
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
  const { orderId, checkoutId } = useLocalSearchParams<{ orderId?: string; checkoutId?: string }>();

  // An order, or a multi-seller checkout read as one (see the note above).
  const checkoutMode = Boolean(checkoutId);
  const subjectId = checkoutMode ? checkoutId : orderId;
  const orderQuery = useOrder(checkoutMode ? undefined : orderId);
  const checkoutQuery = useCheckout(checkoutMode ? checkoutId : undefined);
  const order = checkoutMode ? checkoutQuery : orderQuery;
  const item = checkoutMode ? checkoutAsPayable(checkoutQuery.data) : (orderQuery.data?.order ?? null);
  const named = `${checkoutMode ? 'Checkout' : 'Order'} ${item?.orderNumber ?? ''}`;
  const viewLabel = checkoutMode ? 'View your orders' : 'View your order';

  const payable = Boolean(item) && PAYABLE_ORDER_STATUSES.includes(item!.status);
  const isCod = item?.payment?.method === 'COD';
  const alreadyPaid = item?.paymentStatus === 'VERIFIED';

  const initiateForOrder = useInitiatePayment();
  const initiateForCheckout = useInitiateCheckoutPayment();
  const initiate = checkoutMode ? initiateForCheckout : initiateForOrder;
  const confirmOrderCod = useConfirmCashOnDelivery();
  const confirmCheckoutCod = useConfirmCheckoutCod();
  const confirmCod = checkoutMode ? confirmCheckoutCod : confirmOrderCod;
  const cancel = useCancelPayment();

  /**
   * ONE key per attempt the buyer starts, made when this screen opens and
   * replaced only when they choose to try again. Every tap of Continue inside
   * one attempt sends the same key.
   */
  const idempotencyKey = useRef(newIdempotencyKey());

  // The attempt this screen opened, or — failing that — one already in flight.
  const [openedId, setOpenedId] = useState<string | null>(null);
  const orderAttempts = useOrderPayments(checkoutMode ? undefined : orderId, payable);
  const checkoutAttempts = useCheckoutPayments(checkoutMode ? checkoutId : undefined, payable);
  const attempts = checkoutMode ? checkoutAttempts : orderAttempts;
  const inFlight = attempts.data?.find((attempt) => PAYMENT_IN_FLIGHT.includes(attempt.status));
  /**
   * THE SERVER'S ANSWER TO "MAY THIS ORDER BE PAID AGAIN?" While it says no for a
   * gateway payment, the unresolved attempt stays on screen instead of the choice
   * of how to pay.
   */
  const recovery = (checkoutMode ? checkoutQuery.data?.paymentRecovery : orderQuery.data?.paymentRecovery) ?? null;
  const held = payable && isRecoveryHeld(recovery, attempts.data);
  const blocker = held ? heldAttempt(attempts.data) : null;
  const paymentId = openedId ?? inFlight?.id ?? blocker?.id ?? null;

  const razorpayPoll = useBoundedPoll();
  const status = usePaymentStatus(paymentId ?? undefined, Boolean(paymentId), razorpayPoll.active);
  const payment = status.data?.payment ?? null;
  const pending = Boolean(payment) && PAYMENT_IN_FLIGHT.includes(payment!.status);
  const razorpay = useRazorpayCheckout({
    payment,
    refetch: status.refetch,
    restartPoll: razorpayPoll.restart,
  });

  // For a gateway attempt, the decision is read again before anything new starts.
  const preparing = useRef(false);
  const [checkingAttempts, setCheckingAttempts] = useState(false);
  const [startBlocked, setStartBlocked] = useState(false);

  // Choosing happens only while there is something to pay and nothing in flight.
  const choosing = payable && !isCod && !paymentId && attempts.isFetched && !held;
  const orderOptions = usePaymentOptions(checkoutMode ? undefined : orderId, choosing);
  const checkoutOptions = useCheckoutPaymentOptions(checkoutMode ? checkoutId : undefined, choosing);
  const options = checkoutMode ? checkoutOptions : orderOptions;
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
  const queryClient = useQueryClient();
  const wholesale = item?.channel === 'B2B';
  const settledRazorpay = razorpay.isRazorpay;
  useEffect(() => {
    if (!settledStatus) return;
    // Whether a new payment may start is read from this list, so it must be current.
    if (settledRazorpay && orderId) {
      void queryClient.invalidateQueries({ queryKey: commerceKeys.orderPayments(orderId) });
    }
    /**
     * EVERY order read is out of date now, not only this screen's: the Orders
     * list and the account screen's recent orders each hold their own copy,
     * read while the payment was still pending. On the website those pages are
     * drawn afresh when the buyer goes to them, and read the server again. In
     * the app the tabs stay as they were — so they are told. This order is
     * under the same key, and is read again with them, as it always was.
     *
     * The server's answer is what is shown, whatever this attempt came to: a
     * payment that failed leaves the order exactly as the server says it is.
     */
    void queryClient.invalidateQueries({ queryKey: commerceKeys.orders });
    /**
     * A wholesale order's own screen keeps its own copy of the order, read
     * before the buyer came here to pay. Once this payment is confirmed that
     * copy still says "Payment Pending" and still offers "Pay now" — so it is
     * dropped, and the screen the buyer goes back to asks the server again.
     */
    if (settledStatus === 'PAID' && wholesale) {
      void queryClient.invalidateQueries({ queryKey: ['b2b'] });
    }
  }, [settledStatus, settledRazorpay, orderId, wholesale, queryClient]);

  if (!subjectId) {
    return <ErrorState title="No order to pay for" message="Start again from your cart." />;
  }

  if (order.isPending) return <Loading label={checkoutMode ? 'Loading your checkout…' : 'Loading your order…'} />;

  /**
   * THE ORDER COULD NOT BE READ — the website's `isError` branch.
   *
   * Nothing below this point runs: no amount is shown, no method is offered and
   * no payment is looked up or started for an order the app could not read.
   *
   *   refused (403)   "Access denied" — the shared state, with its own way out.
   *                   On the website the router shows that page before this one
   *                   loads; here it is the server's refusal that is shown.
   *   not found (404) "Order not found" — it does not exist, or it is not yours.
   *   anything else   "Could not load this order", in the server's own words.
   *
   * Every one of them has a way out — the website's "Back to your orders" —
   * and "Try again" is offered when trying again could help.
   */
  if (order.isError || !item) {
    const error = order.error as ApiError | null;
    const missing = error?.status === 404;

    // Refused: the shared "Access denied", which leads back to the account's hub.
    // Orders would be refused too, so that button is not offered beside it.
    if (isAccessDenied(error)) return <ErrorState error={error} testID="payment-load-denied" />;

    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ErrorState
          title={
            missing
              ? `${checkoutMode ? 'Checkout' : 'Order'} not found`
              : `Could not load this ${checkoutMode ? 'checkout' : 'order'}`
          }
          message={
            missing
              ? `This ${checkoutMode ? 'checkout' : 'order'} does not exist, or it is not yours.`
              : error?.message
          }
          onRetry={error?.isRetryable ? () => void order.refetch() : undefined}
          testID="payment-load-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to your orders"
            variant="secondary"
            onPress={() => router.replace('/(tabs)/orders')}
            testID="payment-back-to-orders"
          />
        </View>
      </View>
    );
  }

  /** A wholesale order has a page of its own; it never opens the retail one. A checkout, its own. */
  const viewOrder = () =>
    router.replace(
      checkoutMode ? `/checkouts/${item.id}` : item.channel === 'B2B' ? `/b2b/order/${item.id}` : `/order/${item.id}`,
    );

  const busy =
    initiate.isPending ||
    confirmCod.isPending ||
    cancel.isPending ||
    checking ||
    checkingAttempts ||
    razorpay.busy;
  const refusal = (initiate.error ?? confirmCod.error ?? cancel.error) as ApiError | null;
  // A refusal the held panel below is already explaining is not said twice.
  const actionError = refusal?.code === PAYMENT_RETRY_BLOCKED && held ? null : refusal;

  const start = async () => {
    if (!method || busy || preparing.current) return;
    setStartBlocked(false);

    /**
     * AN ORDER WITH A GATEWAY ATTEMPT: ASK THE SERVER AGAIN FIRST, cash on
     * delivery included, rather than acting on what this screen last read. The
     * server enforces the same decision on the request itself, so this only
     * spares the buyer a refusal. Any other order starts exactly as it always did.
     */
    if (needsRecoveryCheck(recovery, attempts.data)) {
      preparing.current = true;
      setCheckingAttempts(true);
      let allowed = false;
      try {
        const [freshOrder, freshAttempts] = await Promise.all([order.refetch(), attempts.refetch()]);
        allowed =
          !freshOrder.isError &&
          !freshAttempts.isError &&
          !isRecoveryHeld(freshOrder.data?.paymentRecovery ?? null, freshAttempts.data);
      } catch {
        allowed = false;
      }
      preparing.current = false;
      setCheckingAttempts(false);
      if (!allowed) {
        setStartBlocked(true);
        return;
      }
    }

    // Cash on delivery opens no gateway attempt: the server confirms the order.
    if (method === 'COD') {
      if (checkoutMode) confirmCheckoutCod.mutate(item.id, { onSuccess: () => void order.refetch() });
      else confirmOrderCod.mutate(item.id, { onSuccess: () => void order.refetch() });
      return;
    }

    setCheckedAt(null);
    const opened = (result: { payment: { reused: boolean; paymentId: string } }) => {
      // "Created", not "reused": the only attempt Checkout may open for.
      if (!result.payment.reused) markAttemptFresh(result.payment.paymentId);
      setOpenedId(result.payment.paymentId);
    };
    if (checkoutMode) {
      initiateForCheckout.mutate(
        { checkoutId: item.id, method, idempotencyKey: idempotencyKey.current },
        { onSuccess: opened },
      );
    } else {
      initiateForOrder.mutate(
        { orderId: item.id, method, idempotencyKey: idempotencyKey.current },
        { onSuccess: opened },
      );
    }
  };

  /** A fresh, DELIBERATE attempt. Never automatic. */
  const tryAgain = () => {
    idempotencyKey.current = newIdempotencyKey();
    openedUrl.current = null;
    setOpenedId(null);
    setMethod(null);
    setCheckedAt(null);
    setStartBlocked(false);
    initiate.reset();
    cancel.reset();
    void attempts.refetch();
    // The order may have moved on since this attempt ended — an expired attempt
    // the gateway captured late pays for it. Asked again, it shows where it
    // stands instead of offering to pay a paid order.
    void order.refetch();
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
    <>
      {/*
        Cart ✓ — Details ✓ — Payment. Not for a wholesale order, which came by
        quotation and never went through the cart — as on the website.
      */}
      {wholesale ? null : <CheckoutSteps current={CHECKOUT_STEP.payment} />}
      <Card>
        <Stack.Screen options={{ title: 'Payment' }} />
        <AppText variant="heading" accessibilityRole="header">
          Payment
        </AppText>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }} testID="payment-subject">
          {named}
          {checkoutMode && checkoutQuery.data ? ` · ${checkoutQuery.data.checkout.sellerCount} orders, one payment` : ''} ·{' '}
          {formatMoney(item.totals.grandTotal)}
        </AppText>
      </Card>
    </>
  );

  const failure = actionError ? (
    <Alert tone="danger" testID="payment-error">
      {actionError.message}
    </Alert>
  ) : null;

  const toOrder = (
    <Button
      title={checkoutMode ? 'Back to the checkout' : 'Back to the order'}
      variant="secondary"
      onPress={viewOrder}
      testID="back-to-order"
    />
  );

  /**
   * An order with nothing to pay: cancelled, or otherwise past the point where
   * the server would open a payment for it. No amount, no methods, no button —
   * the website's `NothingToPayPanel`. Everything said is the order's own
   * record; the reason is shown only when the server recorded one.
   */
  const nothingToPay = () => {
    const cancelled = item.status === 'CANCELLED';
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Badge label={item.status} testID="payment-order-status" />
        <Alert
          tone={cancelled ? 'warning' : 'info'}
          title={
            cancelled
              ? `This ${checkoutMode ? 'checkout' : 'order'} was cancelled`
              : `This ${checkoutMode ? 'checkout' : 'order'} is not waiting for payment`
          }
          testID="nothing-to-pay"
        >
          <AppText variant="small" color={colors.inkSoft}>
            {cancelled
              ? `${named} was cancelled${
                  formatDay(item.cancelledAt) ? ` on ${formatDay(item.cancelledAt)}` : ''
                }, so there is nothing to pay.`
              : checkoutMode
                ? `${named} has nothing left to pay. Open it to see where each order stands.`
                : `${named} cannot be paid for from here. Open the order to see where it stands.`}
          </AppText>
          {/* Shown only when the server recorded one. */}
          {cancelled && item.cancellationReason ? (
            <AppText variant="caption" color={colors.muted}>
              Reason: {item.cancellationReason}
            </AppText>
          ) : null}
        </Alert>
        <Button title={viewLabel} onPress={viewOrder} testID="view-order" />
      </ScrollView>
    );
  };

  /* -------------------------------------------------------------- cancelled */

  /**
   * CANCELLED COMES FIRST — as on the website (`pages/Payment.jsx`: `cancelled ?
   * … : isCod ? … : alreadyPaid ? …`).
   *
   * A cancelled order has nothing to pay, whatever else is true of it. Asked
   * later, the questions below answered for it: a cancelled cash-on-delivery
   * order was shown an "Amount due on delivery", and a cancelled order that
   * had been paid for was told it "is confirmed". Neither is so. What became
   * of money already paid is on the order itself, where "View your order"
   * leads — this screen is only about paying.
   *
   * It is the SERVER's status that is read. Nothing here cancels anything, or
   * decides that an order is cancelled.
   */
  if (item.status === 'CANCELLED') return nothingToPay();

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
            {checkoutMode ? `${named} is paid — every seller's order is confirmed` : `${named} is confirmed`}
            {payment?.reference ? ` (reference ${payment.reference})` : ''}.
          </AppText>
        </Card>
        <Button title={viewLabel} onPress={viewOrder} testID="view-order" />
        <Button title="Keep shopping" variant="secondary" onPress={() => router.replace('/(tabs)')} />
      </ScrollView>
    );
  }

  if (isCod) {
    // Never a cancelled order: that was answered above.
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Alert
          tone={alreadyPaid ? 'success' : 'info'}
          title={alreadyPaid ? 'Payment received' : 'Order confirmed'}
          testID="cod-notice"
        >
          {alreadyPaid
            ? `The cash for ${checkoutMode ? 'checkout' : 'order'} ${item.orderNumber} was collected on delivery.`
            : checkoutMode
              ? `${named} is confirmed. You pay each seller's order in cash when it is delivered.`
              : `${named} is confirmed. You pay in cash when it is delivered.`}
        </Alert>
        <Card>
          <Badge
            label={alreadyPaid ? 'Paid' : 'Due on delivery'}
            tone={alreadyPaid ? 'success' : 'warning'}
            testID="cod-badge"
          />
          <View style={{ marginTop: spacing.sm }}>
            <SummaryRow label="Payment method" value="Cash on Delivery" />
            <SummaryRow
              label="Payment status"
              value={alreadyPaid ? 'Paid' : 'Due on delivery'}
            />
            <SummaryRow
              label={alreadyPaid ? 'Amount paid' : 'Amount due on delivery'}
              value={formatMoney(item.totals.grandTotal)}
              strong
              testID="cod-amount"
            />
          </View>
          {/* No gateway controls: nothing the buyer does here can mark it paid. */}
          {!alreadyPaid ? (
            <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
              Please keep the amount ready. The payment is recorded when the cash is collected —
              nothing on this screen can mark it paid.
            </AppText>
          ) : null}
        </Card>
        <Button title={viewLabel} onPress={viewOrder} testID="view-order" />
      </ScrollView>
    );
  }

  const razorpayPanel = () => (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      {header}
      <RazorpayPaymentPanel
        payment={payment!}
        state={razorpay.state}
        usable={razorpay.usable}
        canPay={razorpay.canPay}
        polling={razorpayPoll.active}
        busy={busy}
        checking={checking}
        checkedAt={checkedAt}
        onPay={() => void razorpay.pay()}
        onCheck={() => {
          razorpay.recover();
          void order.refetch();
          void attempts.refetch();
          void checkStatus();
        }}
        onRelease={razorpay.release}
      />
      {failure}
      {toOrder}
    </ScrollView>
  );

  /**
   * A closed gateway attempt is a confirmed failure only when the SERVER'S
   * decision says so, and only as read just now: while the order is being read
   * again, the last answer is not relied on. Until then, and for any status this
   * app does not know, it is not shown as failed, cancelled or uncharged.
   */
  const razorpayRetryClear = recovery?.retryEligible === true && !order.isFetching;
  const razorpaySettled =
    payment?.status === 'REFUNDED' ||
    ((payment?.status === 'FAILED' || payment?.status === 'CANCELLED') && razorpayRetryClear);
  if (razorpay.isRazorpay && payment && !pending && !razorpaySettled) return razorpayPanel();

  if (payment && !pending) {
    // FAILED, CANCELLED or REFUNDED. The server's own words for why, when it has them.
    const refunded = payment.status === 'REFUNDED';
    const expired = isExpired(payment);
    const mayRetry = !razorpay.isRazorpay || razorpayRetryClear;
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
            {refunded
              ? 'The amount has been returned to you.'
              : razorpay.isRazorpay
                ? 'This attempt is closed and your order is still waiting. You can start a new payment.'
                : failureGuidance(payment)}
          </AppText>
          {/* The server's own words for why, when it has them. */}
          {payment.failure?.message ? (
            <AppText variant="caption" color={colors.muted}>
              {payment.failure.message}
            </AppText>
          ) : null}
        </Alert>
        {failure}
        {/* A Razorpay callback the server has not answered yet may be a late
            capture of this attempt, so a second payment is not offered beside it. */}
        {razorpay.state.hold ? (
          <Alert tone="info" title="Please don’t pay again yet" testID="razorpay-hold">
            {UNRESOLVED_PAYMENT_MESSAGE}
          </Alert>
        ) : payable && mayRetry ? (
          <Button title="Try again" onPress={tryAgain} testID="try-again" />
        ) : null}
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

    if (razorpay.isRazorpay) return razorpayPanel();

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

  if (!payable) return nothingToPay();

  // Held by the server, with no attempt in the page of them this screen reads.
  if (held) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        {header}
        <Alert tone="warning" title="Your payment is being verified" testID="razorpay-unresolved">
          {UNRESOLVED_PAYMENT_MESSAGE}
        </Alert>
        <Button
          title="Check payment status"
          variant="secondary"
          onPress={() => {
            void order.refetch();
            void attempts.refetch();
          }}
          loading={order.isFetching}
          testID="check-payment"
        />
        {toOrder}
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
        // If the order's attempts could not be read, whether anything was charged
        // is exactly what is not known.
        message={
          attempts.isError
            ? `We couldn’t check this order’s payments just now. Please try again in a moment before paying. (${error.message})`
            : `Nothing has been charged. Try again in a moment — your order is still waiting. (${error.message})`
        }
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
          Your payable amount is calculated securely from your order.
        </AppText>
      </Card>

      {failure}

      {startBlocked ? (
        <Alert tone="warning" title="We couldn’t check this order’s payments" testID="payment-start-blocked">
          Please check your connection and try again before paying.
        </Alert>
      ) : null}

      <Button
        title="Continue"
        onPress={() => void start()}
        loading={initiate.isPending || confirmCod.isPending || checkingAttempts}
        // Disabled while a request is out: a double tap here is two attempts.
        disabled={!method || busy}
        testID="pay-continue"
      />
      {toOrder}
    </ScrollView>
  );
}
