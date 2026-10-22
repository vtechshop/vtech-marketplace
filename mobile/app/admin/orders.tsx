import React, { useState } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  errorMessage,
  formatDate,
} from '../../src/components/admin';
import { useAdminCollectCash, useAdminOrders } from '../../src/features/admin/core/useAdminCore';
import type { AdminOrder } from '../../src/features/admin/core/types';
import { PERMISSIONS, useCan } from '../../src/features/admin/permissions';
import { formatMoney } from '../../src/lib/money';
import { useDebouncedValue } from '../../src/lib/useDebouncedValue';
import { InvoiceList } from '../../src/components/OrderInvoices';
import { useAdminInvoices } from '../../src/features/invoices/useInvoices';
import { ADMIN_ENDPOINTS } from '../../src/features/admin/core/endpoints';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  ORDERS — `pages/admin/AdminOperations.jsx` `AdminOrders`
 * ==========================================================================
 *
 * READ ONLY, AND THAT IS THE DESIGN. There is no "set status" control, because
 * an order's status is the OUTPUT of payment, fulfilment and dispute events —
 * a console that wrote Delivered onto an order nothing shipped would make
 * every downstream figure wrong in a way no reconciliation could find.
 *
 * THE ONE ACTION is recording cash on delivery as collected, which is itself
 * such an event. It is offered where the server's own list says it can be
 * (`COD_COLLECTIBLE`) and to an account holding `PAYMENT_COD_COLLECT`; the
 * server re-checks the permission, the method and the order's state on the
 * request, and it is the server's answer that counts.
 */

const ORDER_STATUS_FILTERS = [
  { value: '', label: 'Any status' },
  { value: 'PAYMENT_PENDING', label: 'Awaiting payment' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'IN_TRANSIT', label: 'In transit' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'REFUND_REQUESTED', label: 'Refund requested' },
  { value: 'REFUNDED', label: 'Refunded' },
  { value: 'DISPUTED', label: 'Disputed' },
];

const CHANNEL_FILTERS = [
  { value: '', label: 'Both' },
  { value: 'B2C', label: 'Retail' },
  { value: 'B2B', label: 'Wholesale' },
];

/**
 * Where a COD order's cash can be recorded — the server's own list, repeated
 * here only to decide whether to OFFER the button.
 */
const COD_COLLECTIBLE = ['SHIPPED', 'IN_TRANSIT', 'DELIVERED', 'BUYER_CONFIRMED', 'COMPLETED'];

/** `features/orders/orderStatus.js` `statusTone`. */
function statusTone(status: string): 'danger' | 'success' | 'warning' | 'brand' {
  if (['CANCELLED', 'REFUNDED', 'DISPUTED'].includes(status)) return 'danger';
  if (['COMPLETED', 'DELIVERED', 'BUYER_CONFIRMED'].includes(status)) return 'success';
  if (['PENDING', 'PAYMENT_PENDING', 'REFUND_REQUESTED', 'RETURNED'].includes(status)) return 'warning';
  return 'brand';
}

/**
 * An order's invoices, asked for only when an administrator opens them, so
 * listing orders issues nothing. Under the permission that already reads the
 * order (ORDER_READ_ANY); no new one is needed.
 */
function OrderInvoicesToggle({ orderId, orderNumber }: { orderId: string; orderNumber: string }) {
  const [open, setOpen] = useState(false);
  const query = useAdminInvoices(ADMIN_ENDPOINTS.orderInvoices(orderId), orderId, { enabled: open });

  return (
    <View style={{ gap: spacing.sm }}>
      <Button
        title={open ? 'Hide invoices' : 'Invoices'}
        variant="ghost"
        size="sm"
        fullWidth={false}
        onPress={() => setOpen((was) => !was)}
        accessibilityHint={`${open ? 'Hides' : 'Shows'} the invoices for order ${orderNumber}`}
        testID={`admin-order-${orderId}-invoices`}
      />
      {open ? (
        <InvoiceList
          query={query}
          invoicesOf={(data) => data.invoices}
          linkPathFor={(invoice) => ADMIN_ENDPOINTS.orderInvoiceLink(orderId, invoice.id)}
          testID="admin-invoice"
        />
      ) : null}
    </View>
  );
}

