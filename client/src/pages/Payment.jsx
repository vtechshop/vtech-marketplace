import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Container } from '@/components/layout/Container';
import { CheckoutSteps } from '@/components/layout/CheckoutSteps';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Spinner } from '@/components/ui/Spinner';
import { PageHeader } from '@/components/ui/PageHeader';
import { PageLoader } from '@/components/feedback/PageLoader';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/cn';
import { orderKeys, useOrder, usePaymentOptions, useConfirmCashOnDelivery } from '@/features/orders/useOrders';
import {
  checkoutAsPayable,
  checkoutKeys,
  useCheckout,
  useCheckoutPaymentOptions,
  useCheckoutPayments,
  useConfirmCheckoutCod,
  useInitiateCheckoutPayment,
} from '@/features/checkouts/useCheckouts';
import {
  paymentBadge,
  failureHeading,
  failureGuidance,
} from '@/features/payments/paymentStatus';
import {
  useInitiatePayment,
  useCancelPayment,
  useVerifyPayment,
  usePayment,
  useOrderPayments,
  newIdempotencyKey,
} from '@/features/payments/usePayments';
import { useRazorpayCheckout, isUsableCheckout } from '@/features/payments/useRazorpayCheckout';
import { useCashfreeCheckout, isUsableCashfreeCheckout } from '@/features/payments/useCashfreeCheckout';
import {
  PAYMENT_RETRY_BLOCKED,
  PAYMENT_VERIFYING_MESSAGE,
  heldAttempt,
  isGatewayAttempt,
  isRecoveryHeld,
  needsRecoveryCheck,
} from '@/features/payments/paymentRecovery';

/**
 * Pay for an order.
 *
 * THE SHAPE OF THIS PAGE FOLLOWS ONE RULE: THE SERVER DECIDES
 * ----------------------------------------------------------
 * Every state below is read from the server's `payment.status`. The page holds
 * no belief of its own about whether money moved, which is what makes all three
 * awkward cases work:
 *
 *   Refresh mid-payment     the page reloads, asks the server for this
 *                           order's attempts, and resumes the one still open
 *                           — it does not offer the choice of method again
 *                           for a payment that is already under way.
 *   Customer closes the
 *   gateway tab             the gateway's webhook confirms server-side; the
 *                           poll below picks it up without the browser
 *                           returning at all.
 *   Customer hits back      an already-paid order shows as paid, not as a
 *                           second chance to pay.
 *
 * DUPLICATE-SUBMIT PROTECTION, IN TWO PLACES
 * ------------------------------------------
 * The button disables while a request is in flight, which handles the impatient
 * double click. That alone is not enough — it does nothing for a request that
 * was actually sent and whose response was lost. So one idempotency key is
 * generated per visit and reused for every attempt from this page: the server
 * resolves a resend to the same payment rather than opening a second.
 *
 * CHOOSING HOW TO PAY
 * --------------------
 * The list of methods comes from the SERVER (`GET …/payment-options`): the
 * online methods the configured provider accepts, and cash on delivery only
 * when the server says this order may use it. The page never decides COD
 * eligibility for itself. If that request fails the page says so and offers to
 * try again; it does not fall back to a list of its own, because a method the
 * server did not offer is a method that may not exist.
 *
 * WHEN THERE IS NOTHING TO PAY
 * ----------------------------
 * The server opens an attempt only for an order that is PENDING or
 * PAYMENT_PENDING. An order in any other state — cancelled above all — is shown
 * as what it is, with no amount to pay, no methods and no button. That is a
 * courtesy to the reader, not the control: the server refuses the attempt
 * itself.
 *
 * UPI and card open an attempt at the gateway, and only the gateway's signed
 * confirmation can mark it paid. Cash on delivery opens no attempt at all: the
 * order is confirmed with the amount due, and it becomes paid only when a
 * seller or an administrator records the cash as collected.
 *
 * "CHECK PAYMENT STATUS" READS. IT NEVER CLAIMS.
 * ----------------------------------------------
 * When the provider hands back no hosted checkout URL (the mock provider in
 * development), the page offers two controls while an attempt is open: check
 * its status, or cancel it.
 *
 * Checking used to POST `{ outcome: 'PAID' }` to the verify endpoint. The
 * browser holds no provider signature, so the server rightly refused that
 * claim — and a refused verification is a terminal FAILED that releases the
 * stock. A customer pressing the one button that promised to LOOK at their
 * payment therefore failed it, every time: "Payment failed — the payment result
 * could not be verified", with nothing wrong at the provider at all. That is
 * the failure observed on a real order (PENDING -> FAILED via CLIENT_VERIFY,
 * SIGNATURE_MISMATCH).
 *
 * Now the button refetches the payment from the server, which is what its label
 * says. Only the provider's signed confirmation settles an attempt, and the
 * server still refuses an unsigned claim from anyone who sends one — that
 * guarantee lives server-side and is tested there, not in this page.
 *
 * RAZORPAY: THE BUYER OPENS CHECKOUT; THE SERVER DECIDES
 * ------------------------------------------------------
 * A Razorpay attempt carries `payment.checkout` (public key id, the order the
 * server opened, its amount and currency). "Pay now" opens Razorpay's own
 * Checkout for an attempt the server has just created, only when clicked. Its
 * success callback is sent to the server's verify endpoint, once; the page then
 * shows only what the server reads back. Closing the window, or a declined card
 * inside it, cancels nothing and fails nothing: the attempt stays open, its stock
 * held, and the poll keeps asking.
 *
 * CASHFREE: THE SAME RULES, WITH CASHFREE'S OWN CHECKOUT
 * --------------------------------------------------
 * A Cashfree attempt carries `payment.checkout` with the payment session the
 * server created (`paymentSessionId`, its mode, the Cashfree order id and the
 * amount). "Pay now" opens Cashfree's checkout with exactly that session, only
 * when clicked; when the buyer finishes, the server is asked to verify — it
 * asks Cashfree itself, the browser's word is not evidence. A buyer who comes
 * BACK to this page (Cashfree's return path, or a refresh) with an attempt
 * still open has it verified once, the same way. For a multi-seller checkout
 * the session is the GROUP's: one Cashfree payment for every order, however it
 * is split between the sellers — which the browser is never told.
 *
 * WHILE A PAYMENT IS UNRESOLVED THERE IS NO SECOND WAY TO PAY. No reopen, no new
 * attempt, no cash on delivery and no cancel. Whether that has lifted is the
 * server's `paymentRecovery` decision, read with the order and enforced again
 * when a payment is started (`features/payments/paymentRecovery.js`).
 *
 * A MULTI-SELLER CHECKOUT IS PAID HERE TOO (`/checkouts/:checkoutId/pay`). It is
 * one payment for one order per seller, and the server answers for it in the
 * same shapes: its attempts, its options, its recovery decision, and payments
 * read, verified and cancelled by id exactly as an order's. The page reads the
 * checkout as one order (`checkoutAsPayable`: its number, the amount still due,
 * one status), so every rule above applies unchanged.
 */

