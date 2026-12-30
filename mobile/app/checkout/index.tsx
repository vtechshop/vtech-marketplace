import React, { useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  useAddresses,
  useCart,
  useCheckoutSummary,
  usePlaceOrder,
} from '../../src/features/commerce/useCommerce';
import { formatMoney } from '../../src/lib/money';
import { formatRate, plural } from '../../src/features/orders/orderDisplay';
import { LineThumb, StockBadge } from '../../src/components/customer/LineBits';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  Row,
  SectionHeader,
  SummaryRow,
  colors,
  spacing,
  KeyboardScreen,
} from '../../src/ui';
import { ApiError } from '../../src/api/client';
import { CHECKOUT_STEP, CheckoutSteps } from '../../src/components/customer/CheckoutSteps';
import { CheckoutPolicyNotice } from '../../src/components/customer/CheckoutPolicyNotice';
import { chooseShippingAddress } from '../../src/features/catalog/storefront';
import {
  MULTI_SELLER_CART,
  isMultiSellerRefusal,
  linesBySeller,
  multiSellerMessage,
  splitCheckoutMessage,
} from '../../src/features/commerce/singleSellerCheckout';

/**
 * ==========================================================================
 *  CHECKOUT  (Phase P7, P14, P16) — `client/src/pages/Checkout.jsx`
 * ==========================================================================
 *
 * THE TOTAL ON THIS SCREEN IS THE SERVER'S TOTAL.
 *
 * `/customer/orders/checkout-summary` re-prices every line against live product
 * data and returns what the order will actually cost. This screen renders that
 * number and never computes one — the amount shown and the amount charged come
 * from the same place, which is the only way they cannot disagree.
 *
 * Placing the order sends a delivery address id and an optional note. There is
 * no field in the request through which a total could be proposed.
 *
 * PLACING AND PAYING ARE TWO STEPS, ON PURPOSE. Placement reserves the stock
 * and fixes the price; payment happens on the next screen, against the
 * provider — and this screen says exactly that.
 *
 * ---------------------------------------------------------------------------
 * PLACING AN ORDER IS NEVER RETRIED
 * ---------------------------------------------------------------------------
 * The button disables itself on the first tap and the mutation has `retry: 0`.
 * A retried order is a second stock hold and a second thing to pay for, and a
 * timeout does not mean the server did nothing — so when the answer never
 * arrived this screen sends the user to their orders list, where the first
 * attempt appears if it actually succeeded (Phase P16).
 *
 * A REFUSAL IS SHOWN AS THE SERVER WORDED IT. Most often it is stock that ran
 * out after the screen loaded; the cart is read again (`usePlaceOrder`), so the
 * line that ran out is labelled here without leaving the screen.
 *
 * ONE SELLER PER ORDER — the website's rule and words. A cart spanning several
 * sellers cannot be placed; the server refuses it before any order or stock
 * hold exists. The summary says so (`blockedReason`), so this screen explains
 * it up front, groups the items by seller, points to the cart, and does not
 * offer "Place order". If the cart changed elsewhere, the refusal arrives on
 * placement instead and the summary is read again.
 *
 * MULTI-SELLER CHECKOUT — where the platform allows it (`multiSellerCheckout`),
 * a mixed cart becomes one order per seller: the screen says so, shows each
 * seller's items with that order's own totals (the server's), and once placed
 * opens the ONE payment for all of them. As on the website.
 */

/** The longest note `placeOrderSchema` accepts. */
const NOTE_MAX = 1000;

