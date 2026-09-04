import React from 'react';
import { FlatList, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useCart,
  useRemoveCartItem,
  useUpdateCartItem,
} from '../../src/features/commerce/useCommerce';
import { useAuth } from '../../src/auth/AuthProvider';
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
import type { CartLine } from '../../src/api/types';

/**
 * ==========================================================================
 *  CART  (Phase P7, P3)
 * ==========================================================================
 *
 * THE SERVER PRICES THE CART. EVERY TIME.
 *
 * Each line carries a `status` the server computed against live product and
 * inventory data — AVAILABLE, OUT_OF_STOCK, PRICE_CHANGED, and so on. The app
 * renders that verdict and disables checkout when the server says the cart is
 * not orderable.
 *
 * It does not decide any of it. A client that worked out availability from a
 * cached product would let somebody check out an item that sold out while the
 * screen was open — and the totals shown would be the ones the app calculated
 * rather than the ones about to be charged.
 */

function lineTone(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'AVAILABLE') return 'success';
  if (status === 'OUT_OF_STOCK' || status === 'REMOVED') return 'danger';
  return 'warning';
}

function lineMessage(line: CartLine): string | null {
  switch (line.status) {
    case 'AVAILABLE':
      return null;
    case 'OUT_OF_STOCK':
      return 'Out of stock. Remove it to continue.';
    case 'PRICE_CHANGED':
      return 'The price changed since you added this.';
    case 'PARTIALLY_AVAILABLE':
      return line.availableQuantity != null
        ? `Only ${line.availableQuantity} left.`
        : 'Fewer are available than you asked for.';
    case 'REMOVED':
      return 'This product is no longer on sale.';
    default:
      return 'This line needs attention before checkout.';
  }
}

export default function CartScreen() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const cart = useCart();
  const updateItem = useUpdateCartItem();
  const removeItem = useRemoveCartItem();

  if (!isAuthenticated) {
    return (
      <EmptyState
        title="Sign in to see your cart"
        description="Your cart is kept with your account, so it follows you between devices."
        actionLabel="Sign in"
        onAction={() => router.push('/(auth)/login')}
      />
    );
  }

  if (cart.isPending) return <Loading label="Loading your cart…" />;

  if (cart.isError) {
    const error = cart.error as ApiError;
    return (
      <ErrorState
        message={error.message}
        onRetry={error.isRetryable ? () => void cart.refetch() : undefined}
      />
    );
  }

  const data = cart.data?.cart;
  const lines = data?.lines ?? [];

  if (lines.length === 0) {
    return (
      <EmptyState
        title="Your cart is empty"
        description="Anything you add will be waiting here."
        actionLabel="Browse products"
        onAction={() => router.push('/(tabs)')}
      />
    );
  }

  // The SERVER's count of lines it will not accept. Not recomputed here.
  const blocked = data?.summary?.unavailableCount ?? 0;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FlatList
        data={lines}
        keyExtractor={(line) => line.productId}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        renderItem={({ item: line }) => {
          const message = lineMessage(line);

          return (
            <Card testID={`cart-line-${line.productId}`}>
              <Row justify="space-between" align="flex-start">
                <View style={{ flex: 1, paddingRight: spacing.md }}>
                  <AppText variant="bodyStrong" numberOfLines={2}>
                    {line.name}
                  </AppText>
                  {line.sku ? (
                    <AppText variant="caption" color={colors.muted}>
                      {line.sku}
                    </AppText>
                  ) : null}
                </View>
                <AppText variant="bodyStrong">{formatMoney(line.lineSubtotal)}</AppText>
              </Row>

              {line.status !== 'AVAILABLE' ? (
                <View style={{ marginTop: spacing.sm }}>
                  <Badge label={line.status.replace(/_/g, ' ')} tone={lineTone(line.status)} />
                  {message ? (
                    <AppText
                      variant="caption"
                      color={colors.onMuted}
                      style={{ marginTop: spacing.xs }}
                    >
                      {message}
                    </AppText>
                  ) : null}
                </View>
              ) : null}

              <Divider />

              <Row justify="space-between">
                <Row gap={spacing.sm}>
                  <Button
                    title="−"
                    variant="secondary"
                    fullWidth={false}
                    disabled={line.quantity <= 1 || updateItem.isPending}
                    onPress={() =>
                      updateItem.mutate({
                        productId: line.productId,
                        quantity: line.quantity - 1,
                      })
                    }
                    accessibilityHint={`Reduce quantity of ${line.name}`}
                  />
                  <AppText variant="bodyStrong">{line.quantity}</AppText>
                  <Button
                    title="+"
                    variant="secondary"
                    fullWidth={false}
                    disabled={updateItem.isPending}
                    onPress={() =>
                      updateItem.mutate({
                        productId: line.productId,
                        quantity: line.quantity + 1,
                      })
                    }
                    accessibilityHint={`Increase quantity of ${line.name}`}
                  />
                </Row>

                <Button
                  title="Remove"
                  variant="ghost"
                  fullWidth={false}
                  disabled={removeItem.isPending}
                  onPress={() => removeItem.mutate(line.productId)}
                  accessibilityHint={`Remove ${line.name} from your cart`}
                />
              </Row>
            </Card>
          );
        }}
      />

      <View style={{ padding: spacing.lg, borderTopWidth: 1, borderTopColor: colors.border }}>
        <Row justify="space-between">
          <AppText variant="body" color={colors.muted}>
            Subtotal
          </AppText>
          <AppText variant="body">{formatMoney(data?.totals?.subtotal)}</AppText>
        </Row>
        <Row justify="space-between" style={{ marginTop: spacing.xs }}>
          <AppText variant="bodyStrong">Total</AppText>
          <AppText variant="bodyStrong">{formatMoney(data?.totals?.grandTotal)}</AppText>
        </Row>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          The final amount is confirmed at checkout.
        </AppText>

        <View style={{ marginTop: spacing.md }}>
          <Button
            title={blocked > 0 ? `Resolve ${blocked} item${blocked === 1 ? '' : 's'}` : 'Checkout'}
            disabled={blocked > 0}
            onPress={() => router.push('/checkout')}
            testID="checkout-button"
            accessibilityHint={
              blocked > 0
                ? 'Some items in your cart are unavailable'
                : 'Continue to address and payment'
            }
          />
        </View>
      </View>
    </View>
  );
}
