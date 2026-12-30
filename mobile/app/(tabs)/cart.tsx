import React, { useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  useCart,
  useClearCart,
  useRemoveCartItem,
  useUpdateCartItem,
} from '../../src/features/commerce/useCommerce';
import { useAuth } from '../../src/auth/AuthProvider';
import { formatMoney } from '../../src/lib/money';
import { stockState, warrantyText } from '../../src/features/orders/orderDisplay';
import { LineThumb, StockBadge } from '../../src/components/customer/LineBits';
import { QuantityStepper } from '../../src/components/customer/QuantityStepper';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  EmptyState,
  ErrorState,
  Loading,
  Row,
  SummaryRow,
  colors,
  spacing,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import type { CartLine } from '../../src/api/types';
import { useGoToSignIn } from '../../src/auth/useGoToSignIn';
import { useTabBarClearance } from '../../src/components/floatingTabBar';
import { useFeatureOn } from '../../src/features/platform/usePlatformFeatures';
import {
  multiSellerMessage,
  splitCheckoutMessage,
} from '../../src/features/commerce/singleSellerCheckout';

/**
 * ==========================================================================
 *  CART  (Phase P7, P3) — `client/src/pages/Cart.jsx`
 * ==========================================================================
 *
 * THE SERVER PRICES THE CART. EVERY TIME.
 *
 * Each line carries a `status` the server computed against the live product —
 * AVAILABLE, UNAVAILABLE or BELOW_MINIMUM, and those three only — and, when it
 * cannot be bought, a `reason` in the server's own words. The app renders that
 * verdict and disables checkout when the server says the cart is not orderable.
 *
 * A LINE IS ADDRESSED BY ITS OWN ID. `line.id` is the cart line; `productId` is
 * the product on it. Changing a quantity or removing a line names the LINE.
 * Naming the product instead is answered "Cart item not found" — which is what
 * the three buttons on this screen used to do, without a word on screen.
 *
 * THE PRODUCT IS NESTED, AND MAY BE GONE. `line.product` carries the name and
 * the picture and is `null` once a product has been withdrawn; such a line has
 * no price either. The cart's own figure is `summary.subtotal` — there is no
 * tax, delivery or grand total until checkout prices them.
 *
 * UNAVAILABLE LINES ARE SHOWN, NOT HIDDEN. A shopper whose item was unpublished
 * needs to see why their total changed and needs to be able to remove it. A
 * line the server reports as sold out is labelled here, before checkout,
 * rather than discovered there; it is not removed, because stock can come back
 * and checkout's reservation is what decides.
 *
 * It does not decide any of it. A client that worked out availability from a
 * cached product would let somebody check out an item that sold out while the
 * screen was open — and the totals shown would be the ones the app calculated
 * rather than the ones about to be charged.
 */

/** The product's name, or what to call a line whose product has gone. */
const lineName = (line: CartLine) => line.product?.name ?? 'Unavailable product';