const SETTLED = ['PAID', 'FAILED', 'CANCELLED', 'REFUNDED'];

/** An attempt that is still open at the gateway. */
const IN_FLIGHT = ['INITIATED', 'PENDING'];

/** The order states the server will open a payment attempt for. No others. */
const PAYABLE_ORDER_STATUSES = ['PENDING', 'PAYMENT_PENDING'];

/**
 * What the buyer can choose, and the value the API takes for it.
 *
 * Both providers in this project (mock and Razorpay) accept CARD, UPI,
 * NETBANKING and WALLET. Each appears only when the server offers it
 * (`payment-options`); adding another is one entry here, with no other change.
 *
 * With Razorpay the choice here is where the buyer STARTS: Razorpay Checkout
 * itself offers every method enabled on the merchant account, and nothing on
 * this page narrows it.
 */
const METHODS = [
  { value: 'UPI', label: 'UPI / GPay', hint: 'Pay from any UPI app on your phone.' },
  { value: 'CARD', label: 'Credit / Debit Card', hint: 'Visa, Mastercard, RuPay and others.' },
  { value: 'NETBANKING', label: 'Net Banking', hint: 'Pay from your bank account online.' },
  { value: 'WALLET', label: 'Wallet', hint: 'Pay with a supported mobile wallet.' },
  { value: 'COD', label: 'Cash on Delivery', hint: 'Pay in cash when your order is delivered.' },
];

/**
 * Where an order's own page is.
 *
 * A wholesale order — one created by accepting a quotation — is paid for on this
 * same page, but it lives in the B2B area: its detail page, its actions and its
 * rules are the wholesale ones. Sending its buyer to the retail order page after
 * paying shows them an order with the wrong controls.
 */
const isWholesale = (order) => order?.channel === 'B2B';
/** Every wholesale order query of the buyer's — the prefix of `fulfillmentKeys` for that side. */
const WHOLESALE_BUYER_ORDERS = ['b2b', 'fulfillment', 'customer'];
const orderPath = (order) =>
  order?.isCheckout
    ? `/checkouts/${order.id}`
    : isWholesale(order)
      ? `/b2b/orders/${order.id}`
      : `/orders/${order.id}`;
/** "Order ORD-…" or, for a multi-seller checkout, "Checkout CHK-…". */
const named = (order) => `${order?.isCheckout ? 'Checkout' : 'Order'} ${order?.orderNumber ?? ''}`;
const viewLabel = (order) => (order?.isCheckout ? 'View your orders' : 'View your order');

