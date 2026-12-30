import React, { useState } from 'react';
import { View } from 'react-native';
import { Redirect, Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  useCancelOrder,
  useConfirmDelivery,
  useOrder,
} from '../../src/features/commerce/useCommerce';
import { OrderDetailView } from '../../src/components/OrderDetailView';
import { OrderInvoices } from '../../src/components/OrderInvoices';
import { useOrderInvoices } from '../../src/features/invoices/useInvoices';
import { ENDPOINTS } from '../../src/api/endpoints';
import { AppText, Button, Card, ConfirmDialog, ErrorState, Loading, colors, spacing } from '../../src/ui';
import { ApiError } from '../../src/api/client';
import {
  OrderLineReplacement,
  OrderReplacementNote,
} from '../../src/components/replacements/ReplacementParts';

/**
 * ==========================================================================
 *  ORDER DETAIL  (Phase P3, P7, P13) — `client/src/pages/OrderDetail.jsx`
 * ==========================================================================
 *
 * THE BUTTONS COME FROM THE SERVER.
 *
 * `canCancel` and `canConfirmDelivery` are fields on the response, not
 * conclusions this screen draws from `order.status`. That is the whole of
 * Phase P3 in one place: the app has no order state machine, so it cannot
 * disagree with the one that exists. Re-deriving them here would mean a Cancel
 * button on an order the server will refuse to cancel, and — worse — the two
 * drifting apart the next time a transition is added.
 *
 * WHAT A SHOPPER CAN DO HERE IS WHAT THE WEBSITE OFFERS: pay for it, cancel it
 * while nobody has acted on it, confirm it arrived, and — within 7 days of
 * delivery — ask the seller to replace a line. There is no return or refund
 * request for a retail order; a retail refund is raised with support.
 *
 * REPLACEMENT IS THE SERVER'S `replacement` BLOCK, line by line: the button is
 * drawn where `canRequest` is true, a request already made shows its status,
 * and the deadline is the server's `windowEndsAt`, never a date worked out here.
 *
 * CANCELLING ASKS FIRST. It cannot be taken back, and a tap lands a few
 * millimetres off more easily than a click does.
 *
 * THIS IS THE RETAIL ORDER'S SCREEN. The lookup behind it answers for any order
 * the buyer owns, wholesale included, because paying for an order depends on
 * that. But a wholesale order is cancelled, confirmed and disputed through its
 * own routes, so one that arrives here — from a notification, or an old link —
 * is sent on to its own screen rather than shown with the retail buttons.
 *
 * Also a deep-link target. Somebody else's order id answers 404, not 403: the
 * server refuses to confirm that an order exists at all (Phase N/O).
 *
 * ONE ORDER OF A MULTI-SELLER CHECKOUT says which, links the checkout, and is
 * paid with the checkout's one payment ("Pay now" opens that), as on the website.
 */
export default function OrderScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const order = useOrder(id);
  const cancel = useCancelOrder();
  const confirmDelivery = useConfirmDelivery();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [pulling, setPulling] = useState(false);
  // The order's invoices, once it is known to be a retail order of this account's;
  // asked again whenever its status moves (it is issued once the order ships).
  const invoices = useOrderInvoices(ENDPOINTS.customer.orders.invoices(id ?? ''), id ?? '', {
    enabled: Boolean(order.data?.order) && order.data?.order.channel !== 'B2B',
    status: order.data?.order.status,
  });

  if (order.isPending) return <Loading label="Loading your order…" />;

  if (order.isError) {
    const error = order.error as ApiError;
    return (
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <Stack.Screen options={{ title: 'Order' }} />
        <ErrorState
          error={error}
          title={error.status === 404 ? 'Order not found' : 'Could not load this order'}
          message={
            error.status === 404
              ? 'This order does not exist, or it is not yours.'
              : error.message
          }
          onRetry={error.isRetryable ? () => void order.refetch() : undefined}
          testID="order-error"
        />
        <View style={{ padding: spacing.lg }}>
          <Button
            title="Back to your orders"
            variant="secondary"
            onPress={() => router.replace('/(tabs)/orders')}
            testID="order-back-to-orders"
          />
        </View>
      </View>
    );
  }

  const detail = order.data;
  if (!detail) return <ErrorState title="Order not found" />;

  const { order: item, canCancel, canConfirmDelivery, paymentRecovery } = detail;
  const replacement = detail.replacement ?? null;

  if (item.channel === 'B2B') return <Redirect href={`/b2b/order/${item.id}`} />;

  const actionError = (cancel.error ?? confirmDelivery.error) as ApiError | null;

  return (
    <>
      <Stack.Screen options={{ title: `Order ${item.orderNumber}` }} />
      <OrderDetailView
        order={item}
        canCancel={canCancel}
        canConfirmDelivery={canConfirmDelivery}
        paymentRecovery={paymentRecovery}
        onCancel={() => setConfirmCancel(true)}
        onConfirmDelivery={() => confirmDelivery.mutate(item.id)}
        onPayNow={() =>
          router.push({
            pathname: '/checkout/payment',
            params: item.checkout ? { checkoutId: item.checkout.id } : { orderId: item.id },
          })
        }
        onOpenProduct={(productId) => router.push(`/product/${productId}`)}
        lineFooter={
          replacement
            ? (line) => (
                <OrderLineReplacement
                  entry={replacement.items.find((entry) => entry.itemId === line.id)}
                  windowEndsAt={replacement.windowEndsAt}
                  onRequest={(itemId) =>
                    router.push({ pathname: '/account/replacement/new', params: { orderId: item.id, itemId } } as never)
                  }
                  onOpen={(requestId) => router.push(`/account/replacement/${requestId}` as never)}
                />
              )
            : undefined
        }
        itemsNote={
          replacement && !replacement.eligibleNow ? (
            <OrderReplacementNote reason={replacement.notAllowedReason} />
          ) : null
        }
        cancelling={cancel.isPending}
        confirming={confirmDelivery.isPending}
        errorMessage={actionError?.message}
        refreshing={pulling}
        onRefresh={() => {
          setPulling(true);
          void Promise.all([order.refetch(), invoices.refetch()]).finally(() => setPulling(false));
        }}
      >
        {item.checkout ? (
          <Card testID="order-checkout-link">
            <AppText variant="small" color={colors.muted}>
              {`Order ${item.checkout.sellerIndex} of ${item.checkout.sellerCount} from checkout ${item.checkout.number}`}
            </AppText>
            <Button
              title="View the checkout"
              variant="secondary"
              size="sm"
              fullWidth={false}
              onPress={() => router.push(`/checkouts/${item.checkout!.id}`)}
              testID="order-open-checkout"
            />
          </Card>
        ) : null}
        <OrderInvoices
          query={invoices}
          invoicesOf={(data) => data.invoices}
          linkPathFor={(invoice) => ENDPOINTS.customer.orders.invoiceLink(item.id, invoice.id)}
        />
      </OrderDetailView>

      <ConfirmDialog
        open={confirmCancel}
        title="Cancel this order?"
        message="The order will be cancelled and nothing will be charged. This cannot be undone."
        confirmLabel="Cancel order"
        cancelLabel="Keep order"
        destructive
        loading={cancel.isPending}
        onCancel={() => setConfirmCancel(false)}
        // No reason is sent, as on the website: the field is optional and the
        // dialog does not ask for one. Refused or not, the dialog closes and the
        // server's answer is shown on the order.
        onConfirm={() =>
          cancel.mutate({ orderId: item.id }, { onSettled: () => setConfirmCancel(false) })
        }
        testID="cancel-order-dialog"
      />
    </>
  );
}