function Orders() {
  const canCollect = useCan(PERMISSIONS.PAYMENT_COD_COLLECT);
  const collectCash = useAdminCollectCash();

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [page, setPage] = useState(1);
  const [collecting, setCollecting] = useState<AdminOrder | null>(null);

  const term = useDebouncedValue(search.trim(), 350);

  const query = useAdminOrders({
    page,
    limit: 20,
    ...(term && { search: term }),
    ...(status && { status }),
    ...(channel && { channel }),
  });

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-orders">
      <AdminIntro
        title="Orders"
        description="Every order across the platform. An order moves when something happens to it, not because a status was typed in here — the one action, recording cash on delivery as collected, is itself such an event."
      />

      <View>
        <Input
          label="Order number"
          placeholder="ORD-…"
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPage(1);
          }}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={120}
          returnKeyType="search"
          testID="admin-orders-search"
        />
        <Select
          label="Status"
          value={status}
          options={ORDER_STATUS_FILTERS}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
          testID="admin-orders-status"
        />
        <Select
          label="Channel"
          value={channel}
          options={CHANNEL_FILTERS}
          onChange={(value) => {
            setChannel(value);
            setPage(1);
          }}
          testID="admin-orders-channel"
        />
      </View>

      <ListStatus
        query={query}
        label="orders"
        emptyTitle="No orders match"
        emptyDescription="Try a different filter."
        testID="admin-orders"
      />

      {collectCash.isError ? (
        <Alert tone="danger" testID="admin-orders-collect-error">
          {errorMessage(collectCash.error)}
        </Alert>
      ) : null}

      {query.data?.items.map((order) => {
        const cod = order.payment?.method === 'COD';
        const collected = cod && order.paymentStatus === 'VERIFIED';
        const offerCollect = canCollect && cod && !collected && COD_COLLECTIBLE.includes(order.status);

        return (
          <Card key={order.id} style={{ gap: spacing.sm }} testID={`admin-order-${order.id}`}>
            <Row justify="space-between" align="flex-start" gap={spacing.md}>
              <AppText variant="bodyStrong" style={{ flex: 1 }}>
                {order.orderNumber}
              </AppText>
              <AppText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }} testID={`admin-order-${order.id}-total`}>
                {formatMoney(order.totals.grandTotal)}
              </AppText>
            </Row>

            <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
              <Badge tone={statusTone(order.status)} label={order.status} testID={`admin-order-${order.id}-status`} />
              <Badge label={order.channel === 'B2B' ? 'Wholesale' : 'Retail'} />
              {cod ? (
                <Badge
                  tone={collected ? 'success' : 'warning'}
                  label={collected ? 'COD · collected' : 'COD · cash due'}
                  testID={`admin-order-${order.id}-cod`}
                />
              ) : null}
            </Row>

            <AppText variant="caption" color={colors.muted}>
              {order.itemCount} item{order.itemCount === 1 ? '' : 's'} · {formatDate(order.placedAt)} · payment{' '}
              {String(order.paymentStatus ?? '').toLowerCase()}
              {order.refundedAmount > 0 ? ` · ${formatMoney(order.refundedAmount)} refunded` : ''}
            </AppText>

            {offerCollect ? (
              <Button
                title="Cash collected"
                size="sm"
                disabled={collectCash.isPending}
                onPress={() => setCollecting(order)}
                testID={`admin-order-${order.id}-collect`}
              />
            ) : null}

            <OrderInvoicesToggle orderId={order.id} orderNumber={order.orderNumber} />
          </Card>
        );
      })}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="orders" testID="admin-orders-pager" />

      <ConfirmDialog
        open={Boolean(collecting)}
        title="Record the cash as collected?"
        message={
          collecting
            ? `Confirm the platform has received ${formatMoney(collecting.totals.grandTotal)} in cash for order ${collecting.orderNumber}. The payment is marked paid and the seller is settled their share, as for an online payment.`
            : undefined
        }
        confirmLabel="Cash collected"
        loading={collectCash.isPending}
        onCancel={() => setCollecting(null)}
        onConfirm={() =>
          collecting && collectCash.mutate({ orderId: collecting.id }, { onSettled: () => setCollecting(null) })
        }
        testID="admin-orders-collect-confirm"
      />
    </AdminScroll>
  );
}

export default function AdminOrdersScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Orders' }} />
      <AdminGate permission={PERMISSIONS.ORDER_READ_ANY}>
        <Orders />
      </AdminGate>
    </>
  );
}