export function Payment() {
  const { orderId, checkoutId } = useParams();
  const navigate = useNavigate();
  useDocumentTitle('Payment');

  // An order, or a multi-seller checkout read as one (see the note above).
  const checkoutMode = Boolean(checkoutId);
  const orderQuery = useOrder(checkoutMode ? null : orderId);
  const checkoutQuery = useCheckout(checkoutId, { enabled: checkoutMode });
  const subject = checkoutMode ? checkoutQuery : orderQuery;
  const subjectId = checkoutMode ? checkoutId : orderId;
  const {
    isPending: orderPending,
    isError,
    error,
    isFetching: orderFetching,
    refetch: refetchOrder,
  } = subject;
  const orderData = checkoutMode
    ? checkoutQuery.data && {
        order: checkoutAsPayable(checkoutQuery.data),
        paymentRecovery: checkoutQuery.data.paymentRecovery,
      }
    : orderQuery.data;

  // One key for this visit. `useRef`, not `useState`: it must survive every
  // re-render without ever being regenerated by one.
  const idempotencyKey = useRef(newIdempotencyKey());

  // The attempt opened from THIS visit. One left open by an earlier visit is
  // found below, from the server.
  const [openedId, setOpenedId] = useState(null);
  // Once the buyer has acted here, what an earlier visit left behind no longer
  // decides what this page shows.
  const [acted, setActed] = useState(false);
  // No default: nothing is chosen until the buyer chooses it.
  const [method, setMethod] = useState(null);

  const initiateForOrder = useInitiatePayment();
  const initiateForCheckout = useInitiateCheckoutPayment();
  const initiate = checkoutMode ? initiateForCheckout : initiateForOrder;
  const cancel = useCancelPayment();
  const confirmOrderCod = useConfirmCashOnDelivery();
  const confirmCheckoutCod = useConfirmCheckoutCod();
  const confirmCod = checkoutMode ? confirmCheckoutCod : confirmOrderCod;

  const order = orderData?.order ?? null;
  const alreadyPaid = order?.paymentStatus === 'VERIFIED';
  const isCod = order?.payment?.method === 'COD';
  const cancelled = order?.status === 'CANCELLED';

  // Whether there is anything to pay online at all — the server's own rule.
  const payable =
    Boolean(order) && !isCod && !alreadyPaid && PAYABLE_ORDER_STATUSES.includes(order.status);

  /**
   * An attempt an earlier visit left open, read from the server.
   *
   * Asked once the order is known to be payable, and consulted only until the
   * buyer acts on this page. If the request fails the page simply offers the
   * choice: the server reuses a live attempt on its own, so nothing is doubled.
   */
  const orderAttempts = useOrderPayments(orderId, { enabled: payable && !checkoutMode });
  const checkoutAttempts = useCheckoutPayments(checkoutId, { enabled: payable && checkoutMode });
  const attempts = checkoutMode ? checkoutAttempts : orderAttempts;
  const resumedId = useMemo(
    () => (attempts.data ?? []).find((attempt) => IN_FLIGHT.includes(attempt.status))?.id ?? null,
    [attempts.data],
  );
  const lookingForAttempt = payable && !acted && attempts.isPending;

  /**
   * THE SERVER'S ANSWER TO "MAY THIS ORDER BE PAID AGAIN?" While it says no for a
   * gateway payment, the unresolved attempt stays on screen, whatever this page
   * did before, instead of the choice of how to pay.
   */
  const recovery = orderData?.paymentRecovery ?? null;
  const held = payable && isRecoveryHeld(recovery, attempts.data);
  const heldId = held ? (resumedId ?? heldAttempt(attempts.data)?.id ?? null) : null;
  const paymentId = openedId ?? heldId ?? (acted ? null : resumedId);

  // Poll while an attempt is live: a webhook may settle it before the customer
  // ever comes back to this tab.
  const { data: paymentData, refetch: refetchPayment } = usePayment(paymentId, { poll: true });

  // A check the customer asked for, told apart from the background poll so the
  // button does not flicker every three seconds.
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState(null);
  const payment = paymentData?.payment ?? null;

  // The server's list of ways to pay — asked for only while the buyer is choosing.
  const choosing = payable && !paymentId && !lookingForAttempt && !held;
  const orderOptions = usePaymentOptions(orderId, { enabled: choosing && !checkoutMode });
  const checkoutOptions = useCheckoutPaymentOptions(checkoutId, { enabled: choosing && checkoutMode });
  const options = checkoutMode ? checkoutOptions : orderOptions;
  // Only what the server offered. A failed request offers nothing.
  const offered = options.isSuccess
    ? (options.data?.methods ?? []).filter((m) => m.available).map((m) => m.method)
    : [];

  /**
   * A wholesale order's own page keeps its own copy of the order, read before
   * the buyer came here to pay. Once this payment is confirmed that copy is out
   * of date — it still says "Payment Pending" and still offers "Pay now" — so it
   * is dropped, and the page the buyer goes back to asks the server again.
   *
   * Wholesale only, and only the wholesale copies. The retail order this page
   * itself is drawn from is left alone, so nothing about a retail payment moves.
   */
  const queryClient = useQueryClient();
  const paidWholesale = payment?.status === 'PAID' && isWholesale(order);
  useEffect(() => {
    if (paidWholesale) queryClient.invalidateQueries({ queryKey: WHOLESALE_BUYER_ORDERS });
  }, [paidWholesale, queryClient]);

  // A gateway with a hosted page: send the customer there, once.
  const redirectedTo = useRef(null);
  useEffect(() => {
    const url = payment?.redirectUrl;
    if (url && redirectedTo.current !== url && payment.status === 'PENDING') {
      redirectedTo.current = url;
      window.location.assign(url);
    }
  }, [payment?.redirectUrl, payment?.status]);

  const settled = payment && SETTLED.includes(payment.status);

  /**
   * ONCE THE PAYMENT SETTLES, READ THE ORDER AGAIN — as the app does.
   *
   * A payment settled by the gateway's webhook is seen here only through the
   * poll, and this page's copy of the order was read while it was still
   * waiting. Usually the payment alone tells the story. Not always: if an item
   * sold out while the payment was in progress, the server records the payment,
   * cancels the order and refunds it — and the old copy would go on showing
   * "Payment received" for an order that was cancelled. Read afresh, the order
   * says what happened, and "cancelled" is the first thing this page asks.
   */
  const settledStatus = settled ? payment.status : null;
  useEffect(() => {
    if (!settledStatus) return;
    queryClient.invalidateQueries({
      queryKey: checkoutMode ? checkoutKeys.detail(subjectId) : orderKeys.detail(subjectId),
    });
  }, [settledStatus, subjectId, checkoutMode, queryClient]);

  /**
   * RAZORPAY STANDARD CHECKOUT — opened by the buyer, never by the page.
   *
   * The attempt's `checkout` block comes from the server on every read of the
   * payment, so a refreshed tab reopens the SAME attempt rather than starting
   * another. Checkout's success callback goes to the server to verify; a
   * dismissed window or a declined card changes nothing and is only described.
   * Whether the order is paid is still `payment.status`, from the server.
   */
  const razorpay = useRazorpayCheckout();
  const cashfree = useCashfreeCheckout();
  const verifyPayment = useVerifyPayment();
  // Attempts this visit has opened Checkout for. Once shown, a closed window
  // proves nothing, so the same attempt is not offered again.
  const [checkoutOpened, setCheckoutOpened] = useState(() => new Set());
  // The attempt the server has just CREATED for this visit (not reused): the
  // only one that can be known never to have been shown to the buyer.
  const [freshAttemptId, setFreshAttemptId] = useState(null);
  // The attempts and the decision are read again before anything new starts.
  const starting = useRef(false);
  const [checkingRecovery, setCheckingRecovery] = useState(false);
  const [startBlocked, setStartBlocked] = useState(false);
  // What the last Checkout window said, in this page's words. Never a payment verdict.
  const [checkoutNotice, setCheckoutNotice] = useState(null);
  // Razorpay payment ids already sent for verification: one verify per payment.
  const verifiedPayments = useRef(new Set());

  /**
   * CASHFREE: BACK ON THIS PAGE WITH AN ATTEMPT STILL OPEN — ASK THE SERVER ONCE.
   *
   * Cashfree sends the buyer back to this page (the return path the server gave
   * it), and a refresh lands here too. Either way an open attempt that this
   * visit did not just create may already be paid. Verify asks Cashfree from
   * the server and changes nothing unless Cashfree vouches for a capture, so it
   * is safe to ask — once per attempt per visit; the poll does the rest.
   */
  const returnVerified = useRef(new Set());
  const { mutate: verifyMutate } = verifyPayment;
  const returningCashfree =
    payment?.provider === 'cashfree' && payment.status === 'PENDING' && payment.id !== freshAttemptId
      ? payment
      : null;
  const returningId = returningCashfree?.id ?? null;
  const returningOrderId = returningCashfree?.checkout?.orderId ?? null;
  useEffect(() => {
    if (!returningId || returnVerified.current.has(returningId)) return;
    returnVerified.current.add(returningId);
    verifyMutate(
      { paymentId: returningId, providerPayload: returningOrderId ? { order_id: returningOrderId } : {} },
      { onSettled: () => refetchPayment() },
    );
  }, [returningId, returningOrderId, verifyMutate, refetchPayment]);

  const busy =
    initiate.isPending || cancel.isPending || confirmCod.isPending || checking
    || checkingRecovery || verifyPayment.isPending || razorpay.busy || cashfree.busy;

  const failure = useMemo(() => {
    const refusal = initiate.error ?? cancel.error ?? confirmCod.error ?? null;
    // The page is already saying this, in the panel for the held attempt.
    return refusal?.code === PAYMENT_RETRY_BLOCKED && held ? null : refusal;
  }, [initiate.error, cancel.error, confirmCod.error, held]);

  if (orderPending) {
    return <PageLoader label={checkoutMode ? 'Loading your checkout…' : 'Loading your order…'} />;
  }

  if (isError) {
    const thing = checkoutMode ? 'checkout' : 'order';
    return (
      <Container className="flex flex-col items-center gap-4 py-20 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          {error.status === 404
            ? `${checkoutMode ? 'Checkout' : 'Order'} not found`
            : `Could not load this ${thing}`}
        </h1>
        <p className="max-w-md text-sm text-muted">
          {error.status === 404 ? `This ${thing} does not exist, or it is not yours.` : error.message}
        </p>
        <Link to="/orders">
          <Button variant="secondary">Back to your orders</Button>
        </Link>
      </Container>
    );
  }

  /**
   * `mutate`, not `mutateAsync`: a refused attempt — the stock a retry must
   * re-reserve may be gone — is shown above from `initiate.error`, verbatim.
   * Awaiting `mutateAsync` with nothing to catch it ALSO threw that refusal
   * as an unhandled promise rejection.
   */
  const startPayment = async (chosen = method) => {
    if (!chosen || starting.current) return;
    setActed(true);
    setStartBlocked(false);

    /**
     * An order with a gateway attempt: ask the server again first, rather than
     * acting on what this page last read. The server enforces the same decision
     * on the request below, so this only spares the buyer a refusal.
     */
    if (needsRecoveryCheck(recovery, attempts.data)) {
      starting.current = true;
      setCheckingRecovery(true);
      const [freshOrder, freshAttempts] = await Promise.all([refetchOrder(), attempts.refetch()]);
      starting.current = false;
      setCheckingRecovery(false);
      if (
        freshOrder.isError
        || freshAttempts.isError
        || isRecoveryHeld(freshOrder.data?.paymentRecovery ?? null, freshAttempts.data)
      ) {
        setStartBlocked(true);
        return;
      }
    }

    // Cash on delivery opens no gateway attempt: the server confirms the order.
    if (chosen === 'COD') {
      confirmCod.mutate(subjectId);
      return;
    }
    setCheckedAt(null);
    // Held until the server answers: a second click that lands before the
    // button re-renders as disabled must not send a second request, whose
    // "reused" answer would replace the first and hide "Pay now".
    starting.current = true;
    initiate.mutate(
      checkoutMode
        ? { checkoutId, method: chosen, idempotencyKey: idempotencyKey.current }
        : { orderId, method: chosen, idempotencyKey: idempotencyKey.current },
      {
        onSuccess: (result) => {
          if (!result.payment.reused) setFreshAttemptId(result.payment.paymentId);
          setOpenedId(result.payment.paymentId);
        },
        onSettled: () => {
          starting.current = false;
        },
      },
    );
  };

  /** Ask the server what this attempt's status is now. Changes nothing. */
  const checkStatus = async () => {
    setChecking(true);
    // `refetch` resolves with the query result, error included; it never rejects.
    await Promise.all([
      refetchPayment(),
      // For a gateway attempt, the decision about what may happen next as well.
      ...(isGatewayAttempt(payment) ? [refetchOrder(), attempts.refetch()] : []),
    ]);
    setChecking(false);
    setCheckedAt(new Date());
  };

  const isRazorpay = payment?.provider === 'razorpay';
  const isCashfree = payment?.provider === 'cashfree';
  const isGateway = isRazorpay || isCashfree;
  const gateway = isCashfree ? cashfree : razorpay;
  const gatewayName = isCashfree ? 'Cashfree' : 'Razorpay';
  const gatewayUsable = isCashfree
    ? isUsableCashfreeCheckout(payment?.checkout)
    : isUsableCheckout(payment?.checkout);

  /**
   * Hand Razorpay's success callback to the SERVER, once.
   *
   * The page shows "Verifying…" and then whatever the server reads back. A
   * capture the server confirms becomes PAID through the payment it returns and
   * the poll; anything else — not yet captured, a timeout, an unreachable
   * server — leaves the attempt open, and the poll keeps asking. The callback's
   * fields are passed through untouched and never logged.
   */
  const verifyCheckout = (attemptId, providerPayload, key = providerPayload?.razorpay_payment_id) => {
    if (!key || verifiedPayments.current.has(key)) return;
    verifiedPayments.current.add(key);
    setCheckoutNotice(null);

    verifyPayment.mutate(
      { paymentId: attemptId, providerPayload },
      {
        onSuccess: (result) => {
          if (!result?.verified) setCheckoutNotice('unconfirmed');
        },
        // A timeout or a dropped connection: the server may well have settled
        // it. Ask it, rather than guess.
        onError: () => setCheckoutNotice('verifyFailed'),
        onSettled: () => {
          refetchPayment();
        },
      },
    );
  };

  /** Open Razorpay Checkout for the attempt on screen — only when the buyer asks. */
  const openCheckout = () => {
    if (!payment || !gatewayUsable) return;
    const attemptId = payment.id;
    setCheckoutNotice(null);
    const opening = isCashfree
      ? cashfree.open(payment.checkout, {
          // Finished in Cashfree: the server asks Cashfree, once per attempt.
          onSuccess: (providerPayload) => verifyCheckout(attemptId, providerPayload, `cashfree:${attemptId}`),
          // Closed, or an error inside it: nothing is cancelled or failed.
          onDismiss: () => {
            setCheckoutNotice('dismissed');
            refetchPayment();
          },
        })
      : razorpay.open(payment.checkout, {
        onSuccess: (providerPayload) => verifyCheckout(attemptId, providerPayload),
        // Closing the window is not a failure and cancels nothing: the attempt
        // stays open, its stock stays held, and it can be reopened.
        onDismiss: () => {
          setCheckoutNotice('dismissed');
          refetchPayment();
        },
        // Checkout stays open for another try on the same order.
        onPaymentFailed: () => setCheckoutNotice('declined'),
      });
    opening.then((opened) => {
      if (opened) setCheckoutOpened((previous) => new Set(previous).add(attemptId));
    });
  };

  // Only an attempt the server just created, whose Checkout has never been shown.
  const canPay =
    isGateway
    && payment.status === 'PENDING'
    && gatewayUsable
    && payment.id === freshAttemptId
    && !checkoutOpened.has(payment.id);
  const razorpayStage = verifyPayment.isPending
    ? 'verifying'
    : checkoutNotice === 'unconfirmed' || checkoutNotice === 'verifyFailed'
      ? 'awaiting'
      : canPay || gateway.busy || (payment?.id === freshAttemptId && !checkoutOpened.has(payment?.id))
        ? 'ready'
        : 'held';

  /**
   * A closed gateway attempt is a confirmed failure only when the SERVER'S
   * decision says so, and only as read just now: while the order is being read
   * again, the last answer is not relied on.
   */
  const retryClear = recovery?.retryEligible === true && !orderFetching;
  const closedAttempt = Boolean(payment) && ['FAILED', 'CANCELLED'].includes(payment.status);
  const unresolvedClosed = isGateway && closedAttempt && !retryClear;
  const showPending = Boolean(payment) && (!settled || unresolvedClosed);
  const showFailed = closedAttempt && !unresolvedClosed;

  return (
    <Container size="form" className="flex flex-col gap-6">
      {/* The cart → details → payment steps describe a retail checkout. A wholesale
          order came from an accepted quotation, not a cart, so it has none. */}
      {!isWholesale(order) && <CheckoutSteps current={2} />}
      <PageHeader
        title="Payment"
        description={`${named(order)}${
          order.isCheckout ? ` · ${order.sellerCount} orders, one payment` : ''
        } · ${formatMoney(order.totals.grandTotal)}`}
        actions={
          cancelled ? (
            <Badge tone="neutral">Cancelled</Badge>
          ) : isCod ? (
            <Badge tone={alreadyPaid ? 'success' : 'warning'}>
              {alreadyPaid ? 'Paid' : 'Due on delivery'}
            </Badge>
          ) : (
            payment && (
              <Badge tone={paymentBadge(payment).tone}>{paymentBadge(payment).label}</Badge>
            )
          )
        }
      />

      {failure && <Alert tone="danger">{failure.message}</Alert>}

      {cancelled ? (
        <NothingToPayPanel order={order} cancelled />
      ) : isCod ? (
        <CashOnDeliveryPanel order={order} collected={alreadyPaid} />
      ) : alreadyPaid && payment?.status !== 'PAID' ? (
        // An order paid on an earlier visit. A payment that settled on THIS
        // visit keeps its own card below — its reference and "View your order"
        // — now that the order is read again once it settles.
        <PaidPanel order={order} />
      ) : !payable && !payment ? (
        <NothingToPayPanel order={order} />
      ) : (
        <Card>
          <Card.Body className="flex flex-col gap-4">
            {!payment && (lookingForAttempt || Boolean(paymentId)) && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Spinner size="sm" /> Checking this order&rsquo;s payment…
              </p>
            )}

            {!payment && choosing && (
              <IdlePanel
                total={order.totals.grandTotal}
                methods={offered}
                loading={options.isPending}
                failed={options.isError}
                retrying={options.isFetching}
                onRetry={() => options.refetch()}
                method={method}
                onChoose={setMethod}
              />
            )}

            {!payment && held && (
              <Alert tone="warning" title="Your payment is being verified">
                <p className="text-sm">{PAYMENT_VERIFYING_MESSAGE}</p>
              </Alert>
            )}

            {showPending && (
              <PendingPanel
                payment={payment}
                checkedAt={checkedAt}
                gateway={
                  isGateway
                    ? {
                        name: gatewayName,
                        stage: unresolvedClosed ? 'held' : razorpayStage,
                        notice: checkoutNotice,
                        usable: gatewayUsable,
                        loadError: gateway.loadError,
                        loading: gateway.phase === 'loading',
                      }
                    : null
                }
              />
            )}

            {payment?.status === 'PAID' && <PaidPanel order={order} payment={payment} />}

            {showFailed && <FailedPanel payment={payment} />}

            {startBlocked && !held && (
              <Alert tone="warning" title="We couldn&rsquo;t check this order&rsquo;s payments">
                <p className="text-sm">Please check your connection and try again before paying.</p>
              </Alert>
            )}
          </Card.Body>

          <Card.Footer className="flex flex-col gap-3">
            {!payment && choosing && (
              <Button
                fullWidth
                size="lg"
                onClick={() => startPayment()}
                isLoading={initiate.isPending || confirmCod.isPending}
                disabled={busy || !method || !offered.includes(method)}
              >
                Continue
              </Button>
            )}

            {!payment && held && (
              <Button variant="secondary" fullWidth isLoading={orderFetching} onClick={() => refetchOrder()}>
                Check payment status
              </Button>
            )}

            {showPending && (
              isGateway ? (
                <GatewayControls
                  name={gatewayName}
                  canPay={canPay && !unresolvedClosed}
                  opening={gateway.busy}
                  verifying={verifyPayment.isPending}
                  busy={busy}
                  checking={checking}
                  onPay={openCheckout}
                  onCheck={checkStatus}
                />
              ) : (
                <PendingControls
                  payment={payment}
                  busy={busy}
                  checking={checking}
                  onCheck={checkStatus}
                  onCancel={() => cancel.mutate({ paymentId: payment.id })}
                />
              )
            )}

            {showFailed && (
              <Button
                fullWidth
                disabled={busy}
                isLoading={initiate.isPending || checkingRecovery}
                onClick={() => {
                  // A retry is a NEW attempt with a NEW key. Reusing the old one
                  // would resolve back to the failed payment, which is exactly
                  // what the key is for and exactly wrong here.
                  idempotencyKey.current = newIdempotencyKey();
                  setOpenedId(null);
                  // What the last Checkout window said belongs to the old attempt.
                  setCheckoutNotice(null);
                  // An attempt resumed after a refresh was chosen on an earlier
                  // visit, so its method is the attempt's own.
                  startPayment(method ?? payment.method);
                }}
              >
                Try again
              </Button>
            )}

            {payment?.status === 'PAID' && (
              <Button fullWidth onClick={() => navigate(orderPath(order))}>
                {viewLabel(order)}
              </Button>
            )}

            <Link
              to={orderPath(order)}
              className="text-center text-xs font-semibold text-muted underline underline-offset-2 hover:text-ink"
            >
              {order.isCheckout ? 'Back to the checkout' : 'Back to the order'}
            </Link>
          </Card.Footer>
        </Card>
      )}
    </Container>
  );
}

