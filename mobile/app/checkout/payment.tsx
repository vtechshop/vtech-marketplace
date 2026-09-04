import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  useInitiatePayment,
  usePaymentStatus,
  useVerifyPayment,
} from '../../src/features/commerce/useCommerce';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  PAYMENT  (Phase P14)
 * ==========================================================================
 *
 * THE SERVER DECIDES WHETHER A PAYMENT SUCCEEDED. THIS SCREEN NEVER DOES.
 *
 * Three rules, and every one of them exists because breaking it is how a
 * marketplace gives away goods:
 *
 *   1. THE APP SENDS NO AMOUNT. It sends an order id. The server prices the
 *      order and the payment is for that. A client-supplied amount is ignored
 *      by the backend, which its own suite asserts.
 *
 *   2. THE APP NEVER DECLARES SUCCESS. It hands the gateway's payload to
 *      `/payments/:id/verify` and the server checks the provider's signature.
 *      An unsigned or forged "outcome: PAID" is refused. There is no code path
 *      here that marks an order paid.
 *
 *   3. NOTHING IS RETRIED. Opening a second attempt for one order is the
 *      double-charge shape. On failure the user is offered a fresh, deliberate
 *      attempt — never an automatic one (Phase P16).
 *
 * PENDING is a real outcome, not an error. Some rails settle asynchronously,
 * so the screen polls the server for the verdict rather than guessing.
 */

const TERMINAL_SUCCESS = ['PAID', 'CAPTURED'];
const TERMINAL_FAILURE = ['FAILED', 'CANCELLED', 'EXPIRED'];

export default function PaymentScreen() {
  const router = useRouter();
  const { orderId } = useLocalSearchParams<{ orderId: string }>();

  const initiate = useInitiatePayment();
  const verify = useVerifyPayment();

  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  // Only polls while an attempt is open and unsettled.
  const status = usePaymentStatus(paymentId ?? undefined, Boolean(paymentId));

  const current = status.data?.payment ?? null;
  const settledSuccess = current && TERMINAL_SUCCESS.includes(current.status);
  const settledFailure = current && TERMINAL_FAILURE.includes(current.status);

  const onStart = () => {
    if (!orderId || initiate.isPending) return;
    setStarted(true);

    initiate.mutate(
      { orderId, method: 'UPI' },
      {
        onSuccess: (result) => {
          setPaymentId(result.payment.paymentId);

          /**
           * A real gateway would send the customer to `redirectUrl` — a hosted
           * page, a UPI intent, or an SDK sheet — and return here through the
           * app's deep-link scheme.
           *
           * That handoff is provider-specific and this deployment runs the
           * MOCK provider, which is refused in production. So rather than
           * simulate a success the app cannot legitimately produce, the screen
           * polls the server for the real verdict. When a live provider is
           * configured, its return leg calls `verify` with the payload the
           * provider signed — the mutation below is already wired for it.
           */
        },
      },
    );
  };

  if (!orderId) {
    return <ErrorState title="No order to pay for" message="Start again from your cart." />;
  }

  if (initiate.isError) {
    const error = initiate.error as ApiError;
    return (
      <ErrorState
        title="Could not start payment"
        message={error.message}
        // A fresh, DELIBERATE attempt. Never automatic.
        onRetry={() => {
          setStarted(false);
          initiate.reset();
        }}
      />
    );
  }

  if (settledSuccess) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Badge label="Paid" tone="success" />
          <AppText variant="title" style={{ marginTop: spacing.sm }}>
            Payment received
          </AppText>
          <AppText variant="body" color={colors.muted}>
            Your order is confirmed. The seller has been notified.
          </AppText>
        </Card>
        <Button title="View order" onPress={() => router.replace(`/order/${orderId}`)} />
        <Button
          title="Keep shopping"
          variant="secondary"
          onPress={() => router.replace('/(tabs)')}
        />
      </ScrollView>
    );
  }

  if (settledFailure) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Badge label={current!.status} tone="danger" />
          <AppText variant="title" style={{ marginTop: spacing.sm }}>
            Payment did not go through
          </AppText>
          <AppText variant="body" color={colors.muted}>
            Nothing has been charged. Your order is still waiting for payment, and any stock
            it was holding has been released.
          </AppText>
        </Card>
        <Button
          title="Try again"
          onPress={() => {
            setPaymentId(null);
            setStarted(false);
            initiate.reset();
          }}
        />
        <Button
          title="View order"
          variant="secondary"
          onPress={() => router.replace(`/order/${orderId}`)}
        />
      </ScrollView>
    );
  }

  if (paymentId && !current) return <Loading label="Opening payment…" />;

  if (paymentId && current) {
    return (
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Row justify="space-between">
            <AppText variant="heading">Awaiting confirmation</AppText>
            <Badge label={current.status} tone="warning" />
          </Row>
          <Divider />
          <Row justify="space-between">
            <AppText variant="caption" color={colors.muted}>
              Amount
            </AppText>
            <AppText variant="bodyStrong">{formatMoney(current.amount)}</AppText>
          </Row>
          <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
            We are checking with the payment provider. This screen updates itself — you do not
            need to pay again.
          </AppText>
        </Card>

        {verify.isError ? (
          <AppText variant="caption" color={colors.danger}>
            {(verify.error as ApiError).message}
          </AppText>
        ) : null}

        <Loading label="Checking…" />

        <Button
          title="View order"
          variant="secondary"
          onPress={() => router.replace(`/order/${orderId}`)}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      <Card>
        <AppText variant="heading">Pay for your order</AppText>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          The amount is taken from your order — it is never sent by this app.
        </AppText>
      </Card>

      <Button
        title="Pay now"
        onPress={onStart}
        loading={initiate.isPending}
        // Disabled the moment it is tapped: a double tap here is two attempts.
        disabled={started || initiate.isPending}
        testID="pay-now"
      />
    </ScrollView>
  );
}