export default function CartScreen() {
  // The checkout bar ends above the floating tab bar.
  const tabBarClearance = useTabBarClearance();
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  // Sign in, and come back HERE afterwards — not to Home.
  const goToSignIn = useGoToSignIn();
  const cart = useCart();
  const updateItem = useUpdateCartItem();

  /**
   * A TYPED QUANTITY IS SAVED BEFORE CHECKOUT IS OPENED.
   *
   * On the website, clicking "Proceed to checkout" takes the cursor out of the
   * quantity box, and leaving the box is what saves the number. Here the button
   * sits outside the list, so a tap on it left the box as it was: the "20" just
   * typed was never sent, or was sent after checkout had read its totals.
   *
   * So the tap first leaves the box, and checkout opens once the server has the
   * number. If the number is refused — by the box, or by the server — the cart
   * stays, with the refusal on it.
   */
  const editingQuantity = useRef(false);
  const checkoutAfterEdit = useRef(false);

  const proceedToCheckout = () => {
    if (editingQuantity.current) {
      checkoutAfterEdit.current = true;
      Keyboard.dismiss();
      return;
    }
    router.push('/checkout');
  };

  const quantityEditEnded = (outcome: number | 'same' | 'invalid') => {
    editingQuantity.current = false;
    if (!checkoutAfterEdit.current) return;
    // A number is on its way to the server: its answer decides (below).
    if (typeof outcome === 'number') return;
    checkoutAfterEdit.current = false;
    if (outcome === 'same') router.push('/checkout');
  };

  const changeQuantity = (lineId: string, quantity: number) =>
    updateItem.mutate(
      { lineId, quantity },
      {
        onSuccess: () => {
          if (!checkoutAfterEdit.current) return;
          checkoutAfterEdit.current = false;
          router.push('/checkout');
        },
        onError: () => {
          checkoutAfterEdit.current = false;
        },
      },
    );
  const removeItem = useRemoveCartItem();
  const clearCart = useClearCart();
  const splitCheckoutOn = useFeatureOn('multiSellerCheckout');

  const [confirmClear, setConfirmClear] = useState(false);
  // A pull the person made, told apart from the refetch every change causes.
  const [pulling, setPulling] = useState(false);

  if (!isAuthenticated) {
    return (
      <EmptyState
        title="Sign in to see your cart"
        description="Your cart is kept with your account, so it follows you between devices."
        actionLabel="Sign in"
        onAction={goToSignIn}
      />
    );
  }

  if (cart.isPending) return <Loading label="Loading your cart…" />;

  if (cart.isError) {
    const error = cart.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load your cart"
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
        description="Products you add will appear here."
        actionLabel="Browse products"
        // The catalogue — the website's `/products`.
        onAction={() => router.push('/(tabs)/search')}
      />
    );
  }

  const summary = data?.summary;
  // The SERVER's count of lines it will not accept. Not recomputed here.
  const blocked = summary?.unavailableCount ?? 0;
  // Orderable as far as the cart knows, and reported out of stock by the server.
  const soldOut = lines.filter(
    (line) => line.status === 'AVAILABLE' && stockState(line.availability) === 'OUT_OF_STOCK',
  ).length;
  const maxPerLine = data?.limits?.maxQuantityPerLine ?? 99;
  // Items from several sellers: one order each and one payment where the
  // platform allows it (the server still decides at checkout); otherwise the
  // one-seller-per-order rule, said before checkout rather than at it.
  const sellerCount = summary?.sellerCount ?? 0;
  const sellerNotice =
    sellerCount > 1 ? (splitCheckoutOn ? splitCheckoutMessage(sellerCount) : multiSellerMessage(sellerCount)) : null;
  const changing = updateItem.isPending || removeItem.isPending || clearCart.isPending;
  // A refused change is SAID. These used to fail without a word.
  const actionError = (updateItem.error ?? removeItem.error ?? clearCart.error) as ApiError | null;

  const refresh = () => {
    setPulling(true);
    void cart.refetch().finally(() => setPulling(false));
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <FlatList
        data={lines}
        keyExtractor={(line) => line.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
        refreshing={pulling}
        onRefresh={refresh}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <Row justify="space-between">
              <AppText variant="title" accessibilityRole="header" style={{ flex: 1 }}>
                Your cart{' '}
                <AppText variant="body" color={colors.muted}>
                  ({summary?.itemCount ?? lines.length})
                </AppText>
              </AppText>
              <Button
                title="Clear cart"
                variant="ghost"
                size="sm"
                fullWidth={false}
                disabled={changing}
                onPress={() => setConfirmClear(true)}
                testID="cart-clear"
              />
            </Row>

            {blocked > 0 ? (
              <Alert tone="warning" testID="cart-unavailable-notice">
                {`${blocked} ${blocked === 1 ? 'item is' : 'items are'} no longer available and will not be ordered.`}
              </Alert>
            ) : null}

            {sellerNotice ? (
              <Alert tone={splitCheckoutOn ? 'info' : 'warning'} title={sellerNotice.title} testID="cart-multi-seller">
                <AppText variant="small" color={colors.inkSoft}>
                  {sellerNotice.body}
                </AppText>
              </Alert>
            ) : null}

            {soldOut > 0 ? (
              <Alert tone="warning" testID="cart-soldout-notice">
                {`${soldOut} ${soldOut === 1 ? 'item in your cart is' : 'items in your cart are'} out of stock. Checkout will not accept an order for ${soldOut === 1 ? 'it' : 'them'} until the seller restocks.`}
              </Alert>
            ) : null}
          </View>
        }
        renderItem={({ item: line }) => {
          const name = lineName(line);
          const unavailable = line.status !== 'AVAILABLE';
          // The fewest the server will accept on this line; one where it names none.
          const minimum = line.minimumQuantity ?? 1;
          const warranty = warrantyText(line.product?.warranty);

          return (
            <Card
              testID={`cart-line-${line.productId}`}
              style={unavailable ? { opacity: 0.8 } : undefined}
            >
              <Row gap={spacing.md} align="flex-start">
                <LineThumb uri={line.product?.image} size={72} />

                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  {line.product ? (
                    <Pressable
                      onPress={() => router.push(`/product/${line.productId}`)}
                      accessibilityRole="link"
                      accessibilityLabel={name}
                      accessibilityHint="Opens the product"
                      hitSlop={6}
                    >
                      <AppText variant="bodyStrong" numberOfLines={2}>
                        {name}
                      </AppText>
                    </Pressable>
                  ) : (
                    <AppText variant="bodyStrong" numberOfLines={2}>
                      {name}
                    </AppText>
                  )}

                  {line.product?.brand ? (
                    <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
                      {line.product.brand}
                    </AppText>
                  ) : null}

                  {/* A number, not the seller's name — as at checkout. */}
                  {sellerCount > 1 && line.sellerGroup ? (
                    <AppText variant="caption" color={colors.muted} testID="cart-line-seller">
                      {`Seller ${line.sellerGroup}`}
                    </AppText>
                  ) : null}

                  {/* The product's own warranty, shown only when it states one. */}
                  {warranty ? (
                    <AppText variant="caption" color={colors.inkSoft}>
                      {warranty}
                    </AppText>
                  ) : null}

                  {/* Why it cannot be bought, in the server's words. */}
                  {line.reason ? (
                    <View style={{ marginTop: spacing.xs }}>
                      <Badge label={line.reason} tone="warning" />
                    </View>
                  ) : null}

                  {!unavailable ? (
                    <View style={{ marginTop: spacing.xs }}>
                      <StockBadge availability={line.availability} />
                    </View>
                  ) : null}
                </View>
              </Row>

              <Divider />

              <Row justify="space-between">
                {/*
                  The website's quantity box: the number can be typed (one
                  request, when the box is left) or stepped. Not below the
                  product's minimum or above the cart's limit — the server
                  refuses both, so neither is sent — and not at all while a
                  change is on its way or the line cannot be ordered.
                */}
                <QuantityStepper
                  quantity={line.quantity}
                  minimum={minimum}
                  maximum={maxPerLine}
                  disabled={changing || !line.product || unavailable}
                  name={name}
                  onChange={(quantity) => changeQuantity(line.id, quantity)}
                  typed
                  onEditStart={() => {
                    editingQuantity.current = true;
                  }}
                  onEditEnd={quantityEditEnded}
                  testID={`cart-quantity-${line.id}`}
                />

                <Button
                  title="Remove"
                  variant="ghost"
                  fullWidth={false}
                  disabled={changing}
                  onPress={() => removeItem.mutate(line.id)}
                  accessibilityHint={`Remove ${name} from your cart`}
                />
              </Row>

              {/* The line's own figures, both the server's. Nothing is multiplied here. */}
              <Row justify="space-between" align="flex-end" style={{ marginTop: spacing.sm }}>
                <AppText variant="caption" color={colors.muted}>
                  {line.unitPrice != null
                    ? `${formatMoney(line.unitPrice)}${line.product?.unit ? ` / ${line.product.unit}` : ' each'}`
                    : ''}
                </AppText>
                <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
                  {line.unitPrice != null ? formatMoney(line.lineTotal) : '—'}
                </AppText>
              </Row>
            </Card>
          );
        }}
        ListFooterComponent={
          <Card testID="cart-summary">
            <AppText variant="heading" accessibilityRole="header">
              Order summary
            </AppText>
            <Divider />
            <SummaryRow
              label={`Items (${summary?.totalQuantity ?? 0})`}
              value={formatMoney(summary?.subtotal)}
            />
            <SummaryRow label="Delivery" value="Calculated at checkout" />
            <SummaryRow label="Taxes" value="Calculated at checkout" />
          </Card>
        }
      />

      {/*
        THE WAY TO CHECKOUT, ALWAYS IN REACH. This bar is not part of the list:
        it stays at the foot of the screen however many lines are above it, and
        the list ends above it, so it never covers the last item. Its panel runs
        down behind the floating tab bar; what is on it stays above the bar.
        The figure is the server's subtotal — nothing is added up here.
      */}
      <View
        style={{
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.md,
          paddingBottom: tabBarClearance,
          borderTopWidth: 1,
          borderTopColor: colors.border,
          backgroundColor: colors.surface,
        }}
        testID="cart-checkout-bar"
      >
        {actionError ? (
          <AppText
            variant="caption"
            color={colors.danger}
            accessibilityLiveRegion="polite"
            style={{ marginBottom: spacing.sm }}
          >
            {actionError.message}
          </AppText>
        ) : null}

        <Row gap={spacing.md} align="center">
          <View style={{ flexShrink: 1, minWidth: 96 }}>
            <AppText variant="caption" color={colors.muted}>
              Subtotal
            </AppText>
            <AppText
              variant="heading"
              testID="cart-subtotal"
              numberOfLines={1}
              adjustsFontSizeToFit
              style={{ fontVariant: ['tabular-nums'] }}
            >
              {formatMoney(summary?.subtotal)}
            </AppText>
          </View>
          <View style={{ flex: 1 }}>
          <Button
            title={
              blocked > 0 ? `Resolve ${blocked} item${blocked === 1 ? '' : 's'}` : 'Proceed to checkout'
            }
            // The server's checkout refuses a cart holding a line it will not sell,
            // so the way through is to deal with that line first. And not while
            // a change to the cart is on its way: checkout reads what the server
            // holds, which must be what this screen shows.
            disabled={blocked > 0 || (summary?.totalQuantity ?? 0) === 0 || changing}
            onPress={proceedToCheckout}
            testID="checkout-button"
            accessibilityHint={
              blocked > 0
                ? 'Some items in your cart are unavailable'
                : 'Continue to address and payment'
            }
          />
          </View>
        </Row>
        <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
          Delivery and taxes are calculated at checkout.
        </AppText>
      </View>

      <ConfirmDialog
        open={confirmClear}
        title="Clear your cart?"
        message="Every item will be removed from your cart."
        confirmLabel="Clear cart"
        cancelLabel="Keep items"
        destructive
        loading={clearCart.isPending}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() =>
          clearCart.mutate(undefined, { onSettled: () => setConfirmClear(false) })
        }
        testID="cart-clear-dialog"
      />
    </View>
  );
}