/**
 * An order with nothing to pay: cancelled, or otherwise past the point where
 * the server would open a payment for it.
 *
 * No amount to pay, no methods, no button — and no attempt is made on the
 * reader's behalf. Everything said here is the order's own record; the reason
 * is shown only when the server recorded one.
 */
function NothingToPayPanel({ order, cancelled = false }) {
  const when = cancelled && order.cancelledAt ? new Date(order.cancelledAt) : null;
  const dated = when && !Number.isNaN(when.getTime());

  return (
    <Card>
      <Card.Body className="flex flex-col gap-4">
        <Alert
          tone={cancelled ? 'warning' : 'info'}
          title={
            cancelled
              ? `This ${order.isCheckout ? 'checkout' : 'order'} was cancelled`
              : `This ${order.isCheckout ? 'checkout' : 'order'} is not waiting for payment`
          }
        >
          <p className="text-sm">
            {cancelled
              ? `${named(order)} was cancelled${
                  dated ? ` on ${when.toLocaleDateString([], { dateStyle: 'medium' })}` : ''
                }, so there is nothing to pay.`
              : order.isCheckout
                ? `${named(order)} has nothing left to pay. Open it to see where each order stands.`
                : `${named(order)} cannot be paid for from here. Open the order to see where it stands.`}
          </p>
          {cancelled && order.cancellationReason && (
            <p className="mt-1 text-xs text-muted">Reason: {order.cancellationReason}</p>
          )}
        </Alert>
      </Card.Body>

      <Card.Footer>
        <Link to={orderPath(order)}>
          <Button fullWidth size="lg">{viewLabel(order)}</Button>
        </Link>
      </Card.Footer>
    </Card>
  );
}

