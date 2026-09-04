import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams, Stack } from 'expo-router';
import {
  useCreateShipment,
  useProcessOrder,
  useReadyToShip,
  useVendorOrder,
} from '../../../src/features/vendor/useVendor';
import { statusTone } from '../../(tabs)/orders';
import { formatMoney } from '../../../src/lib/money';
import {
  AppText,
  Badge,
  Button,
  Card,
  Divider,
  ErrorState,
  Input,
  Loading,
  Row,
  colors,
  spacing,
} from '../../../src/ui';
import { ApiError } from '../../../src/api/client';

/**
 * ==========================================================================
 *  FULFILMENT  (Phase P C2, P3)
 * ==========================================================================
 *
 * THE ONLY STATE MACHINE IS THE SERVER'S.
 *
 * `canProcess`, `canReadyToShip` and `canShip` arrive on the response. This
 * screen renders a button when the server says the transition is available and
 * hides it otherwise. It never inspects `order.status` to work that out.
 *
 * The alternative — a `switch (order.status)` here — is a second copy of
 * `ORDER_TRANSITIONS`, and the two would disagree the first time a state was
 * added on the server. The failure is quiet: a button that 409s, or worse, a
 * missing button on an order that is genuinely ready to dispatch.
 */
export default function VendorOrderDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();

  const order = useVendorOrder(id);
  const process = useProcessOrder();
  const readyToShip = useReadyToShip();
  const createShipment = useCreateShipment();

  const [carrier, setCarrier] = useState('');
  const [tracking, setTracking] = useState('');

  if (order.isPending) return <Loading label="Loading order…" />;

  if (order.isError) {
    const error = order.error as ApiError;
    return (
      <ErrorState
        title={error.status === 404 ? 'Order not found' : 'Could not load this order'}
        message={
          error.status === 404
            ? 'This order does not exist, or it is not one of yours.'
            : error.message
        }
        onRetry={error.isRetryable ? () => void order.refetch() : undefined}
      />
    );
  }

  const detail = order.data;
  if (!detail) return <ErrorState title="Order not found" />;

  const { order: item, canProcess, canReadyToShip, canShip } = detail;
  const busy = process.isPending || readyToShip.isPending || createShipment.isPending;
  const actionError = (process.error ?? readyToShip.error ?? createShipment.error) as
    | ApiError
    | null;

  return (
    <>
      <Stack.Screen options={{ title: item.orderNumber }} />

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Card>
          <Row justify="space-between">
            <AppText variant="heading">{item.orderNumber}</AppText>
            <Badge label={item.status.replace(/_/g, ' ')} tone={statusTone(item.status)} />
          </Row>
          <Row gap={spacing.xs} style={{ marginTop: spacing.sm, flexWrap: 'wrap' }}>
            <Badge label={item.channel === 'B2B' ? 'Wholesale' : 'Retail'} tone="info" />
            <Badge label={`Payment: ${item.paymentStatus.replace(/_/g, ' ')}`} />
          </Row>
        </Card>

        <Card>
          <AppText variant="heading">Lines</AppText>
          <Divider />
          {item.items.map((line) => (
            <Row
              key={`${line.product}-${line.sku ?? ''}`}
              justify="space-between"
              align="flex-start"
              style={{ marginBottom: spacing.sm }}
            >
              <View style={{ flex: 1, paddingRight: spacing.md }}>
                <AppText variant="body" numberOfLines={2}>
                  {line.name}
                </AppText>
                <AppText variant="caption" color={colors.muted}>
                  {line.sku ? `${line.sku} · ` : ''}
                  {line.quantity} × {formatMoney(line.unitPrice)}
                </AppText>
              </View>
              <AppText variant="bodyStrong">{formatMoney(line.lineTotal)}</AppText>
            </Row>
          ))}
          <Divider />
          <Row justify="space-between">
            <AppText variant="bodyStrong">Total</AppText>
            <AppText variant="bodyStrong">{formatMoney(item.totals.grandTotal)}</AppText>
          </Row>
        </Card>

        {actionError ? (
          <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
            {actionError.message}
          </AppText>
        ) : null}

        {/*
          Every button below is rendered because the SERVER said the transition
          is available on this order right now. No status is inspected here.
        */}
        {canProcess ? (
          <Button
            title="Start processing"
            onPress={() => process.mutate({ orderId: item.id })}
            loading={process.isPending}
            disabled={busy}
            testID="process-order"
            accessibilityHint="Marks this order as being prepared"
          />
        ) : null}

        {canReadyToShip ? (
          <Button
            title="Mark ready to ship"
            onPress={() => readyToShip.mutate({ orderId: item.id })}
            loading={readyToShip.isPending}
            disabled={busy}
            testID="ready-to-ship"
          />
        ) : null}

        {canShip ? (
          <Card>
            <AppText variant="heading">Dispatch</AppText>
            <AppText variant="caption" color={colors.muted} style={{ marginBottom: spacing.sm }}>
              Creating a consignment records what left and when.
            </AppText>

            <Input
              label="Carrier"
              value={carrier}
              onChangeText={setCarrier}
              placeholder="Blue Dart, DTDC…"
              testID="carrier"
            />
            <Input
              label="Tracking reference"
              value={tracking}
              onChangeText={setTracking}
              autoCapitalize="characters"
              testID="tracking"
            />

            <Button
              title="Create consignment"
              disabled={!carrier || !tracking || busy}
              loading={createShipment.isPending}
              onPress={() =>
                createShipment.mutate({
                  orderId: item.id,
                  body: {
                    carrier,
                    trackingReference: tracking,
                    // The server dedupes on this, so a double tap or a retried
                    // request cannot create two consignments for one dispatch.
                    idempotencyKey: `ship-${item.id}-${tracking}`,
                  },
                })
              }
              testID="create-shipment"
            />
          </Card>
        ) : null}
      </ScrollView>
    </>
  );
}