export default function CheckoutScreen() {
  const router = useRouter();

  const summary = useCheckoutSummary();
  const addresses = useAddresses();
  const placeOrder = usePlaceOrder();
  // Only for the stock band each line carries; the prices come from the summary.
  const cart = useCart();

  /**
   * The address is DERIVED, with an explicit choice layered on top.
   *
   * This used to be one state plus an effect that filled it in once the
   * addresses loaded. That paints the screen once with no address selected and
   * again with one, and for the moment in between a fast tap on "place order"
   * reads `null`. Deriving it during render means it is never briefly absent.
   */
  const [chosenAddressId, setChosenAddressId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [pulling, setPulling] = useState(false);

  const addressList = addresses.data?.addresses ?? [];
  // The website's rule (`chooseShippingAddress`): the one chosen here, else the
  // default, else the first. Somebody who had no address, went to add one from
  // this screen and came back, finds it already selected.
  const addressId = chooseShippingAddress(addressList, chosenAddressId);

  if (summary.isPending || addresses.isPending) return <Loading label="Preparing your order…" />;

  if (summary.isError) {
    const error = summary.error as ApiError;
    // The server's own answer for a cart with nothing in it.
    if (/cart is empty/i.test(error.message)) {
      return (
        <EmptyState
          title="Your cart is empty"
          description="Add something to your cart before checking out."
          actionLabel="Browse products"
          onAction={() => router.replace('/(tabs)')}
        />
      );
    }
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ErrorState
          error={error}
          title="Could not prepare your order"
          message={error.message}
          onRetry={error.isRetryable ? () => void summary.refetch() : undefined}
          testID="checkout-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to cart"
            variant="secondary"
            onPress={() => router.replace('/(tabs)/cart')}
            testID="checkout-back-to-cart"
          />
        </View>
      </View>
    );
  }

  if (addresses.isError) {
    const error = addresses.error as ApiError;
    return (
      <ErrorState
        error={error}
        title="Could not load your addresses"
        message={error.message}
        onRetry={error.isRetryable ? () => void addresses.refetch() : undefined}
      />
    );
  }

  const data = summary.data;
  const lines = data?.lines ?? [];
  const totals = data?.totals;
  const sellerCount = data?.sellerCount ?? 0;
  const mixedSellers = data?.blockedReason === MULTI_SELLER_CART;
  const mixedMessage = multiSellerMessage(sellerCount);
  // Several sellers, placed as one order each and paid once.
  const splitCheckout = Boolean(data?.multiSellerCheckout) && sellerCount > 1 && !mixedSellers;
  const splitMessage = splitCheckoutMessage(sellerCount);
  const groupTotals = new Map((data?.sellerGroups ?? []).map((group) => [group.sellerGroup, group.totals]));
  const stockByProduct = new Map(
    (cart.data?.cart?.lines ?? []).map((line) => [line.productId, line.availability]),
  );

  const onPlace = () => {
    if (!addressId || mixedSellers) return;

    placeOrder.mutate(
      { shippingAddressId: addressId, note: note.trim() || undefined },
      {
        onSuccess: (result) => {
          // Straight to payment, and `replace` so Back cannot return to a
          // checkout whose cart the server has already emptied.
          // Several sellers: the one payment for all of their orders.
          router.replace({
            pathname: '/checkout/payment',
            params: result.checkout ? { checkoutId: result.checkout.id } : { orderId: result.order!.id },
          });
        },
        onError: (refusal) => {
          // A mixed cart (changed since this screen loaded): read the summary
          // again so the screen explains it and groups the items.
          if (isMultiSellerRefusal(refusal as ApiError)) void summary.refetch();
        },
      },
    );
  };

  const refresh = () => {
    setPulling(true);
    void Promise.all([summary.refetch(), addresses.refetch(), cart.refetch()]).finally(() =>
      setPulling(false),
    );
  };

  const error = placeOrder.error as ApiError | null;
  // No answer at all: the order may or may not exist. A refusal is a different thing.
  const outcomeUnknown = Boolean(error) && (error!.status === 0 || error!.status >= 500);
  const quantityRefused = (error?.fieldErrors ?? []).some(
    (f) => f.field.replace('body.', '') === 'quantity',
  );
  const noteError = (error?.fieldErrors ?? []).find((f) => f.field.replace('body.', '') === 'note');
  const mixedRefusal = isMultiSellerRefusal(error);
  // Once the summary shows the mixed cart, the notice below explains it; the refusal is not repeated.
  const showPlaceError = Boolean(error) && !(mixedSellers && mixedRefusal);

  const renderLine = (line: (typeof lines)[number]) => (
    <View
      key={line.productId}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md }}
      testID={`checkout-line-${line.productId}`}
    >
      <LineThumb uri={line.image} size={56} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <AppText variant="smallStrong" numberOfLines={2}>
          {line.name}
        </AppText>
        <AppText variant="caption" color={colors.muted}>
          {line.quantity} × {formatMoney(line.unitPrice)}
          {(line.taxRateBasisPoints ?? 0) > 0 ? ` · ${formatRate(line.taxRateBasisPoints)} tax` : ''}
        </AppText>
        <StockBadge availability={stockByProduct.get(line.productId)} />
      </View>
      <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
        {formatMoney(line.lineTotal)}
      </AppText>
    </View>
  );

  return (
    <KeyboardScreen
      style={{ flex: 1, backgroundColor: colors.background }}
    >
      <Stack.Screen options={{ title: 'Checkout' }} />
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={refresh} />}
      >
        {/* Cart ✓ — Details — Payment: the website's steps. */}
        <CheckoutSteps current={CHECKOUT_STEP.details} />

        <View>
          <AppText variant="title" accessibilityRole="header">
            Checkout
          </AppText>
          <AppText variant="small" color={colors.muted} testID="checkout-count">
            {plural(lines.length, 'item', 'items')}
            {sellerCount > 1 ? ` from ${sellerCount} sellers` : ''}
          </AppText>
        </View>

        {mixedSellers ? (
          <Alert tone="warning" title={mixedMessage.title} testID="checkout-multi-seller">
            <AppText variant="small" color={colors.inkSoft}>
              {mixedMessage.body}
            </AppText>
            <Button
              title="Go to cart"
              size="sm"
              fullWidth={false}
              onPress={() => router.replace('/(tabs)/cart')}
              testID="checkout-multi-seller-cart"
            />
          </Alert>
        ) : null}

        {splitCheckout ? (
          <Alert tone="info" title={splitMessage.title} testID="checkout-split-notice">
            <AppText variant="small" color={colors.inkSoft}>
              {splitMessage.body}
            </AppText>
          </Alert>
        ) : null}

        {showPlaceError && error ? (
          <Alert tone="danger" testID="checkout-place-error">
            <AppText variant="small" color={colors.inkSoft}>
              {error.message}
            </AppText>
            {quantityRefused || mixedRefusal ? (
              <Button
                title="Review your cart"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => router.replace('/(tabs)/cart')}
                testID="checkout-review-cart"
              />
            ) : null}
            {/*
              The order may or may not have been created. Sending the user to
              look is honest; sending the request again is not.
            */}
            {outcomeUnknown ? (
              <Button
                title="Check your orders"
                variant="secondary"
                size="sm"
                fullWidth={false}
                onPress={() => router.replace('/(tabs)/orders')}
                testID="checkout-check-orders"
              />
            ) : null}
          </Alert>
        ) : null}

        {/* ------------------------------------------------------------ address */}
        <Card>
          <SectionHeader
            title="Delivery address"
            actionLabel="Manage"
            onAction={() => router.push('/account/addresses')}
            testID="checkout-manage-addresses"
          />
          <Divider />
          {addressList.length === 0 ? (
            <View style={{ gap: spacing.md }}>
              <AppText variant="small" color={colors.muted}>
                You need a delivery address before you can place an order.
              </AppText>
              <Button
                title="Add an address"
                fullWidth={false}
                onPress={() => router.push('/account/addresses')}
                testID="checkout-add-address"
              />
            </View>
          ) : (
            <View style={{ gap: spacing.sm }} accessibilityRole="radiogroup">
              {addressList.map((address) => {
                const selected = address.id === addressId;
                return (
                  <Card
                    key={address.id}
                    onPress={() => setChosenAddressId(address.id)}
                    accessibilityLabel={`Deliver to ${address.recipientName}, ${address.line1}`}
                    accessibilityState={{ selected }}
                    testID={`checkout-address-${address.id}`}
                    style={{
                      borderColor: selected ? colors.primary : colors.borderStrong,
                      borderWidth: selected ? 2 : 1,
                      backgroundColor: selected ? colors.brandSurface : colors.surface,
                    }}
                  >
                    <Row justify="space-between" align="flex-start">
                      <AppText variant="bodyStrong" style={{ flex: 1 }}>
                        {address.recipientName}
                      </AppText>
                      {address.isDefault ? <Badge label="Default" tone="brand" /> : null}
                    </Row>
                    <AppText variant="small" color={colors.muted}>
                      {[address.line1, address.line2, address.landmark, address.city, address.state, address.pincode]
                        .filter(Boolean)
                        .join(', ')}
                    </AppText>
                    <AppText variant="small" color={colors.muted}>
                      {address.recipientPhone}
                    </AppText>
                  </Card>
                );
              })}
            </View>
          )}
        </Card>

        {/* -------------------------------------------------------------- items */}
        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Items
          </AppText>
          <Divider />
          {mixedSellers || splitCheckout ? (
            <View style={{ gap: spacing.lg }}>
              {linesBySeller(lines).map(({ group, lines: groupLines }) => {
                const own = splitCheckout ? groupTotals.get(group) : undefined;
                return (
                  <View key={group} style={{ gap: spacing.md }} testID={`checkout-seller-group-${group}`}>
                    <AppText variant="caption" color={colors.muted} accessibilityRole="header">
                      {`${splitCheckout ? `Order ${group} · ` : ''}Seller ${group} · ${plural(groupLines.length, 'item', 'items')}`}
                    </AppText>
                    {groupLines.map(renderLine)}
                    {/* That seller's own order, as the server priced it. */}
                    {own ? (
                      <View testID={`checkout-seller-totals-${group}`}>
                        <SummaryRow label="Subtotal" value={formatMoney(own.subtotal)} />
                        <SummaryRow label="Tax" value={formatMoney(own.taxTotal)} />
                        <SummaryRow
                          label="Delivery"
                          value={own.deliveryTotal === 0 ? 'Free' : formatMoney(own.deliveryTotal)}
                        />
                        <SummaryRow label={`Order ${group} total`} value={formatMoney(own.grandTotal)} strong />
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : (
            <View style={{ gap: spacing.md }}>{lines.map(renderLine)}</View>
          )}
        </Card>

        {/* --------------------------------------------------------------- note */}
        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Order note
          </AppText>
          <AppText variant="small" color={colors.muted} style={{ marginBottom: spacing.md }}>
            Optional. Anything the seller should know.
          </AppText>
          <Input
            label="Order note"
            value={note}
            onChangeText={setNote}
            maxLength={NOTE_MAX}
            multiline
            error={noteError?.message}
            hint={note.length > NOTE_MAX - 100 ? `${note.length} of ${NOTE_MAX} characters` : undefined}
            testID="checkout-note"
          />
        </Card>

        {/* ------------------------------------------------------------ summary */}
        <Card>
          <AppText variant="heading" accessibilityRole="header">
            Order summary
          </AppText>
          <Divider />
          <SummaryRow label="Subtotal" value={formatMoney(totals?.subtotal)} />
          <SummaryRow label="Tax" value={formatMoney(totals?.taxTotal)} />
          <SummaryRow
            label="Delivery"
            value={totals?.deliveryTotal === 0 ? 'Free' : formatMoney(totals?.deliveryTotal)}
          />
          {(totals?.discountTotal ?? 0) > 0 ? (
            <SummaryRow label="Discount" value={`− ${formatMoney(totals?.discountTotal)}`} />
          ) : null}
          <Divider />
          <SummaryRow label="Total" value={formatMoney(totals?.grandTotal)} strong testID="checkout-total" />
        </Card>

        <View style={{ gap: spacing.sm }}>
          <CheckoutPolicyNotice />
          <Button
            title="Place order"
            onPress={onPlace}
            loading={placeOrder.isPending}
            // An address is the one thing this screen needs before it can ask. The
            // list is the live one, so an address added a moment ago counts.
            disabled={!addressId || addressList.length === 0 || placeOrder.isPending || mixedSellers}
            testID="place-order"
            accessibilityHint="Creates your order, then opens payment"
          />
          <AppText variant="caption" color={colors.muted} style={{ textAlign: 'center' }}>
            {mixedSellers
              ? 'Each order can contain items from one seller only. Change your cart to continue.'
              : splitCheckout
                ? `Your ${sellerCount} orders are created and their stock reserved at this step; you pay for all of them in one payment on the next. Nothing is charged until the payment provider confirms it.`
                : 'Your order is created and its stock reserved at this step; you pay on the next one. Nothing is charged until the payment provider confirms it.'}
          </AppText>
        </View>
      </ScrollView>
    </KeyboardScreen>
  );
}