function IdlePanel({ total, methods, loading, failed, retrying, onRetry, method, onChoose }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-soft">
        You are about to pay{' '}
        <strong className="font-display text-2xl font-semibold tracking-tight text-ink tabular-nums">
          {formatMoney(total)}
        </strong>
        .
      </p>

      {/*
        A real radio group: one `fieldset`, one `legend`, and a `label` around
        each input. Arrow keys move between the options and the whole row is a
        hit target, which is what makes this usable on a phone — none of which
        survives if the radio is replaced with a styled div.
      */}
      <fieldset className="flex flex-col gap-2.5 border-0 p-0">
        <legend className="mb-2.5 text-sm font-semibold text-ink">Payment method</legend>

        {loading && (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" /> Loading payment methods…
          </p>
        )}

        {/*
          The server could not be asked, so nothing is offered. A list of our
          own here would be a guess, and a buyer who chose from it would be
          choosing something the server may not accept.
        */}
        {failed && (
          <Alert tone="danger" title="Could not load the payment methods">
            <p className="text-sm">
              Nothing has been charged. Try again in a moment — your order is still waiting.
            </p>
            <Button variant="secondary" size="sm" className="mt-3" isLoading={retrying} onClick={onRetry}>
              Try again
            </Button>
          </Alert>
        )}

        {!loading && !failed && methods.length === 0 && (
          <Alert tone="warning" title="No payment method is available right now">
            <p className="text-sm">Nothing has been charged, and your order is still waiting.</p>
          </Alert>
        )}

        {METHODS.filter((option) => methods.includes(option.value)).map((option) => {
          const chosen = method === option.value;

          return (
            <label
              key={option.value}
              className={cn(
                'flex cursor-pointer items-center gap-3.5 rounded-xl border p-4 transition-[border-color,background-color,box-shadow]',
                chosen
                  ? 'border-brand-600 bg-brand-50/70 shadow-[0_0_0_1px_var(--color-brand-600)]'
                  : 'border-border-strong hover:border-ink/35 hover:bg-surface-muted',
              )}
            >
              <input
                type="radio"
                name="paymentMethod"
                value={option.value}
                checked={chosen}
                onChange={() => onChoose(option.value)}
                className="size-[1.125rem] shrink-0 cursor-pointer accent-brand-600"
              />
              <MethodIcon method={option.value} chosen={chosen} />
              <span className="min-w-0 text-sm">
                <span className={cn('block font-semibold', chosen ? 'text-brand-800' : 'text-ink')}>
                  {option.label}
                </span>
                <span className="block text-xs text-muted">{option.hint}</span>
              </span>
            </label>
          );
        })}
      </fieldset>

      <p className="text-xs text-muted">
        Your payable amount is calculated securely from your order.
      </p>
    </div>
  );
}

