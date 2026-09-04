import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useAddresses,
  useCheckoutSummary,
  usePlaceOrder,
} from '../../src/features/commerce/useCommerce';
import { formatMoney } from '../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';

/**
 * ==========================================================================
 *  CHECKOUT  (Phase P7, P14, P16)
 * ==========================================================================
 *
 * THE TOTAL ON THIS SCREEN IS THE SERVER'S TOTAL.
 *
 * `/customer/orders/checkout-summary` re-prices every line against live product
 * data and returns what the order will actually cost. This screen renders that
 * number and never computes one — the amount shown and the amount charged come
 * from the same place, which is the only way they cannot disagree.
 *
 * ---------------------------------------------------------------------------
 * PLACING AN ORDER IS NEVER RETRIED
 * ---------------------------------------------------------------------------
 * The button disables itself on the first tap and the mutation has `retry: 0`.
 * A retried order is a second stock hold and a second thing to pay for, and a
 * timeout does not mean the server did nothing — so on failure this screen
 * sends the user to their orders list, where the first attempt appears if it
 * actually succeeded (Phase P16).
 */
export default function CheckoutScreen() {
  const router = useRouter();

  const summary = useCheckoutSummary();
  const addresses = useAddresses();
  const placeOrder = usePlaceOrder();

  /**
   * The address is DERIVED, with an explicit choice layered on top.
   *
   * This used to be one state plus an effect that filled it in once the
   * addresses loaded. That paints the screen once with no address selected and
   * again with one, and for the moment in between a fast tap on "place order"
   * reads `null`. Deriving it during render means it is never briefly absent.
   */
  const [chosenAddressId, setChosenAddressId] = useState<string | null>(null);
  const addressList = addresses.data?.addresses ?? [];
  const defaultAddress = addressList.find((a) => a.isDefault) ?? addressList[0];
  const addressId = chosenAddressId ?? defaultAddress?.id ?? null;


  if (summary.isPending || addresses.isPending) return <Loading label="Preparing checkout…" />;

  if (summary.isError) {
    const error = summary.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void summary.refetch() : undefined}
      />
    );
  }

  const data = summary.data;

  if (addressList.length === 0) {
    return (
      <EmptyState
        title="Add a delivery address"
        description="We need somewhere to send your order."
        actionLabel="Add an address"
        onAction={() => router.push('/account/addresses')}
      />
    );
  }

  const onPlace = () => {
    if (!addressId) return;

    placeOrder.mutate(
      { shippingAddressId: addressId },
      {
        onSuccess: (result) => {
          // Straight to payment. The order exists and holds no stock until an
          // attempt is opened, so this is the next step rather than a detour.
          router.replace({
            pathname: '/checkout/payment',
            params: { orderId: result.order.id },
          });
        },
      },
    );
  };

  const error = placeOrder.error as ApiError | null;

  return (
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      <Card>
        <AppText variant="heading">Deliver to</AppText>
        <Divider />
        {addressList.map((address) => {
          const selected = address.id === addressId;
          return (
            <View key={address.id} style={{ marginBottom: spacing.sm }}>
              <Card
                onPress={() => setChosenAddressId(address.id)}
                accessibilityLabel={`Deliver to ${address.recipientName}, ${address.line1}`}
                accessibilityState={{ selected }}
                style={{
                  borderColor: selected ? colors.primary : colors.border,
                  borderWidth: selected ? 2 : 1,
                }}
              >
                <Row justify="space-between">
                  <AppText variant="bodyStrong">{address.recipientName}</AppText>
                  {address.isDefault ? <Badge label="Default" tone="info" /> : null}
                </Row>
                <AppText variant="caption" color={colors.muted}>
                  {address.line1}
                  {address.line2 ? `, ${address.line2}` : ''}, {address.city}, {address.state}{' '}
                  {address.pincode}
                </AppText>
              </Card>
            </View>
          );
        })}
      </Card>

      <Card>
        <AppText variant="heading">Order summary</AppText>
        <Divider />
        {data?.lines.map((line) => (
          <Row key={line.productId} justify="space-between" style={{ marginBottom: spacing.xs }}>
            <View style={{ flex: 1, paddingRight: spacing.md }}>
              <AppText variant="caption" numberOfLines={2}>
                {line.name} × {line.quantity}
              </AppText>
            </View>
            <AppText variant="caption">{formatMoney(line.lineTotal)}</AppText>
          </Row>
        ))}

        <Divider />

        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted}>
            Subtotal
          </AppText>
          <AppText variant="caption">{formatMoney(data?.totals.subtotal)}</AppText>
        </Row>
        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted}>
            Tax
          </AppText>
          <AppText variant="caption">{formatMoney(data?.totals.tax)}</AppText>
        </Row>
        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted}>
            Delivery
          </AppText>
          <AppText variant="caption">{formatMoney(data?.totals.delivery)}</AppText>
        </Row>
        <Row justify="space-between" style={{ marginTop: spacing.sm }}>
          <AppText variant="bodyStrong">Total</AppText>
          <AppText variant="bodyStrong" testID="checkout-total">
            {formatMoney(data?.totals.grandTotal)}
          </AppText>
        </Row>
      </Card>

      {error ? (
        <View>
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {error.message}
          </AppText>
          {/*
            The order may or may not have been created. Sending the user to
            look is honest; sending the request again is not.
          */}
          <Button
            title="Check your orders"
            variant="secondary"
            onPress={() => router.replace('/(tabs)/orders')}
          />
        </View>
      ) : null}

      <Button
        title="Place order"
        onPress={onPlace}
        loading={placeOrder.isPending}
        disabled={!addressId || !data?.canPlaceOrder || placeOrder.isPending}
        testID="place-order"
        accessibilityHint="Creates your order, then opens payment"
      />
    </ScrollView>
  );
}
