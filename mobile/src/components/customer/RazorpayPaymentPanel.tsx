import React from 'react';
import { View } from 'react-native';
import type { PaymentDTO } from '../../api/types';
import { formatMoney } from '../../lib/money';
import type {
  CheckoutNotice,
  CheckoutStage,
  CheckoutState,
} from '../../features/payments/razorpayCheckout';
import { UNRESOLVED_PAYMENT_MESSAGE } from '../../features/payments/razorpayRetry';
import { Alert, AppText, Badge, Button, Card, Divider, Row, colors, spacing } from '../../ui';

/**
 * A Razorpay attempt whose outcome the server has not settled.
 *
 * Nothing here says a payment succeeded or failed, that nothing was charged, or
 * that anything will be refunded: while the result is unknown, none of those is
 * known. "Paid" and a confirmed failure are drawn by the payment screen, from the
 * server's status.
 *
 * THERE IS NO "CANCEL PAYMENT" HERE, ON PURPOSE. On the server it closes the
 * attempt, marks the order's payment failed and releases the stock, without
 * asking the gateway. The buyer can always leave instead: the attempt stays as
 * it is and the server settles it. The server refuses that cancel for a live
 * Razorpay attempt in any case.
 */

export { UNRESOLVED_PAYMENT_MESSAGE };

const STAGE_HEADINGS: Record<Exclude<CheckoutStage, 'ready'>, string> = {
  opening: 'Opening Razorpay Checkout…',
  open: 'Checkout in progress',
  verifying: 'Verifying your payment…',
  awaiting: 'Waiting for your payment to be confirmed…',
};

const NOTICES: Record<
  CheckoutNotice,
  { tone: 'info' | 'warning' | 'danger'; title: string; body: string }
> = {
  dismissed: {
    tone: 'info',
    title: 'The payment window was closed',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  checkout_error: {
    tone: 'warning',
    title: 'The payment window closed with a problem',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  no_result: {
    tone: 'warning',
    title: 'We didn’t hear back from the payment window',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  // Only when the call itself failed, so no payment window was ever shown.
  not_opened: {
    tone: 'warning',
    title: 'The payment window didn’t open',
    body: 'Your order is still waiting. Please try again.',
  },
  unavailable: {
    tone: 'danger',
    title: 'Payments can’t be opened in this version of the app',
    body: 'Your order is still waiting. Please update the app.',
  },
  invalid: {
    tone: 'warning',
    title: 'This payment can’t be opened right now',
    body: 'Your order is still waiting. Please check its status again in a moment.',
  },
  read_failed: {
    tone: 'warning',
    title: 'We couldn’t reach the server',
    body: 'Check your connection and try again. The payment window opens once we can confirm this payment is still waiting.',
  },
  unconfirmed: {
    tone: 'info',
    title: 'Waiting for Razorpay to confirm your payment',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  rejected: {
    tone: 'warning',
    title: 'We couldn’t verify that payment response',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  mismatch: {
    tone: 'warning',
    title: 'That payment response wasn’t for this order',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  refused: {
    tone: 'danger',
    title: 'We couldn’t confirm this payment',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
  offline: {
    tone: 'warning',
    title: 'We can’t reach the server right now',
    body: UNRESOLVED_PAYMENT_MESSAGE,
  },
};

const clock = (date: Date) =>
  date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function RazorpayPaymentPanel({
  payment,
  state,
  usable,
  canPay,
  polling,
  busy,
  checking,
  checkedAt,
  onPay,
  onCheck,
  onRelease,
}: {
  payment: PaymentDTO;
  state: CheckoutState;
  usable: boolean;
  canPay: boolean;
  polling: boolean;
  busy: boolean;
  checking: boolean;
  checkedAt: Date | null;
  onPay: () => void;
  onCheck: () => void;
  onRelease: () => void;
}) {
  const live = payment.status === 'INITIATED' || payment.status === 'PENDING';
  const expiresAt = live && payment.expiresAt ? new Date(payment.expiresAt) : null;
  const expiryIsReal = Boolean(expiresAt) && !Number.isNaN(expiresAt!.getTime());
  const notice = state.notice ? NOTICES[state.notice] : null;
  const working = state.stage === 'opening' || state.stage === 'open' || state.stage === 'verifying';
  // Brand new, but the server sent nothing Checkout can open with.
  const cannotOpen = state.openable && !usable;
  const unresolved = !working && !canPay && !cannotOpen;

  const heading =
    state.stage !== 'ready'
      ? STAGE_HEADINGS[state.stage]
      : canPay
        ? 'Ready to pay'
        : cannotOpen
          ? NOTICES.invalid.title
          : 'Payment status is still being confirmed';

  return (
    <View style={{ gap: spacing.lg }}>
      <Card>
        <Row justify="space-between" align="flex-start">
          <AppText
            variant="heading"
            style={{ flex: 1 }}
            accessibilityLiveRegion="polite"
            testID={`razorpay-stage-${state.stage}`}
          >
            {heading}
          </AppText>
          <Badge
            label={canPay ? 'Awaiting payment' : 'Being confirmed'}
            tone="warning"
            testID="payment-status"
          />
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
          <AppText variant="caption">Chosen in Razorpay Checkout</AppText>
        </Row>
        {canPay && !state.notice ? (
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            Pay securely in Razorpay Checkout. Choose UPI, a card, net banking or a wallet there.
          </AppText>
        ) : null}
        {unresolved && !polling ? (
          <AppText
            variant="caption"
            color={colors.muted}
            style={{ marginTop: spacing.sm }}
            testID="razorpay-poll-stopped"
          >
            Not confirmed yet. Check the status again in a moment.
          </AppText>
        ) : null}
        {checkedAt ? (
          <AppText
            variant="caption"
            color={colors.muted}
            style={{ marginTop: spacing.xs }}
            accessibilityLiveRegion="polite"
            testID="payment-checked-at"
          >
            Checked at {clock(checkedAt)} — the payment provider has not confirmed this payment yet.
          </AppText>
        ) : null}
        {expiryIsReal ? (
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
            This attempt is held until{' '}
            {expiresAt!.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
          </AppText>
        ) : null}
      </Card>

      {notice ? (
        <Alert tone={notice.tone} title={notice.title} testID={`razorpay-notice-${state.notice}`}>
          {notice.body}
        </Alert>
      ) : cannotOpen ? (
        <Alert tone="warning" title={NOTICES.invalid.title} testID="razorpay-notice-invalid">
          {NOTICES.invalid.body}
        </Alert>
      ) : unresolved ? (
        <Alert tone="info" title="Please don’t pay again yet" testID="razorpay-unresolved">
          {UNRESOLVED_PAYMENT_MESSAGE}
        </Alert>
      ) : null}

      {canPay ? (
        <Button
          title="Pay now"
          onPress={onPay}
          loading={state.stage === 'opening'}
          disabled={busy || checking}
          testID="razorpay-pay"
        />
      ) : null}

      {state.stage === 'open' ? (
        <Button
          title="Not seeing the payment window?"
          variant="secondary"
          onPress={onRelease}
          testID="razorpay-release"
        />
      ) : null}

      <Button
        title="Check payment status"
        variant="secondary"
        onPress={onCheck}
        loading={checking}
        disabled={working || checking}
        testID="check-payment"
      />

      <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }}>
        Payments are handled by Razorpay. Only Razorpay’s confirmation, checked by our server, marks
        this order paid. You can safely leave this screen; your payment’s status is kept.
      </AppText>
    </View>
  );
}