/**
 * A cash-on-delivery order: confirmed, with the amount still to pay — or paid,
 * once the cash has been collected.
 *
 * No gateway controls anywhere on it: no "Pay", no "Check payment status", no
 * retry. There is no online attempt to act on, and nothing the buyer does here
 * can mark it paid — a seller or an administrator records the cash.
 */
function CashOnDeliveryPanel({ order, collected }) {
  return (
    <Card>
      <Card.Body className="flex flex-col gap-4">
        <Alert tone={collected ? 'success' : 'info'} title={collected ? 'Payment received' : 'Order confirmed'}>
          <p className="text-sm">
            {collected
              ? `The cash for ${order.isCheckout ? 'checkout' : 'order'} ${order.orderNumber} was collected on delivery.`
              : order.isCheckout
                ? `${named(order)} is confirmed. You pay each seller's order in cash when it is delivered.`
                : `${named(order)} is confirmed. You pay in cash when it is delivered.`}
          </p>
        </Alert>

        <dl className="grid grid-cols-1 gap-4 rounded-xl bg-surface-muted p-4 text-sm sm:grid-cols-3">
          <Detail label="Payment method" value="Cash on Delivery" />
          <Detail label="Payment status" value={collected ? 'Paid' : 'Due on delivery'} />
          <Detail
            label={collected ? 'Amount paid' : 'Amount due on delivery'}
            value={formatMoney(order.totals.grandTotal)}
          />
        </dl>

        {!collected && (
          <p className="text-xs text-muted">
            Please keep the amount ready. The payment is recorded when the cash is collected — nothing
            on this page can mark it paid.
          </p>
        )}
      </Card.Body>

      <Card.Footer>
        <Link to={orderPath(order)}>
          <Button fullWidth size="lg">{viewLabel(order)}</Button>
        </Link>
      </Card.Footer>
    </Card>
  );
}

/**
 * What a Razorpay window's ending means, in words a buyer can act on.
 *
 * None of these is the payment's status — that is only ever the server's.
 * "Closed" and "declined" are said plainly as NOT the end: the attempt is still
 * open, its stock still held, and Checkout can be opened again.
 */
const CHECKOUT_NOTICES = {
  dismissed: {
    tone: 'info',
    title: 'The payment window was closed',
    body: PAYMENT_VERIFYING_MESSAGE,
  },
  declined: {
    tone: 'warning',
    title: 'That payment didn’t go through',
    body: 'You can try again in the Razorpay window, with the same method or another one.',
  },
  unconfirmed: {
    tone: 'info',
    title: 'Waiting for {gateway} to confirm your payment',
    body: PAYMENT_VERIFYING_MESSAGE,
  },
  verifyFailed: {
    tone: 'warning',
    title: 'We couldn’t confirm your payment yet',
    body: PAYMENT_VERIFYING_MESSAGE,
  },
};

function GatewayStatus({ gateway }) {
  const known = gateway.notice ? CHECKOUT_NOTICES[gateway.notice] : null;
  const notice = known && { ...known, title: known.title.replace('{gateway}', gateway.name) };

  return (
    <>
      {gateway.stage === 'verifying' ? (
        <div role="status" className="flex items-center gap-2.5 text-[0.9375rem] font-semibold text-ink">
          <Spinner size="sm" className="text-brand-600" />
          Verifying your payment…
        </div>
      ) : gateway.stage === 'awaiting' ? (
        <div className="flex items-center gap-2.5 text-[0.9375rem] font-semibold text-ink">
          <Spinner size="sm" className="text-brand-600" />
          Waiting for your payment to be confirmed…
        </div>
      ) : gateway.stage === 'held' ? (
        <div className="text-[0.9375rem] font-semibold text-ink">
          Payment status is still being confirmed
        </div>
      ) : (
        <div className="text-[0.9375rem] font-semibold text-ink">Ready to pay</div>
      )}

      {gateway.stage === 'held' && !notice && (
        <Alert tone="warning" title="Please don&rsquo;t pay again yet">
          <p className="text-sm">{PAYMENT_VERIFYING_MESSAGE}</p>
        </Alert>
      )}

      {gateway.stage === 'ready' && gateway.usable && (
        <p className="text-xs text-muted">
          Pay securely in {gateway.name} Checkout. Choose UPI, a card, net banking or a wallet there —
          whatever your payment options include.
        </p>
      )}

      {!gateway.usable && gateway.stage !== 'held' && (
        <Alert tone="warning" title="This payment can’t be opened right now">
          <p className="text-sm">Your order is still waiting. Please check its status again in a moment.</p>
        </Alert>
      )}

      {gateway.loading && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" /> Opening {gateway.name} Checkout…
        </p>
      )}

      {gateway.loadError && (
        <Alert tone="danger" title={`${gateway.name} Checkout couldn’t be opened`}>
          <p className="text-sm">Check your connection and try again. Your order is still waiting.</p>
        </Alert>
      )}

      {notice && (
        <Alert tone={notice.tone} title={notice.title}>
          <p className="text-sm">{notice.body}</p>
        </Alert>
      )}
    </>
  );
}

function PendingPanel({ payment, checkedAt, gateway = null }) {
  /**
   * The attempt's own deadline, when the server sent one.
   *
   * "Waiting…" with no end in sight is the state this page was criticised for:
   * it looks identical whether confirmation is seconds away or the window shut
   * ten minutes ago. The server stamps every attempt with an expiry and sweeps
   * the expired ones, so the page can say when the waiting stops.
   */
  const expiresAt = payment.expiresAt ? new Date(payment.expiresAt) : null;
  const expiryIsReal = expiresAt && !Number.isNaN(expiresAt.getTime());

  return (
    <div className="flex flex-col gap-3">
      {gateway ? (
        <GatewayStatus gateway={gateway} />
      ) : (
        <>
          <div className="flex items-center gap-2.5 text-[0.9375rem] font-semibold text-ink">
            <Spinner size="sm" className="text-brand-600" />
            Waiting for your payment to be confirmed…
          </div>
          <p className="text-xs text-muted">
            You can safely leave this page open. If you completed the payment elsewhere, this will
            update on its own — confirmation comes from the payment provider, not from this browser.
          </p>
        </>
      )}
      {checkedAt && (
        <p role="status" className="text-xs text-muted">
          Checked at{' '}
          <time dateTime={checkedAt.toISOString()} className="text-ink">
            {checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
          </time>
          {' '}— the payment provider has not confirmed this payment yet.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-surface-muted p-4 text-sm">
        <Detail label="Amount" value={formatMoney(payment.amount)} />
        {/* With a gateway's own Checkout the method is picked there, not here. */}
        <Detail label="Method" value={gateway ? `Chosen in ${gateway.name} Checkout` : payment.method} />
      </dl>
      {expiryIsReal && (
        <p className="text-xs text-muted">
          This attempt is held until{' '}
          <time dateTime={expiresAt.toISOString()} className="text-ink">
            {expiresAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </time>
          . If nothing has confirmed it by then it is closed, and you can start a new one.
        </p>
      )}
    </div>
  );
}

function PaidPanel({ order, payment }) {
  return (
    <Alert tone="success" title="Payment received">
      <p className="text-sm">
        {order.isCheckout
          ? `${named(order)} is paid — every seller's order is confirmed`
          : `${named(order)} is confirmed`}
        {payment?.reference ? ` (reference ${payment.reference})` : ''}.
      </p>
    </Alert>
  );
}

/**
 * How an attempt ended, and what that means for the order.
 *
 * Three outcomes arrive here wearing almost the same shape — a refusal, a
 * cancellation, and an attempt that simply timed out — and they used to read
 * identically: "Payment failed", in red. An expired attempt is not a refusal,
 * nobody declined anything, and telling a customer their payment "failed" when
 * the window merely closed invites them to go and check their bank.
 *
 * The server's own message is still shown verbatim underneath. This only adds
 * the heading and the "so what do I do now" line above it.
 */
function FailedPanel({ payment }) {
  const expired = payment.failure?.code === 'EXPIRED';
  const cancelled = payment.status === 'CANCELLED';

  /**
   * Three tones for three different stories: a cancellation the customer
   * chose (info), a window that simply closed (warning), and a refusal
   * (danger). Cancelled and failed were both red until this, which made the one
   * the customer did on purpose look exactly like the one that went wrong.
   */
  const tone = cancelled ? 'info' : expired ? 'warning' : 'danger';

  return (
    <Alert tone={tone} title={failureHeading(payment)}>
      <p className="text-sm">{failureGuidance(payment)}</p>
      {payment.failure?.message && (
        <p className="mt-1 text-xs text-muted">{payment.failure.message}</p>
      )}
    </Alert>
  );
}

/**
 * The controls beside an open attempt when the provider hands back no hosted
 * checkout page.
 *
 * Neither can make a payment succeed. "Check payment status" only reads, and
 * "Cancel payment" is the customer abandoning the attempt on purpose. A tester
 * who wants a successful payment has to drive the signed webhook, exactly as
 * the real gateway would.
 */
function PendingControls({ payment, busy, checking, onCheck, onCancel }) {
  if (payment.redirectUrl) {
    return (
      <p className="text-center text-xs text-muted">
        Redirecting you to {payment.provider}…
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Button
          variant="secondary"
          className="flex-1"
          disabled={busy}
          isLoading={checking}
          onClick={onCheck}
        >
          Check payment status
        </Button>
        <Button variant="ghost" className="flex-1" disabled={busy} onClick={onCancel}>
          Cancel payment
        </Button>
      </div>
      <p className="text-center text-xs text-muted">
        No hosted checkout is configured for the <strong>{payment.provider}</strong> provider.
        Checking asks the server for this payment&rsquo;s current status. Only the payment
        provider&rsquo;s signed confirmation can change it.
      </p>
    </div>
  );
}

/**
 * The controls beside an open GATEWAY attempt (Razorpay or Cashfree).
 *
 * "Pay now" opens Razorpay's own Checkout — only on a click, never on page load,
 * and only for an attempt whose Checkout has never been shown. While it is
 * loading, showing, or its result is being verified, every control is held so
 * nothing can be pressed twice. "Check payment status" only reads.
 *
 * THERE IS NO "CANCEL PAYMENT" HERE. The server refuses it for a live gateway
 * attempt: closing one releases the stock while the money may be on its way.
 * The buyer can leave instead; the attempt stays as it is.
 */
function GatewayControls({ name, canPay, opening, verifying, busy, checking, onPay, onCheck }) {
  return (
    <div className="flex flex-col gap-2">
      {canPay && (
        <Button fullWidth size="lg" disabled={busy} isLoading={opening || verifying} onClick={onPay}>
          Pay now
        </Button>
      )}
      <Button variant="secondary" fullWidth disabled={busy} isLoading={checking} onClick={onCheck}>
        Check payment status
      </Button>
      <p className="text-center text-xs text-muted">
        Payments are handled by {name}. Only {name}&rsquo;s confirmation, checked by our server,
        marks this order paid. You can safely leave this page; your payment&rsquo;s status is kept.
      </p>
    </div>
  );
}

/** A small picture for each payment method. Decorative: the label names it. */
function MethodIcon({ method, chosen }) {
  const paths = {
    UPI: <path d="M7 3.5h10a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5ZM10.5 17.5h3" />,
    CARD: (
      <>
        <rect x="3" y="5.5" width="18" height="13" rx="2" />
        <path d="M3 10h18M7 14.5h3" />
      </>
    ),
    COD: (
      <>
        <rect x="2.5" y="6.5" width="19" height="11" rx="1.5" />
        <circle cx="12" cy="12" r="2.5" />
        <path d="M6 9.5v5M18 9.5v5" />
      </>
    ),
    NETBANKING: <path d="M3.5 9.5 12 4.5l8.5 5M5.5 10.5v6M9.5 10.5v6M14.5 10.5v6M18.5 10.5v6M3.5 19.5h17" />,
    WALLET: (
      <>
        <rect x="3" y="6.5" width="18" height="12" rx="2" />
        <path d="M16 12.5h2.5M3 9.5h18" />
      </>
    ),
  };

  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-10 shrink-0 place-items-center rounded-full transition-colors',
        chosen ? 'bg-brand-600 text-white' : 'bg-surface-sunken text-ink-soft',
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="size-5"
      >
        {paths[method]}
      </svg>
    </span>
  );
}

function Detail({ label, value }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">{label}</dt>
      <dd className="mt-1 font-semibold tabular-nums text-ink">{value}</dd>
    </div>
  );
}

export default Payment;
